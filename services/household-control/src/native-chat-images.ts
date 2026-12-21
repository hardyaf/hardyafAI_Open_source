import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { HouseholdDispatchError } from "./gateway-errors.ts";
import type { ArtifactMetadata } from "./platform/artifacts.ts";
import type { Conversation } from "./domain.ts";
import { ArtifactStore } from "./platform/artifacts.ts";

const managedImage = /^artifact_managed_image_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const extensions = new Map([["image/png","png"],["image/jpeg","jpg"],["image/webp","webp"]]);
const maximum = 25 * 1024 * 1024;
const standalone = /^artifact-[a-f0-9]{64}$/;

/** Clean the chat view only. Keep native history, user messages, code samples
 * and attachment references intact. Never execute text from a model reply. */
export function displayAssistantReply(raw:string):string {
  const lines=raw.split(/\r?\n/);
  const output:string[]=[];
  let fence="";
  for(let i=0;i<lines.length;i++){
    let line=lines[i];
    const marker=/^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if(marker||fence){
      if(!fence)fence=marker!;
      else if(marker?.[0]===fence[0]&&marker.length>=fence.length&&line.trim()===marker)fence="";
      output.push(line);continue;
    }
    const pos=line.indexOf("<tool_call>");
    if(pos>=0&&!/^\s*(?:>| {4})/.test(line)&&/^(?:\s*|.*[.:!?]\s*)$/.test(line.slice(0,pos))){
      const tail=[line.slice(pos),...lines.slice(i+1)].join("\n").trimEnd();
      if(/^<tool_call>\s*(?:<function=[\w.-]+>|\{\s*"name"\s*:)/.test(tail)&&
          (!tail.includes("</tool_call>")||tail.endsWith("</tool_call>"))){
        // Discard the failed-call preamble too. It can claim an action succeeded.
        output.push("The tool request was returned as text and did not run.");
        break;
      }
    }
    if(!/^(?: {4}|\t|>)/.test(line)){
      // Protect code and links before removing presentation markers from prose.
      line=line.replace(/^ {0,3}#{1,6}\s+/, "").replace(/^(\s*)[-*]\s+/, "$1• ");
      line=line.replace(/(\x60[^\x60\n]+\x60|\[[^\]\n]+\]\([^\s)]+\)|https?:\/\/[^\s]+)|\*\*([^\n*]+)\*\*|(?<!\w)__([^_\n]+)__(?!\w)/g,
        (token,protectedText,bold,underlined)=>protectedText??bold??underlined??token);
      line=line.replace(/(^|[\s(])\x60([A-Za-z0-9][A-Za-z0-9 -]{0,48})\x60(?=[\s,.)!?]|$)/g,"$1$2");
    }
    output.push(line);
  }
  return output.join("\n");
}

export function displayAssistantMedia(text: string) {
  const lines = text.split(/\r?\n/);
  let fence = "";
  let first = lines.length;
  for (let i=0; i<lines.length; i++) {
    const line = lines[i].trim();
    const marker = /^(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) fence=marker;
    else if (fence && marker?.[0]===fence[0] && marker.length>=fence.length && line===marker) fence="";
    if (fence || marker || (line && !/^MEDIA:\s*\S/i.test(line) && !standalone.test(line))) first=i+1;
  }
  const tail=lines.slice(first);
  if (!tail.some(line=>/^\s*MEDIA:/i.test(line))) return text;
  const refs=tail.map(line=>line.trim().replace(/^MEDIA:\s*/i,"")).filter(line=>standalone.test(line));
  const body=lines.slice(0,first).join("\n").trimEnd();
  const note=refs.length ? [...new Set(refs)].join("\n") :
    (/\bartifact-[a-f0-9]{64}\b/.test(body) ? "" : "Attachment unavailable in this chat.");
  return [body,note].filter(Boolean).join("\n\n");
}
type Download = (params: Record<string, unknown>) => Promise<unknown>;
type Row = Record<string, unknown>;
function object(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

// The pinned Gateway advertises these limits in hello.policy. Its frame also carries the message and base64 envelope.
export const defaultChatMediaPolicy = {maxPayload:25*1024*1024, attachments:{maxBytes:20*1024*1024, maxImageBytes:6*1024*1024}};
async function jpegPreview(bytes:Buffer, limit:number):Promise<Buffer> {
  // A bundled service can use the SDK shipped alongside its Node executable.
  let url:string;
  try { url=import.meta.resolve("openclaw/plugin-sdk/web-media"); }
  catch {
    const runtime=createRequire(resolve(dirname(process.execPath),"../lib/node_modules/openclaw/package.json"));
    url=pathToFileURL(runtime.resolve("openclaw/plugin-sdk/web-media")).href;
  }
  const {optimizeImageToJpeg}=await import(url);
  const {buffer}=await optimizeImageToJpeg(bytes,limit);
  if(!buffer?.length || buffer.length>limit)throw Error("image_preview_too_large");
  return buffer;
}

/** Map signed app attachment IDs to native chat images and delivered native images back to app artifacts. */
export class NativeChatImages {
  private readonly origin: string;
  private readonly active = new Map<string, Promise<string>>();
  private readonly store: ArtifactStore;
  private readonly download: Download;
  private readonly fetchImage: typeof fetch;
  constructor(store: ArtifactStore, gateway: string, download: Download, fetchImage: typeof fetch = fetch) {
    this.store = store;
    this.download = download;
    this.fetchImage = fetchImage;
    const base = new URL(gateway);
    base.protocol = base.protocol === "wss:" ? "https:" : "http:";
    this.origin = base.origin;
  }

  async forTurn(ids:string[], conversation:Conversation, speaker:string, policy:typeof defaultChatMediaPolicy,
                text:string, check:()=>void) {
    const principal={profileId:speaker,canReadHousehold:false};
    const images:ArtifactMetadata[]=[];
    for(const id of ids) {
      check();
      const item=await this.store.get(id,principal);
      if(item.ownerProfileId!==speaker || item.conversationId!==conversation.id || item.audience!==conversation.audience)
        throw new HouseholdDispatchError("chat_attachment_scope_changed","not_sent");
      if(extensions.has(item.mimeType))images.push(item);
    }
    if(!images.length)return [];
    const frameBudget=Math.floor((policy.maxPayload-256*1024-Buffer.byteLength(JSON.stringify(text)))*3/4);
    const maxImage=Math.min(policy.attachments.maxBytes,policy.attachments.maxImageBytes);
    const cappedTotal=images.reduce((total,img)=>total+Math.min(img.byteLength,maxImage),0);
    const limit=cappedTotal>frameBudget ? Math.min(maxImage,Math.floor(frameBudget/images.length)) : maxImage;
    if(limit<1)throw new HouseholdDispatchError("chat_attachment_frame_full","not_sent");
    const attachments=[];
    for(const item of images) {
      check();
      const {bytes}=await this.store.read(item.id,principal);
      const resize=bytes.length>limit;
      const body=resize ? await jpegPreview(bytes,limit) : bytes;
      attachments.push({type:"image",mimeType:resize?"image/jpeg":item.mimeType,
        fileName:resize?"preview.jpg":item.filename,sizeBytes:body.length,content:body.toString("base64")});
    }
    check();
    return attachments;
  }

  async project(conversation: Conversation, history: unknown): Promise<unknown> {
    const page = object(history);
    if (!Array.isArray(page.messages)) return history;
    const messages = [];
    for (const value of page.messages) {
      const row = object(value);
      if (row.role !== "assistant" || row.stopReason === "toolUse" || !Array.isArray(row.content) ||
          row.content.some(item => object(item).type === "toolCall")) {
        messages.push(value);
        continue;
      }
      const ids = new Set<string>();
      for (const item of row.content) {
        const block = object(item);
        if (block.type === "image" && typeof block.artifactId === "string" && managedImage.test(block.artifactId)) ids.add(block.artifactId);
      }
      if (!ids.size) { messages.push(value); continue; }
      const content = [...row.content];
      for (const id of ids) {
        const key = JSON.stringify([conversation.id, conversation.sessionKey, id]);
        let saved = this.active.get(key);
        if (!saved) {
          saved = this.save(conversation, id).finally(() => this.active.delete(key));
          this.active.set(key, saved);
        }
        try { content.push({type:"text", text:await saved}); }
        catch { content.push({type:"text", text:"This image is temporarily unavailable."}); }
      }
      messages.push({...row, content});
    }
    return {...page, messages};
  }

  private async save(chat: Conversation, id: string) {
    const taskId = "image-" + managedImage.exec(id)![1];
    const scope = {ownerProfileId:chat.ownerProfileId, conversationId:chat.id, audience:chat.audience, taskId};
    const principal = {profileId:chat.ownerProfileId, canReadHousehold:true};
    const cached = await this.store.findOutput(scope, principal, id);
    if (cached) return cached.id;
    const response = object(await this.download({sessionKey:chat.sessionKey, agentId:chat.agentId, artifactId:id, transport:"http"}));
    const info = object(response.artifact);
    const canonical = chat.sessionKey.startsWith("agent:") ? chat.sessionKey : "agent:" + chat.agentId + ":" + chat.sessionKey;
    const mime = String(info.mimeType), extension = extensions.get(mime);
    if (info.id !== id || info.type !== "image" || ![chat.sessionKey,canonical].includes(String(info.sessionKey)) ||
        !extension || typeof response.url !== "string") throw Error("invalid_native_image");
    const url = new URL(response.url, this.origin);
    if (url.origin !== this.origin || url.username || url.password || !url.pathname.startsWith("/api/chat/media/outgoing/") ||
        !url.searchParams.has("mediaTicket")) throw Error("invalid_native_image_location");
    const file = await this.fetchImage(url, {redirect:"error", signal:AbortSignal.timeout(30_000)});
    if (!file.ok || !file.body || file.headers.get("content-type")?.split(";")[0] !== mime ||
        Number(file.headers.get("content-length")) > maximum) {
      await file.body?.cancel();
      throw Error("native_image_unavailable");
    }
    const parts: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of file.body) {
      length += chunk.length;
      if (length > maximum) throw Error("native_image_too_large");
      parts.push(chunk);
    }
    if (typeof info.sizeBytes === "number" && length !== info.sizeBytes) throw Error("native_image_incomplete");
    const artifact = await this.store.put(scope, principal, {bytes:Buffer.concat(parts), mimeType:mime,
      filename:"jarvis-" + taskId + "." + extension, kind:"output", idempotencyKey:id});
    return artifact.id;
  }
}
