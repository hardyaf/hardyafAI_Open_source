import type { Conversation } from "./domain.ts";
import { ArtifactStore } from "./platform/artifacts.ts";

const managedImage = /^artifact_managed_image_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const extensions = new Map([["image/png","png"],["image/jpeg","jpg"],["image/webp","webp"]]);
const maximum = 25 * 1024 * 1024;
const standalone = /^artifact-[a-f0-9]{64}$/;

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

/** Project only delivered, typed native image blocks. Message text is never a file or network source. */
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
