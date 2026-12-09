import {constants,readFileSync} from "node:fs";
import {lstat,mkdir,open,readdir,rename,unlink,writeFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import path from "node:path";
import {descriptor,integerProperty,NativeDomainError,scopeProperty,textProperty} from "../native-contracts.ts";
import type {NativeDomainContext,NativeScope} from "../native-contracts.ts";
import {closed,choice,integer,operation,record,text} from "../native-validation.ts";

const storeProperty={type:"string",enum:["knowledge","sources","notes","lists"]};
const location={scope:scopeProperty,memberId:{type:"string",description:"Enrolled member whose existing personal store to consult or update. Omit to use the signed speaker."},store:storeProperty,path:{type:"string",maxLength:1000}};
export const dataFileTools=[
  descriptor("household_memory_files_read","Browse or read the owner's canonical Knowledge, captured sources, reference notes or list files, including their writable .history copies. No managed-page naming restriction. Omit path to list a store; set action read for UTF-8 text. Offsets are bytes; nextOffset continues large files. Existing structured domain tools remain useful conveniences.","memory.read",{...location,action:{type:"string",enum:["list","read"]},offset:integerProperty(0,Number.MAX_SAFE_INTEGER),limit:integerProperty(1,200000)},["scope","store"]),
  descriptor("household_memory_files_write","Create, edit, append or remove files in the owner's canonical data stores. Supports any data type or page name. replace changes an exact unique oldText to newText while preserving the rest; write supplies the complete file; append adds content; remove deletes the selected file. Existing contents are copied to an accessible, writable .history path. expectedSha256 is optional concurrency checking, not an approval. Knowledge changes refresh the existing native index.","memory.write",{...location,action:{type:"string",enum:["write","replace","append","remove"]},content:{type:"string",maxLength:200000},oldText:textProperty(200000),newText:{type:"string",maxLength:200000},expectedSha256:{anyOf:[{type:"string",pattern:"^[a-f0-9]{64}$"},{type:"null"}]}},["scope","store","path","action"],"write"),
];
type Store="knowledge"|"sources"|"notes"|"lists";
export type DataFileRoots={vaults:Readonly<Record<string,string>>;workspaces:Readonly<Record<string,string>>;captureWorkspaces?:Readonly<Record<string,string>>};
const digest=(value:Buffer|string)=>createHash("sha256").update(value).digest("hex");
/** File access to existing canonical stores; no parallel database or index. */
export class NativeDataFiles {
  private readonly roots:DataFileRoots;
  constructor(roots:DataFileRoots){this.roots=roots;}
  private root(agentId:string,scope:NativeScope,store:Store,ownerAgentId="main"){
    if(store==="knowledge"){
      const vault=this.roots.vaults[agentId];if(!vault||!path.isAbsolute(vault))throw new NativeDomainError("data_store_unavailable",503);return vault;
    }
    const capture=this.roots.captureWorkspaces??this.roots.workspaces;
    const workspace=store==="sources"?this.roots.workspaces[agentId]:capture[ownerAgentId]??
      (capture.main && /^[a-z][a-z0-9-]{0,63}$/.test(ownerAgentId) ? path.join(path.dirname(capture.main),"workspace-"+ownerAgentId) : undefined);
    if(!workspace||!path.isAbsolute(workspace))throw new NativeDomainError("data_store_unavailable",503);
    if(store==="sources")return path.join(workspace,"memory","household-sources");
    const location=scope==="household"?path.join(path.dirname(workspace),"shared","household"):workspace;
    return store==="notes"?path.join(location,"notes"):location;
  }
  private parts(value:unknown,store:Store){
    const name=value===undefined?"":text(value,1000);
    if(name.includes("\\")||name.startsWith("/")||name.split("/").some(p=>p===".."||p==="."||!p)&&name!=="")throw new NativeDomainError("data_path_invalid");
    // Lists share a workspace with credentials/configuration-independent agent state.
    // Expose only the list file and its own history, never the workspace root.
    if(store==="lists"&&name&&!(/^LISTS\.md$/.test(name)||/^\.history\/lists(?:\/[^/]+)*$/.test(name)))throw new NativeDomainError("data_path_invalid");
    return name?name.split("/"):[];
  }
  private async directory(root:string,parts:string[],create=false){
    let current=root;
    for(const part of ["",...parts]){
      if(part)current=path.join(current,part);
      if(create)await mkdir(current,{recursive:true,mode:0o700});
      const stat=await lstat(current);
      if(!stat.isDirectory()||stat.isSymbolicLink())throw new NativeDomainError("data_path_invalid");
    }
    return current;
  }
  private async read(filename:string){
    const handle=await open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1)throw new NativeDomainError("data_path_invalid");return await handle.readFile();}finally{await handle.close();}
  }
  async snapshot(agentId:string,scope:NativeScope,lookup:string,context:NativeDomainContext){
    context.assertCurrent();if(!context.ownerAutonomy&&!context.familyLocal)throw new NativeDomainError("owner_data_access_required",403);
    const root=this.root(agentId,scope,"knowledge"),parts=this.parts(lookup,"knowledge");
    if(!parts.length)throw new NativeDomainError("data_file_path_required");
    const directory=await this.directory(root,parts.slice(0,-1));
    const before=await this.read(path.join(directory,parts.at(-1)!));
    const history=await this.directory(root,[".history"],true);
    const name=new Date().toISOString().replaceAll(":","-")+"-"+randomUUID()+"-"+parts.at(-1);
    context.assertCurrent();await writeFile(path.join(history,name),before,{mode:0o600,flag:"wx"});
    return {path:".history/"+name,sha256:digest(before)};
  }
  async execute(name:string,args:unknown,agentId:string,scope:NativeScope,context:NativeDomainContext){
    context.assertCurrent();if(!context.ownerAutonomy&&!context.familyLocal)throw new NativeDomainError("owner_data_access_required",403);
    const write=name===dataFileTools[1].name;
    const input=closed(args,["scope","memberId","store","path","action",...(write?["operationId","content","oldText","newText","expectedSha256"]:["offset","limit"])],["scope","store",...(write?["operationId","path","action"]:[])]);
    const store=choice(input.store,["knowledge","sources","notes","lists"]) as Store,root=this.root(agentId,scope,store,context.memberMemoryAgentId??context.agentId),parts=this.parts(input.path,store);
    if (scope==="household" && (store==="lists" || store==="notes")) {
      const current=context.assertCurrent;
      const policyFile=path.join(store==="notes"?path.dirname(root):root,"named-lists","household","policy.json");
      context={...context,assertCurrent(){
        current();
        let policy;
        try { policy=JSON.parse(readFileSync(policyFile,"utf8")); }
        catch(error){ if((error as {code?:string}).code==="ENOENT") return; throw error; }
        if(context.requesterStores && policy.owner===context.profileId)return;
        if(policy.sharing==="shared" || !write && policy.sharing==="read-only")return;
        throw new NativeDomainError(write?"list_read_only":"list_not_available",403);
      }};
      context.assertCurrent();
    }
    if(!write&&choice(input.action,["list","read"],"list")==="list"){
      let directory:string;try{directory=await this.directory(root,parts);}catch(e){if((e as {code?:string}).code==="ENOENT")return {store,path:parts.join("/"),entries:[]};throw e;}
      const entries=await readdir(directory,{withFileTypes:true});context.assertCurrent();
      return {store,path:parts.join("/"),entries:entries.filter(e=>!e.isSymbolicLink()&&(store!=="lists"||parts.length||["LISTS.md",".history"].includes(e.name))).map(e=>({name:e.name,type:e.isDirectory()?"directory":"file"}))};
    }
    if(!parts.length)throw new NativeDomainError("data_file_path_required");
    const directory=await this.directory(root,parts.slice(0,-1),write),filename=path.join(directory,parts.at(-1)!);
    let before:Buffer|null;try{before=await this.read(filename);}catch(e){if((e as {code?:string}).code==="ENOENT")before=null;else throw e;}
    if(!write){
      if(before===null)throw new NativeDomainError("data_file_not_found",404);
      const offset=integer(input.offset,0,0,Number.MAX_SAFE_INTEGER),limit=integer(input.limit,30000,1,200000),end=Math.min(before.length,offset+limit);
      context.assertCurrent();return {store,path:parts.join("/"),sha256:digest(before),byteLength:before.length,offset,content:before.subarray(offset,end).toString("utf8"),nextOffset:end<before.length?end:null};
    }
    operation(input.operationId);const action=choice(input.action,["write","replace","append","remove"]);
    if(input.expectedSha256!==undefined&&input.expectedSha256!==(before===null?null:digest(before)))throw new NativeDomainError("data_revision_conflict",409);
    let after:Buffer|null;
    if(action==="remove"){if(before===null)return {state:"committed",store,path:parts.join("/"),removed:true,alreadyAbsent:true};after=null;}
    else if(action==="replace"){
      if(before===null)throw new NativeDomainError("data_file_not_found",404);
      const old=text(input.oldText,200000),next=typeof input.newText==="string"?input.newText:undefined;
      if(next===undefined||next.length>200000)throw new NativeDomainError("invalid_arguments");
      const content=before.toString("utf8"),at=content.indexOf(old);
      if(at<0||content.indexOf(old,at+old.length)>=0)throw new NativeDomainError("data_replace_match_required",409);
      after=Buffer.from(content.slice(0,at)+next+content.slice(at+old.length));
    }else{
      if(typeof input.content!=="string"||input.content.length>200000)throw new NativeDomainError("invalid_arguments");
      after=action==="append"?Buffer.concat([before??Buffer.alloc(0),Buffer.from(input.content)]):Buffer.from(input.content);
    }
    if(before!==null&&after!==null&&before.equals(after))return {state:"committed",store,path:parts.join("/"),sha256:digest(after),unchanged:true};
    let historyPath:string|undefined;
    if(before!==null){
      const historyParts=[".history",...(store==="lists"?["lists"]:[]),new Date().toISOString().replaceAll(":","-")+"-"+randomUUID()+"-"+parts.at(-1)];
      const history=await this.directory(root,historyParts.slice(0,-1),true);historyPath=historyParts.join("/");
      context.assertCurrent();await writeFile(path.join(history,historyParts.at(-1)!),before,{mode:0o600,flag:"wx"});
    }
    context.assertCurrent();let latest:Buffer|null;try{latest=await this.read(filename);}catch(e){if((e as {code?:string}).code==="ENOENT")latest=null;else throw e;}
    if((latest===null?null:digest(latest))!==(before===null?null:digest(before)))throw new NativeDomainError("data_revision_conflict",409);
    if(after===null)await unlink(filename);
    else{
      const temporary=path.join(directory,".data-write-"+randomUUID());const handle=await open(temporary,"wx",0o600);
      try{await handle.writeFile(after);await handle.sync();await handle.close();context.assertCurrent();await rename(temporary,filename);}finally{await handle.close().catch(()=>{});await unlink(temporary).catch(e=>{if(e.code!=="ENOENT")throw e;});}
    }
    return {state:"committed",store,path:parts.join("/"),removed:after===null,sha256:after===null?null:digest(after),historyPath};
  }
}
