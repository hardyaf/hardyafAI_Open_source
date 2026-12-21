import {createHash} from "node:crypto";
import type {HouseholdDatabase} from "../../database.ts";
import {canSpeak,familyRoute,isFamilyChat} from "../../family-routing.ts";

export const shortHash=(value:string)=>createHash("sha256").update(value).digest("hex").slice(0,20);
export function scheduleMeta(description:unknown){
  const m=typeof description==="string" && /^Household task; audience=(personal|household)(?:; editor=([a-f0-9]{20}))?(?:; member=([a-f0-9]{64}))?$/.exec(description);
  return m?{scope:m[1] as "personal"|"household",editor:m[2],member:m[3]}:undefined;
}
export function scheduleAnchor(profileId:string,scope:"personal"|"household"){
  return "schedule-owner-"+scope+"-"+shortHash(profileId);
}
export function scheduleActors(db:HouseholdDatabase,job:Record<string,unknown>,agentId:string){
  const owner=job.owner as Record<string,unknown>|undefined,meta=scheduleMeta(job.description);
  if(!meta||owner?.agentId!==agentId||job.agentId!==agentId||typeof job.declarationKey!=="string"||typeof owner.sessionKey!=="string")return;
  const parts=/^household:([a-f0-9]{20}):([a-f0-9]{20}):[A-Za-z0-9._-]{1,128}$/.exec(job.declarationKey);
  if(!parts)return;
  const profiles=db.listProfiles();
  const creator=profiles.find(p=>shortHash(p.id)===parts[1]);
  if(!creator||creator.role==="child")return;
  const anchor=scheduleAnchor(creator.id,meta.scope),route=familyRoute(anchor);
  let family:boolean;
  if(owner.sessionKey===route.sessionKey && agentId===route.agentId && shortHash(anchor)===parts[2])family=true;
  else{
    const origin=db.scheduledOrigin(owner.sessionKey,true);
    if(!origin||shortHash(origin.id)!==parts[2]||origin.agentId!==agentId)return;
    family=isFamilyChat(origin);
    if(origin.audience==="private"&&origin.ownerProfileId!==creator.id ||
      family&&!canSpeak(creator,{...origin,deletedAt:null}) || !family&&creator.agentId!==agentId)return;
  }
  const actor=meta.editor?profiles.find(p=>shortHash(p.id)===meta.editor):creator;
  if(!actor||actor.role==="child"||!actor.capabilities.includes("chat")||["paused","offline"].includes(actor.status)||
    (actor.id!==creator.id && (meta.scope!=="household"||!actor.capabilities.includes("viewHouseholdStatus"))))return;
  const audience=meta.scope==="household"?"household":"private";
  return {creator,actor,family,scope:meta.scope,audience} as const;
}
