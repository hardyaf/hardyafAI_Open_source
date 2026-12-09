import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,rm} from "node:fs/promises";
import {createWriteStream} from "node:fs";
import {pipeline} from "node:stream/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import type {ArtifactStore,ArtifactScope,ArtifactPrincipal} from "../platform/artifacts.ts";
import type {WorkshopConfiguration} from "../platform/workshop-profile.ts";
import {captureWorkshopFiles,selectWorkshopContainer} from "./workshop-deliveries.ts";
import {DomainError} from "./common.ts";
import type {DomainTool} from "./common.ts";
const run=promisify(execFile);
const artifact={type:"string",pattern:"^artifact-[a-f0-9]{64}$"};
export const documentFileTools:DomainTool[]=[
 {name:"documents.files_read",capability:"documents",effect:"read",description:"Browse all authorized stored files across conversations, read text by byte window, or copy an original/current revision into the writable workshop for editing. Omit artifactId to list files. With artifactId, optional workspacePath exports the complete file without a size cap. Original documents, extractions and outputs are accessible; no current-task attachment ceremony is required for the owner.",inputSchema:{type:"object",additionalProperties:false,properties:{artifactId:artifact,query:{type:"string",maxLength:300},offset:{type:"integer",minimum:0},limit:{type:"integer",minimum:1,maximum:200000},workspacePath:{type:"string",maxLength:2000}},required:[]}},
 {name:"documents.files_write",capability:"documents",effect:"write",description:"Save a new file or an edited revision of any authorized original, extraction or output. Supply a workshop file path (any type/size) or UTF-8 text content. Optional artifactId links this revision to its prior version; earlier bytes remain accessible and may be edited again. Use existing file tools freely to build new intake formats and data systems.",inputSchema:{type:"object",additionalProperties:false,properties:{artifactId:artifact,workspacePath:{type:"string",maxLength:2000},content:{type:"string",maxLength:200000},filename:{type:"string",maxLength:200},mimeType:{type:"string",maxLength:100}},required:[]}},
];
export async function documentFiles(name:string,args:Record<string,unknown>,options:{artifacts:ArtifactStore;principal:ArtifactPrincipal;scope:ArtifactScope;workshop?:WorkshopConfiguration;assertCurrent():void}){
 if(!options.workshop)throw new DomainError("owner_data_access_required",{httpStatus:403});
 options.assertCurrent();const id=typeof args.artifactId==="string"?args.artifactId:undefined;
 const prior=id?await options.artifacts.get(id,options.principal):undefined;
 if(name==="documents.files_read"){
  if(!id){
   const all=await options.artifacts.list(options.principal,{limit:Number.MAX_SAFE_INTEGER});
   const query=String(args.query??"").toLowerCase(),offset=Number(args.offset??0),limit=Math.min(Number(args.limit??50),200);
   const items=all.items.filter(v=>!query||v.filename.toLowerCase().includes(query));
   return {items:items.slice(offset,offset+limit),nextOffset:offset+limit<items.length?offset+limit:null};
  }
  if(args.workspacePath!==undefined){
   const destination=String(args.workspacePath);
   if(!path.posix.isAbsolute(destination)||destination.includes("\0"))throw new DomainError("workshop_file_path_invalid");
   const ids=(await run("/usr/bin/docker",["ps","-q","--no-trunc","--filter","label=openclaw.sandbox=1"])).stdout.trim().split(/\s+/).filter(Boolean);
   if(!ids.length)throw new DomainError("workshop_delivery_environment_unavailable");
   const container=selectWorkshopContainer(JSON.parse((await run("/usr/bin/docker",["inspect",...ids],{maxBuffer:4*1024*1024})).stdout),options.workshop);
   const temporary=await mkdtemp(path.join(tmpdir(),"hardy-data-export-"));
   try{
    const file=path.join(temporary,"content"),source=await options.artifacts.openDownload(id,options.principal,options.assertCurrent);
    await pipeline(source.stream,createWriteStream(file,{mode:0o600}));options.assertCurrent();
    // The same native environment verifier used by ordinary deliverables owns the destination.
    await run("/usr/bin/docker",["exec",container,"mkdir","-p",path.posix.dirname(destination)]);
    await run("/usr/bin/docker",["cp",file,container+":"+destination]);options.assertCurrent();
    return {artifact:prior,workspacePath:destination,writable:true};
   }finally{await rm(temporary,{recursive:true,force:true});}
  }
  const opened=await options.artifacts.openDownload(id,options.principal,options.assertCurrent),chunks:Buffer[]=[];
  const offset=Number(args.offset??0),limit=Number(args.limit??30000);let position=0;
  for await(const raw of opened.stream){const chunk=Buffer.from(raw),from=Math.max(0,offset-position),to=Math.min(chunk.length,offset+limit-position);if(to>from)chunks.push(chunk.subarray(from,to));position+=chunk.length;if(position>=offset+limit){opened.stream.destroy();break;}}
  return {artifact:prior,content:Buffer.concat(chunks).toString("utf8"),offset,nextOffset:offset+limit<prior!.byteLength?offset+limit:null,fullFileExport:"Set workspacePath to edit binary or large files in the workshop."};
 }
 if((args.workspacePath===undefined)===(args.content===undefined))throw new DomainError("file_path_or_content_required");
 if(prior?.audience==="private") options={...options,scope:{...options.scope,audience:"private"}};
 let saved;
 if(args.workspacePath!==undefined){
  const files=await captureWorkshopFiles({...options,configuration:options.workshop,sourceId:String(args.operationId),parentArtifactId:prior?.id,files:[String(args.workspacePath)]});saved=files[0];
 }else{
  const content=String(args.content),filename=String(args.filename??prior?.filename??"document.txt"),mimeType=String(args.mimeType??prior?.mimeType??"text/plain");
  saved=await options.artifacts.put(options.scope,options.principal,{bytes:Buffer.from(content),filename,mimeType,kind:"output",parentArtifactId:prior?.id,idempotencyKey:"data-file:"+String(args.operationId)});
 }
 options.assertCurrent();return {state:"committed",artifact:saved,...(prior?{previousArtifactId:prior.id,previousVersionRetained:true}:{})};
}
