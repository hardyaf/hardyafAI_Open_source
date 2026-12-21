import {ConnectionsError,object} from "./contracts.ts";
import type {GogRequest,GogResponse} from "../domain-runtime/gog-runner.ts";

type Destination = {preset?:string;connectionId?:string;sourceId?:string;service:string;target:string;account?:string;ownerProfileId:string};
function denied():never{throw new ConnectionsError("gog_connection_destination_not_allowed",403);}
export function gogTarget(input:GogRequest,row:Destination,actor:string,allowedAttendees:readonly string[]=[]){
  const {host,path,method,body}=input;
  if(!["GET","HEAD","POST","PATCH","PUT","DELETE"].includes(method)||typeof path!=="string"||!path.startsWith("/")||path.startsWith("//")||/[\\#\x00-\x20]/.test(path))denied();
  if(!["www.googleapis.com","gmail.googleapis.com","calendar.googleapis.com"].includes(host))denied();
  const rawPath=path.split("?")[0];
  const parts=rawPath.split("/").slice(1).map(p=>decodeURIComponent(p));
  if(parts.some(p=>p==="."||p===".."||/[\\/%\x00-\x1f]/.test(p)))denied();
  const url=new URL("https://"+host+path);
  for(const key of url.searchParams.keys())if(/^(?:\$.*|.*method.*|access_token|oauth_token|key|upload_protocol|upload_id)$/i.test(key))denied();
  const writing=!["GET","HEAD"].includes(method);
  if(!writing&&body)denied();
  const [api,version,resource,id,...rest]=parts;
  if(row.service==="gmail" && host!=="calendar.googleapis.com" && api==="gmail" && version==="v1" && resource==="users" && (id==="me" || id===row.account)){
    if(writing){
      // These are Gmail data resources. Settings that send or forward mail are handled separately.
      const [collection,action,sub]=rest;
      const allowedCollection=["messages","threads","labels","drafts"].includes(collection);
      if(allowedCollection && !rest.some(segment=>segment.toLowerCase()==="send"))return url;
      if(collection==="settings" && ["language","imap","pop"].includes(action) && !sub)return url;
      if(collection==="settings" && action==="filters"){
        if(method==="DELETE"&&sub)return url;
        if(method==="POST"&&!sub){
          const filter=object(JSON.parse(Buffer.from(body,"base64").toString("utf8")));
          if(!object(filter.action).forward)return url;
        }
      }
      denied();
    }
    return url;
  }
  if(row.service==="calendar" && host!=="gmail.googleapis.com" && api==="calendar" && version==="v3"){
    if (row.preset==="google_account" && row.ownerProfileId===actor && row.connectionId===row.sourceId) return url;
    if(method==="GET" && resource==="users" && id==="me" && rest[0]==="calendarList" && rest.length===2){
      const selected=rest[1];
      if(selected!=="primary" && selected!==row.target && !(row.target==="primary" && selected===row.account))denied();
      url.pathname="/calendar/v3/users/me/calendarList/"+encodeURIComponent(row.target);
      return url;
    }
    const bound=id==="primary" || id===row.target || (row.target==="primary" && id===row.account);
    if(resource!=="calendars"||!bound)denied();
    if(id==="primary" && row.target!=="primary"){
      parts[3]=row.target;
      url.pathname="/"+parts.map(encodeURIComponent).join("/");
    }
    if(writing){
      if(url.searchParams.has("destination") && url.searchParams.get("destination")!==row.target)denied();
      if(actor!==row.ownerProfileId){
        if(rest[0]!=="events" || (rest.length>2) || url.searchParams.has("sendNotifications") || !["none",""].includes(url.searchParams.get("sendUpdates")??""))denied();
        if(body){
          const event=object(JSON.parse(Buffer.from(body,"base64").toString("utf8")));
          const permitted=new Set(allowedAttendees.map(v=>v.toLowerCase()));
          if(event.attendees!==undefined && (!Array.isArray(event.attendees)||event.attendees.some(a=>typeof a?.email!=="string"||!permitted.has(a.email.toLowerCase()))))denied();
        }
      }
    }
    return url;
  }
  return denied();
}

export async function googleRelayFetch(token:string,input:GogRequest,url:URL,signal?:AbortSignal):Promise<GogResponse>{
  const response=await fetch(url,{method:input.method,redirect:"manual",signal,
    headers:{authorization:"Bearer "+token,...(input.contentType?{"content-type":input.contentType}:{}),
      ...(input.etag?{"if-match":input.etag}:{}),...(input.noneMatch?{"if-none-match":input.noneMatch}:{})},
    ...(input.body?{body:Buffer.from(input.body,"base64")}:{})});
  if(response.status>=300 && response.status<400 && response.status!==304)throw new ConnectionsError("gog_provider_redirect",409);
  return {status:response.status,body:Buffer.from(await response.arrayBuffer()).toString("base64"),contentType:response.headers.get("content-type")??"application/octet-stream",etag:response.headers.get("etag")??undefined};
}
