import type {HouseholdDatabase} from "../database.ts";
import {canSpeak,isFamilyChat} from "../family-routing.ts";
import type {NativeAdmissionOptions,NativeEntryRule} from "./native-admission.ts";
import type {ProfileDomainGrant} from "./native-scope.ts";
import type {NativeDeliveryTarget} from "../domains/native-contracts.ts";
import type {MessageTaskContext} from "../request-context.ts";
type Json=Record<string,unknown>;

export class ScheduledAccess {
  readonly database:HouseholdDatabase;
  readonly rules:NativeEntryRule[];
  readonly options:Pick<NativeAdmissionOptions,"schedulingEnabled"|"profileGrants"|"notificationTargets">;
  constructor(db:HouseholdDatabase,rules:NativeEntryRule[],options:ScheduledAccess["options"]){this.database=db;this.rules=rules;this.options=options;}
  externalCurrent(packet:MessageTaskContext,profileId:string){
    if(packet.origin?.kind==="discord")return this.rules.some(rule=>rule.profileId===profileId&&rule.externalUserId===packet.origin!.externalUserId&&rule.channelId===packet.origin!.channelId&&rule.audience===(packet.origin!.shared?"household":"private"));
    // The trusted native job snapshot authorizes this run, not every later job
    // revision. Cancelling a declaration affects future runs; user cancellation
    // of this admitted run separately invalidates its source/control watermark.
    if(packet.origin?.kind!=="scheduled"||!this.options.schedulingEnabled||typeof packet.origin.jobId!=="string"||!packet.origin.sourceId.startsWith("native-cron:")||
      !Array.isArray(packet.scheduledTools)||typeof packet.scheduledRevision!=="string"||!packet.scheduledRevision)return false;
    const grant=this.options.profileGrants[profileId];
    const routeId=packet.scheduledRouteProfileId??profileId,routeGrant=this.options.profileGrants[routeId];
    return Boolean(grant?.enabled&&grant.domains.includes("schedule")&&(!packet.origin.shared||grant.scopes.includes("household")&&grant.sharedDomains.includes("schedule"))&&
      grant.scopes.includes(packet.origin.shared ? "household" : "personal")&&
      Boolean(routeGrant?.enabled&&routeGrant.domains.includes("schedule")&&packet.scheduledScope&&this.scheduledDelivery(packet.scheduledDelivery,routeId,routeGrant,packet.scheduledScope)));
  }
  scheduledDelivery(value:unknown,profileId:string,grant:ProfileDomainGrant,selected:"personal"|"household",rules:NativeEntryRule[]=this.rules,notificationTargets=this.options.notificationTargets):{mode:"none"}|({mode:"announce"}&NativeDeliveryTarget)|null{
    const delivery=value&&typeof value==="object"&&!Array.isArray(value)?value as Json:{};
    if(delivery.mode==="none")return {mode:"none"};
    if(delivery.mode!=="announce"||typeof delivery.channel!=="string"||typeof delivery.to!=="string")return null;
    const same=(target:NativeDeliveryTarget)=>["channel","to","accountId","threadId"].every(key=>{
      const actual=String(delivery[key]??""),expected=String((target as unknown as Json)[key]??"");
      return key==="to"&&target.channel==="discord"&&expected.startsWith("channel:")?actual===expected||actual===expected.slice(8):actual===expected;
    });
    const eligible=(target:NativeDeliveryTarget)=>same(target)&&(selected!=="personal"||target.audience==="private")&&(target.audience!=="household"||grant.scopes.includes("household")&&grant.sharedDomains.includes("schedule"));
    if(delivery.channel==="hardy-home"){
      const conversation=this.database.getConversation(delivery.to);
      if(conversation&&delivery.accountId===profileId&&(isFamilyChat(conversation)?Boolean(this.database.getProfile(profileId)&&canSpeak(this.database.getProfile(profileId)!,{...conversation,deletedAt:null})):conversation.agentId===this.database.getProfile(profileId)?.agentId)&&
        (conversation.audience==="private"?conversation.ownerProfileId===profileId:grant.scopes.includes("household")&&grant.sharedDomains.includes("schedule"))&&
        (selected!=="personal"||conversation.audience==="private"))return {mode:"announce",channel:"hardy-home",to:conversation.id,accountId:profileId,audience:conversation.audience};
      return null;
    }
    const protectedTarget=notificationTargets?.[profileId];
    if(protectedTarget&&eligible(protectedTarget))return {mode:"announce",...protectedTarget};
    const profile=this.database.getProfile(profileId);
    for(const rule of rules){
      if(rule.profileId!==profileId||rule.agentId!==profile?.agentId)continue;
      const target:NativeDeliveryTarget={channel:"discord",to:"channel:"+rule.channelId,audience:rule.audience};
      if(eligible(target))return {mode:"announce",...target};
    }
    return null;
  }
}
