import {createHash} from "node:crypto";
import {descriptor, NativeDomainError, scopeProperty, textProperty} from "../native-contracts.ts";
import type {NativeDomainContext, NativeRpcPort, NativeScope} from "../native-contracts.ts";
import {closed, operation, record, strings, text} from "../native-validation.ts";

const recipePath = /^syntheses\/household-recipe-[\p{L}\p{N}\p{M}-]+\.md$/u;
const topicPath = /^syntheses\/household-topic-[\p{L}\p{N}\p{M}-]+\.md$/u;
export const isRecipePath = (value: string) => recipePath.test(value);
export const isManagedKnowledgePath = (value: string) => topicPath.test(value) || isRecipePath(value);

const lines = (maxItems: number, maxLength: number) => ({type:"array", maxItems, items:textProperty(maxLength)});
export const saveRecipeTool = descriptor("household_memory_save_recipe",
  "Save an explicitly requested recipe as a searchable Knowledge page in the current conversation's audience. Supply a title, alternate names if useful, and ingredients with quantities and optional steps. Existing titles update the same recipe. For a precise edit, pass oldText and newText instead of ingredients/steps; unrelated recipe content stays intact. expectedContentHash optionally checks the version returned by memory_get. To import an already saved note in the same scope, pass its exact referenceNoteId instead of ingredients or steps. The tool preserves the saved note verbatim and records its origin.",
  "memory.write", {scope:scopeProperty, title:textProperty(140), aliases:lines(12,120), ingredients:lines(40,240),
    steps:lines(40,500), oldText:textProperty(20000),newText:{type:"string",maxLength:20000},expectedContentHash:{type:"string",pattern:"^[a-f0-9]{64}$"}, referenceNoteId:{type:"string", pattern:"^[A-Z]+N-\\d{8}-\\d{4}$", maxLength:40}}, ["scope","title"], "write");

export type ReadRecipeReference = (scope: NativeScope, id: string, context: NativeDomainContext) => Promise<string>;

function singleLine(value: string): string {
  if (/[\r\n]/.test(value)) throw new NativeDomainError("recipe_single_line_required");
  return value.trim();
}

export async function saveRecipe(args: unknown, context: NativeDomainContext, ports: {
  agentId: string; scope: NativeScope; rpc: NativeRpcPort; readReference?: ReadRecipeReference;snapshot?:(lookup:string)=>Promise<unknown>;readMetadata?:(lookup:string)=>Promise<{metadata:Record<string,unknown>}|null>;
}) {
  const input = closed(args, ["operationId","scope","title","aliases","ingredients","steps","referenceNoteId","oldText","newText","expectedContentHash"], ["operationId","scope","title"]);
  operation(input.operationId);
  const title = singleLine(text(input.title,140));
  const wikiTitle = "Household recipe " + title;
  const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu,"-").replace(/^-+|-+$/g,"");
  if (!slug || Buffer.byteLength(wikiTitle) > 180) throw new NativeDomainError("invalid_recipe_title");
  const lookup = `syntheses/household-recipe-${slug}.md`;
  const aliases = strings(input.aliases ?? [],12,120).map(singleLine);
  const ingredients = strings(input.ingredients ?? [],40,240).map(singleLine);
  const steps = strings(input.steps ?? [],40,500).map(singleLine);
  const referenceId = input.referenceNoteId === undefined ? undefined : text(input.referenceNoteId,40);
  const requestId = context.confirmedSourceIds?.[0];
  if (!requestId&&!context.ownerAutonomy) throw new NativeDomainError("fresh_human_response_required",403);

  if(referenceId!==undefined&&(!/^[A-Z]+N-\d{8}-\d{4}$/.test(referenceId)||ingredients.length||steps.length))throw new NativeDomainError("recipe_reference_or_content_required");
  const getPage = () => ports.rpc.request("wiki.get",{agentId:ports.agentId,lookup,fromLine:1,lineCount:400,backend:"local",corpus:"wiki"},context);
  const existing=await getPage();
  const previous=existing?record(existing):null;
  if(previous?.truncated)throw new NativeDomainError("recipe_full_page_required",409);
  if(input.expectedContentHash!==undefined){
    const actual=previous?createHash("sha256").update(JSON.stringify({content:previous.content,updatedAt:previous.updatedAt??null,path:previous.path??null})).digest("hex"):null;
    if(actual!==input.expectedContentHash)throw new NativeDomainError("memory_revision_conflict",409);
  }
  const metadata=existing?await ports.readMetadata?.(lookup):null;
  const previousSources=Array.isArray(metadata?.metadata.sourceIds)?metadata!.metadata.sourceIds.filter((id):id is string=>typeof id==="string"):[];
  if(input.oldText!==undefined||input.newText!==undefined){
    if(!previous||typeof previous.content!=="string")throw new NativeDomainError("recipe_not_found",404);
    if(ingredients.length||steps.length||referenceId!==undefined||typeof input.newText!=="string")throw new NativeDomainError("recipe_patch_or_content_required");
    const marker="<!-- openclaw:wiki:generated:start -->\n",end="\n<!-- openclaw:wiki:generated:end -->";
    const from=previous.content.indexOf(marker),to=previous.content.indexOf(end,from+marker.length);
    if(from<0||to<0)throw new NativeDomainError("recipe_generated_body_missing",409);
    const body=previous.content.slice(from+marker.length,to),old=text(input.oldText,20000),at=body.indexOf(old);
    if(at<0||body.indexOf(old,at+old.length)>=0)throw new NativeDomainError("recipe_patch_match_required",409);
    const updated=body.slice(0,at)+input.newText+body.slice(at+old.length);
    await ports.snapshot?.(lookup);context.assertCurrent();
    try{await ports.rpc.request("wiki.apply",{agentId:ports.agentId,op:"create_synthesis",title:wikiTitle,body:updated,sourceIds:[...new Set([...previousSources,requestId??"owner-recipe-edit"])]},context);}
    catch{throw new NativeDomainError("recipe_write_outcome_unknown",502,"unknown");}
    return {state:"committed",kind:"recipe",scope:ports.scope,title,lookup,existing:true,updated:true};
  }
  let sourceId: string;
  let origin: string;
  let content: string;
  let searchable: string[];
  if (referenceId !== undefined) {
    if (!/^[A-Z]+N-\d{8}-\d{4}$/.test(referenceId) || ingredients.length || steps.length)
      throw new NativeDomainError("recipe_reference_or_content_required");
    if (!ports.readReference) throw new NativeDomainError("recipe_reference_read_unavailable",503);
    content = text(await ports.readReference(ports.scope,referenceId,context),10_000);
    sourceId = `capture-note.${referenceId}`;
    const digest = createHash("sha256").update(content).digest("hex");
    origin = `Imported from ${ports.scope} reference note ${referenceId} (SHA-256 ${digest}).`;
    searchable = content.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#")).slice(0,40);
  } else {
    if (!ingredients.length) throw new NativeDomainError("recipe_ingredients_required");
    sourceId = requestId??"owner-recipe-edit";
    origin = "Saved as a recipe reference at the user's request.";
    content = `### Ingredients\n\n${ingredients.map(line => `- ${line}`).join("\n")}`;
    if (steps.length) content += `\n\n### Method\n\n${steps.map((line,index) => `${index + 1}. ${line}`).join("\n")}`;
    searchable = ingredients;
  }
  const body = ["**Saved recipe**", aliases.length && `Also called ${aliases.join(", ")}.`, origin, content].filter(Boolean).join("\n\n");
  if (body.length > 20_000 || body.split("\n").length > 350 || /<!--\s*(?:openclaw:|household-)/i.test(body))
    throw new NativeDomainError("recipe_content_invalid");
  const claims = [...new Set([...aliases,...searchable])].map(value => ({
    id:"claim.recipe." + createHash("sha256").update(lookup+"\n"+value).digest("hex").slice(0,24),
    text:value.slice(0,500), status:"candidate",
    evidence:[{kind:referenceId ? "household-reference-note" : "saved-recipe",sourceId,
      privacyTier:ports.scope === "household" ? "household" : "local-private"}],
  }));
  const matches = (page: unknown) => {
    const result = record(page);
    return result.path === lookup && result.truncated !== true && typeof result.content === "string" &&
      result.content.includes(`<!-- openclaw:wiki:generated:start -->\n${body}\n<!-- openclaw:wiki:generated:end -->`);
  };
  const unchanged=existing&&matches(existing);
  if(existing&&!unchanged)await ports.snapshot?.(lookup);
  context.assertCurrent();
  try {
    if (unchanged) {
      // An earlier write may have completed before its native compile returned.
      await ports.rpc.request("wiki.compile",{agentId:ports.agentId},context);
    } else {
      await ports.rpc.request("wiki.apply",{agentId:ports.agentId,op:"create_synthesis",title:wikiTitle,body,sourceIds:[...new Set([...previousSources,sourceId])],claims},context);
      if (!matches(await getPage())) throw new Error("recipe_readback_mismatch");
    }
  } catch { throw new NativeDomainError("recipe_write_outcome_unknown",502,"unknown"); }
  return {state:"committed",kind:"recipe",scope:ports.scope,title,lookup,referenceNoteId:referenceId,existing:Boolean(existing)};
}
