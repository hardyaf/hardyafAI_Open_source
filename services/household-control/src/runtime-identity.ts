import {createHash} from "node:crypto";
import {readdirSync,readFileSync} from "node:fs";
import {join,relative} from "node:path";
import {fileURLToPath} from "node:url";
import type {IncomingMessage,ServerResponse} from "node:http";
import {sendJson} from "./http-codec.ts";

// Capture once for this process. Later changes on disk must not change the answer.
export function installedRuntimeIdentity(){
  const root=fileURLToPath(new URL("./",import.meta.url));
  const files:string[]=[];
  function collect(dir:string){
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=join(dir,entry.name);
      if(entry.isDirectory())collect(path);
      else if(entry.isFile()&&entry.name.endsWith(".ts"))files.push(path);
    }
  }
  collect(root);
  const hash=createHash("sha256");
  for(const path of files.sort()){
    const body=readFileSync(path,"utf8").replaceAll("\r\n","\n");
    hash.update(relative(root,path).replaceAll("\\","/")+"\0"+createHash("sha256").update(body).digest("hex")+"\n");
  }
  const observed={digest:hash.digest("hex"),startedAt:new Date().toISOString()};
  return (request:IncomingMessage,response:ServerResponse,url:URL)=>{
    if(url.pathname!=="/internal/household-build")return false;
    const peer=request.socket.remoteAddress?.replace(/^::ffff:/,"");
    const local=request.socket.localAddress?.replace(/^::ffff:/,"");
    if(request.method!=="GET"||request.headers.forwarded||request.headers["cf-ray"]||request.headers["x-forwarded-for"]||
       (peer!=="::1"&&peer!=="127.0.0.1"&&peer!==local)){sendJson(response,404,{error:"route_not_found"});return true;}
    sendJson(response,200,observed);return true;
  };
}
