import {execFile} from "node:child_process";
import {mkdir,mkdtemp,open,realpath,rm,writeFile} from "node:fs/promises";
import {constants} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import path from "node:path";
import {gogWorker} from "./gog-worker.ts";
import {promisify} from "node:util";
import {NativeDomainError} from "../domains/native-contracts.ts";

export type GogRequest={host:string;path:string;method:string;body:string;contentType:string;etag?:string;noneMatch?:string};
export type GogResponse={status:number;body:string;contentType:string;etag?:string};
export type GogFiles={inputFiles?:{name:string;dataBase64:string}[];returnFiles?:string[]};
const execute=promisify(execFile);
const binary="/opt/hardy-home-credentials/runtime/bin/gog";

function localName(value:string){
  if(typeof value!=="string"||!value||value.includes("\0")||value.split("/").some(s=>!s||s==="."||s===".."))
    throw new NativeDomainError("gog_relative_filename_required",400);
  return value;
}
export async function runGog(argv:string[],relay:(r:GogRequest)=>Promise<GogResponse>,signal?:AbortSignal,executable=binary,files:GogFiles={}){
  const dir=await mkdtemp(path.join(tmpdir(),"hardy-gog-"));
  const work=path.join(dir,"work"),socketDir=path.join(dir,"relay");
  let relayError:unknown;
  let mutationStarted=false;
  let mutationMayHaveApplied=false;
  const server=createServer(async(req,res)=>{
    try{
      // Discovery publishes method schemas; this path never carries a connection, user query, or token.
      if(req.method==="GET" && req.url?.startsWith("/discovery/v1/apis")){
        const pathname=req.url.split("?")[0];
        if(!["/discovery/v1/apis","/discovery/v1/apis/calendar/v3/rest","/discovery/v1/apis/gmail/v1/rest"].includes(pathname)){
          res.writeHead(404);res.end();return;
        }
        const doc=await fetch("https://www.googleapis.com"+pathname,{redirect:"error",signal});
        res.writeHead(doc.status,{"content-type":"application/json"});res.end(Buffer.from(await doc.arrayBuffer()));return;
      }
      const chunks:Buffer[]=[];
      for await(const chunk of req)chunks.push(Buffer.from(chunk));
      const method=req.method??"";
      if(!["GET","HEAD"].includes(method))mutationStarted=true;
      const result=await relay({host:String(req.headers["x-forwarded-host"]??""),path:req.url??"",method,
        contentType:String(req.headers["content-type"]??""),body:Buffer.concat(chunks).toString("base64"),
        etag:req.headers["if-match"],noneMatch:req.headers["if-none-match"]});
      if(!["GET","HEAD"].includes(method) && (result.status<300 || result.status>=500))mutationMayHaveApplied=true;
      const body=Buffer.from(result.body,"base64");
      res.writeHead(result.status,{"content-type":result.contentType||"application/octet-stream","content-length":body.length,...(result.etag?{etag:result.etag}:{})});
      res.end(body);
    }catch(e){relayError=e;res.writeHead(403,{"content-type":"application/json"});res.end('{"error":{"message":"connection request failed"}}');}
  });
  try{
    await mkdir(work);await mkdir(socketDir);
    for(const file of files.inputFiles??[]){
      const name=path.join(work,localName(file.name));
      await mkdir(path.dirname(name),{recursive:true});
      await writeFile(name,Buffer.from(file.dataBase64,"base64"),{flag:"wx",mode:0o600});
    }
    await new Promise<void>((resolve,reject)=>server.once("error",reject).listen(path.join(socketDir,"socket"),resolve));
    const args=["--unshare-all","--die-with-parent","--new-session","--clearenv","--setenv","HOME","/work","--ro-bind","/usr","/usr",
      "--symlink","usr/lib","/lib","--symlink","usr/lib64","/lib64","--dev","/dev","--tmpfs","/tmp","--bind",work,"/work",
      "--ro-bind",socketDir,"/relay","--ro-bind",executable,"/gog","--chdir","/work",
      "--","/usr/bin/python3","-I","-c",gogWorker,...argv];
    try{
      const {stdout}=await execute("/usr/bin/bwrap",args,{signal,maxBuffer:32*1024*1024,encoding:"utf8"});
      if(relayError)throw relayError;
      let result:unknown=stdout;
      try{result=JSON.parse(stdout);}catch{/* CLI help and plain output may be text. */}
      if(!files.returnFiles?.length)return result;
      const exported=[];
      for(const name of files.returnFiles){
        const full=await realpath(path.join(work,localName(name)));
        if(!full.startsWith(work+path.sep))throw new NativeDomainError("gog_relative_filename_required",400);
        const handle=await open(full,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
        try{
          if(!(await handle.stat()).isFile())throw new NativeDomainError("gog_regular_file_required",400);
          exported.push({name,dataBase64:(await handle.readFile()).toString("base64")});
        }finally{await handle.close();}
      }
      return {result,files:exported};
    }catch(e){
      if(mutationMayHaveApplied)throw new NativeDomainError("gog_command_incomplete_check_provider_state",503,"unknown");
      if(relayError)throw relayError;
      if(e instanceof NativeDomainError)throw e;
      const failure=e as {stderr?:string};
      if(mutationStarted)throw new NativeDomainError("gog_command_incomplete_check_provider_state",503,"unknown");
      if(failure.stderr)return {success:false,error:failure.stderr.trim()};
      throw new NativeDomainError("gog_process_unavailable",503);
    }
  }finally{
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(dir,{recursive:true,force:true});
  }
}
