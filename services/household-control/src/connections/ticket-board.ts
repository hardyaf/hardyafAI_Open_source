import type {IncomingMessage,ServerResponse} from "node:http";
import {connect} from "node:net";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {sendJson} from "../http-codec.ts";

const assets=new Map([["/tickets",["tickets.html","text/html"]],["/tickets/",["tickets.html","text/html"]],
  ["/tickets/board.css",["tickets.css","text/css"]],["/tickets/board.mjs",["tickets.mjs","text/javascript"]]]);
type Identity = (bytes:Buffer)=>"Alex"|"Viewer";
function dispatch(path:string,payload:object):Promise<{status:number,result?:unknown,error?:string}>{
  return new Promise((resolve,reject)=>{
    const client=connect(path),chunks:Buffer[]=[]; let size=0;
    client.setTimeout(20000,()=>client.destroy(Error("ticket_board_timeout")));
    client.on("error",reject);
    client.on("connect",()=>client.write(JSON.stringify(payload)+"\n"));
    client.on("data",(data:Buffer)=>{
      size+=data.length;
      if(size>8*1024*1024)client.destroy(Error("ticket_response_too_large"));else chunks.push(data);
    });
    client.on("end",()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString()));}catch(e){reject(e);}});
  });
}
export async function ticketRoute(req:IncomingMessage,res:ServerResponse,url:URL,root:string,
                                  readBody:()=>Promise<Buffer>,identity:Identity,
                                  socket="/run/hardy-ticket-board/lan.sock"){
  const asset=assets.get(url.pathname);
  if(!asset && url.pathname!=="/v1/ticket-review")return false;
  const peer=req.socket.remoteAddress?.replace(/^::ffff:/,"");
  const local=req.socket.localAddress?.replace(/^::ffff:/,"");
  if(!(req.socket as {encrypted?:boolean}).encrypted || !peer?.startsWith("192.168.1.") || peer===local ||
     req.headers.host!=="192.168.1.127:8443" || req.headers.forwarded || req.headers["cf-ray"] || req.headers["x-forwarded-for"]){
    sendJson(res,404,{error:"route_not_found"});return true;
  }
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Security-Policy","default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if(asset){
    if(!["HEAD","GET"].includes(req.method??"")){sendJson(res,405,{error:"method_not_allowed"});return true;}
    const bytes=await readFile(join(root,asset[0]));res.writeHead(200,{"Content-Type":asset[1]+"; charset=utf-8"});res.end(req.method==="HEAD"?undefined:bytes);return true;
  }
  if(req.method!=="POST"||url.search){sendJson(res,405,{error:"method_not_allowed"});return true;}
  const bytes=await readBody();
  if(bytes.length>48000){sendJson(res,413,{error:"ticket_request_too_large"});return true;}
  let data;try{data=JSON.parse(bytes.toString());}catch{sendJson(res,400,{error:"invalid_json"});return true;}
  if(!data||typeof data!=="object"||Array.isArray(data)){sendJson(res,400,{error:"invalid_request"});return true;}
  const actor=["list","diff"].includes(data.op)?"Viewer":identity(bytes);
  if(actor!=="Alex"&&!["list","diff"].includes(data.op)){sendJson(res,403,{error:"alex_approval_required"});return true;}
  const reply=await dispatch(socket,{...data,actor});
  sendJson(res,reply.status,reply.result??{error:reply.error});return true;
}
