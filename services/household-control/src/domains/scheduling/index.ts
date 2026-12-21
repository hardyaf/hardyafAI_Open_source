import { operationalFailure } from "../../platform/diagnostic-native.ts";
import type { Scope } from "./capability.ts";
import type {ScheduleMemberAccess} from "./member-access.ts";
import { scheduleAnchor, scheduleMeta } from "./ownership.ts";
import { familyRoute } from "../../family-routing.ts";
import {scheduleDeliverySessionKey} from "./delivery-session.ts";
import type {QueuedNoticePolicy} from "./delivery-session.ts";
import { createHash } from "node:crypto";
import { descriptor, integerProperty, NativeDomainError, objectSchema, scopeProperty, textProperty } from "../native-contracts.ts";
import type { NativeDomainContext, NativeJson, NativeRpcPort } from "../native-contracts.ts";
import { boolean, closed, integer, operation, record, rfc3339Instant, scope, text, timezone } from "../native-validation.ts";

const at=objectSchema({kind:{const:"at"},at:{type:"string",format:"date-time",maxLength:40}},["kind","at"]);
const every=objectSchema({kind:{const:"every"},everyMs:integerProperty(60_000,31_536_000_000)},["kind","everyMs"]);
const cron=objectSchema({kind:{const:"cron"},expr:textProperty(160),timeZone:textProperty(100)},["kind","expr","timeZone"]);
const scheduleProperty={oneOf:[at,every,cron]};
const capabilityRequest=objectSchema({mode:{const:"capability"},service:{enum:["google","gmail","calendar"]},connectionId:textProperty(128),purpose:textProperty(600),
  permissions:{type:"array",minItems:1,uniqueItems:true,items:{enum:["read","file","write","delete"]}}},["mode","connectionId","purpose"]);
const connectionAccess={oneOf:[{const:"standard"},capabilityRequest,objectSchema({mode:{const:"mail_filing"},connectionId:textProperty(128)},["mode","connectionId"])],
  description:"Request a credential for this job and Google account. The owner approves the job and expiry. Describe the task for Jarvis in purpose. Standard revokes the job credential."};
const deliveryProperty=objectSchema({mode:{enum:["announce","none"]},destination:{enum:["current","notifications","project"]},project:textProperty(160)},["mode"]);
export const scheduleTools=[
  descriptor("household_schedule_list","Read only scheduled household tasks available to this household or personal to the signed member. Use reportTargetQuery to find named project and plane destinations.","schedule.read",{limit:integerProperty(1,100),offset:integerProperty(0,1_000_000),reportTargetQuery:textProperty(160)},[]),
  descriptor("household_schedule_get","Read a job, active run, prior result, timing, failures and recent run receipts. runningAtMs means a run is underway even if nextRunAtMs is in the past. Page with runOffset.","schedule.read",{jobId:textProperty(200),runLimit:integerProperty(1,50),runOffset:integerProperty(0,1_000_000)},["jobId"]),
  descriptor("household_schedule_create","Declare an owned scheduled task with native delivery to the current conversation by default, or the protected notification route. Set delivery.mode none only for deliberately quiet work. Use project and its exact title or ID to report into another project. Set enabled true to activate. Current app requests deliver into this conversation; notifications explicitly selects the configured private notification route.","schedule.write",{scope:scopeProperty,name:textProperty(180),message:textProperty(20_000),schedule:scheduleProperty,enabled:{type:"boolean"},connectionAccess,delivery:deliveryProperty},["scope","name","message","schedule"],"write"),
  descriptor("household_schedule_update","Edit a shared household or signed member’s personal task with its exact native configRevision. Select current, notifications, or project using its exact title or ID. Use connectionAccess capability to request the owner's approval or standard to revoke the job grant.","schedule.write",{jobId:textProperty(200),expectedConfigRevision:textProperty(128),name:textProperty(180),message:textProperty(20_000),schedule:scheduleProperty,enabled:{type:"boolean"},connectionAccess,delivery:deliveryProperty},["jobId","expectedConfigRevision"],"write"),
  descriptor("household_schedule_cancel","Disable an owned scheduled task with an exact revision, retaining its native history. This does not roll back prior completed work.","schedule.write",{jobId:textProperty(200),expectedConfigRevision:textProperty(128)},["jobId","expectedConfigRevision"],"write"),
  descriptor("household_schedule_remove","Delete an exact owned native schedule only under a current destructive approval. Prefer cancel to retain its operational history.","schedule.write",{jobId:textProperty(200)},["jobId"],"write"),
];

export type ScheduleDomainConfig={memberAccess?:ScheduleMemberAccess;allowActivation:boolean;scheduledTools:readonly string[];queuedNoticePolicy?:QueuedNoticePolicy;deliveryScopeReady?:()=>boolean};
function hash(value:string):string{return createHash("sha256").update(value).digest("hex").slice(0,20);}
function normalizeSchedule(value:unknown):NativeJson {
  const input=record(value);
  if(input.kind==="at") {
    closed(value,["kind","at"],["kind","at"]);const at=rfc3339Instant(input.at);
    return {kind:"at",at};
  }
  if(input.kind==="every") {closed(value,["kind","everyMs"],["kind","everyMs"]);return {kind:"every",everyMs:integer(input.everyMs,60_000,60_000,31_536_000_000)};}
  if(input.kind==="cron") {
    closed(value,["kind","expr","timeZone"],["kind","expr","timeZone"]);const expr=text(input.expr,160);
    if(!/^[0-9A-Za-z*,/\-?#LW\s]+$/.test(expr)||![5,6].includes(expr.trim().split(/\s+/).length))throw new NativeDomainError("invalid_cron_expression");
    return {kind:"cron",expr,tz:timezone(input.timeZone)};
  }
  throw new NativeDomainError("invalid_schedule_kind");
}
function jobFrom(value:unknown):NativeJson {
  const result=record(value);return result.job&&typeof result.job==="object"?record(result.job):result;
}
function isOwned(job:NativeJson,context:NativeDomainContext):boolean {
  const owner=job.owner&&typeof job.owner==="object"?record(job.owner):{};
  const meta=scheduleMeta(job.description);
  if(owner.agentId!==context.agentId||job.agentId!==context.agentId||!meta||typeof job.declarationKey!=="string"||
    !/^household:[a-f0-9]{20}:[a-f0-9]{20}:[A-Za-z0-9._-]{1,128}$/.test(job.declarationKey))return false;
  return job.declarationKey.startsWith("household:"+hash(context.profileId)+":") ||
    meta.scope==="household"&&context.allowedScopes.includes("household")&&context.householdScheduleManagement===true;
}
function assertDelivery(job:NativeJson,expected:NativeJson):void {
  const actual=job.delivery&&typeof job.delivery==="object"?record(job.delivery):{};
  if(actual.mode!==expected.mode||expected.mode==="announce"&&["channel","to","accountId","threadId"].some(key=>String(actual[key]??"")!==String(expected[key]??"")))
    throw new NativeDomainError("schedule_delivery_readback_mismatch",502,"unknown");
}
function definition(job:NativeJson) {
  return {key:String(job.declarationKey),scope:String(scheduleMeta(job.description)?.scope),
    message:String(record(job.payload).message),delivery:record(job.delivery)};
}
const numericFields=["nextRunAtMs","lastRunAtMs","runningAtMs","lastDurationMs","consecutiveErrors","consecutiveSkipped",
  "scheduleErrorCount","scheduleActivatedAtMs","lastDeliveredAtMs","lastDeliveryAttemptAtMs","lastFailureAlertSentAtMs"];
const runStates=["running","ok","error","skipped","failed","cancelled","completed","pending"];
const deliveryStates=["delivered","not-delivered","not-requested","unknown","pending","failed","suppressed","not-started"];
function timing(target:NativeJson,source:NativeJson,keys:string[]){
  for(const key of keys)if(Number.isSafeInteger(source[key])&&Number(source[key])>=0)target[key]=source[key];
}
function runState(job:NativeJson):NativeJson{
  const data={...job,...(job.state&&typeof job.state==="object"?record(job.state):{})};
  const value:NativeJson={};
  timing(value,data,numericFields);
  const last=data.lastRunStatus??data.lastStatus;
  if(typeof last==="string"&&runStates.includes(last))value.lastRunStatus=last;
  for(const field of ["lastDeliveryStatus","lastFailureNotificationDeliveryStatus"])
    if(typeof data[field]==="string"&&deliveryStates.includes(data[field] as string))value[field]=data[field];
  if(typeof data.lastDelivered==="boolean")value.lastDelivered=data.lastDelivered;
  if(typeof data.deliverySuppressionReason==="string"&&["ambiguous","duplicate","silent","no-reply","heartbeat","empty","disabled","already-delivered","no-output"].includes(data.deliverySuppressionReason))value.deliverySuppressionReason=data.deliverySuppressionReason;
  if(value.lastRunStatus!=="ok"&&data.lastError)value.lastFailure=operationalFailure(data.lastError);
  if(data.lastDeliveryError)value.lastDeliveryFailure=operationalFailure(data.lastDeliveryError);
  value.running=value.runningAtMs!==undefined;
  if(value.running)value.runningForMs=Math.max(0,Date.now()-Number(value.runningAtMs));
  return value;
}
function receipt(entry:NativeJson){
  const result:NativeJson={};
  timing(result,entry,["ts","runAtMs","durationMs","nextRunAtMs"]);
  if(typeof entry.status==="string"&&runStates.includes(entry.status))result.status=entry.status;
  if(typeof entry.deliveryStatus==="string"&&deliveryStates.includes(entry.deliveryStatus))result.deliveryStatus=entry.deliveryStatus;
  if(typeof entry.delivered==="boolean")result.delivered=entry.delivered;
  if(entry.error)result.failure=operationalFailure(entry.error);
  if(entry.deliveryError)result.deliveryFailure=operationalFailure(entry.deliveryError);
  return result;
}

function project(job:NativeJson, access?:ScheduleMemberAccess):NativeJson {
  const meta=scheduleMeta(job.description);
  const memberGrant=meta?.member?access?.describe(meta.member,definition(job),String(job.id)):undefined;
  const cap=memberGrant?.capability;
  const result:NativeJson={connectionAccess:cap?{mode:"capability",connectionId:cap.connectionId,service:cap.service,permissions:cap.permissions,purpose:cap.purpose}:meta?.member?"approval_required":"standard",
    ...(meta?.member?{grantId:meta.member,memberGrant}:{})};
  for(const key of ["id","name","description","enabled","schedule","configRevision","createdAtMs","updatedAtMs"])if(job[key]!==undefined)result[key]=job[key];
  Object.assign(result,runState(job));
  if(job.delivery&&typeof job.delivery==="object") {
    const delivery=record(job.delivery),safe:NativeJson={mode:["none","announce"].includes(String(delivery.mode))?delivery.mode:"unsupported"};
    if(delivery.mode==="announce")for(const key of ["channel","to","accountId","threadId"])if(delivery[key]!==undefined)safe[key]=delivery[key];
    result.delivery=safe;
  }
  if(job.payload&&typeof job.payload==="object") {
    const payload=record(job.payload);
    if(payload.kind==="agentTurn"&&typeof payload.message==="string")result.message=payload.message;
  }
  return result;
}
export class ScheduleDomain {
  private readonly config:ScheduleDomainConfig;
  private readonly rpc:NativeRpcPort;
  constructor(config:ScheduleDomainConfig,rpc:NativeRpcPort){this.config=config;this.rpc=rpc;}
  private memberGrant(access:unknown, definition:{key:string;scope:string;message:string;delivery:NativeJson}, op:string, context:NativeDomainContext, jobName:string) {
    if(access===undefined || access==="standard")return undefined;
    if(!context.scheduleProposalSource || !this.config.memberAccess)throw new NativeDomainError("schedule_proposal_source_required",403);
    if(access==="member")throw new NativeDomainError("schedule_named_connection_required",400);
    const input=record(access);
    const filing=input.mode==="mail_filing";
    closed(input,filing?["mode","connectionId"]:["mode","connectionId","service","permissions","purpose"],filing?["mode","connectionId"]:["mode","connectionId","purpose"]);
    if(!filing && (input.mode!=="capability" || input.permissions!==undefined && !Array.isArray(input.permissions)))throw new NativeDomainError("invalid_schedule_connection_access");
    return this.config.memberAccess.issue(definition,op,context,{connectionId:text(input.connectionId,128),
      ...(filing?{service:"gmail" as const}:input.service!==undefined?{service:input.service as "gmail"|"calendar"}:{}),
      purpose:filing?jobName:text(input.purpose,600), permissions:filing?["read","file"]:(input.permissions??[]) as Scope[]},jobName);
  }
  private async owned(id:unknown,context:NativeDomainContext):Promise<NativeJson> {
    const jobId=text(id,200);
    const job=jobFrom(await this.rpc.request("cron.get",{id:jobId},context));
    if(!isOwned(job,context))throw new NativeDomainError("schedule_not_found",404);
    return job;
  }
  private activation(value:unknown):boolean {
    const enabled=boolean(value,this.config.allowActivation);
    if(enabled&&!this.config.allowActivation)throw new NativeDomainError("scheduled_authorization_not_configured",409);
    if(enabled&&this.config.queuedNoticePolicy==="recheck_each_attempt")throw new NativeDomainError("native_scheduled_delivery_retry_guard_unavailable",409);
    if(enabled&&this.config.deliveryScopeReady&&!this.config.deliveryScopeReady())throw new NativeDomainError("native_scheduled_delivery_scope_unavailable",409);
    return enabled;
  }
  private delivery(value:unknown,context:NativeDomainContext,selected:"personal"|"household"):NativeJson {
    const input=value===undefined?{mode:"announce"}:closed(value,["mode","destination","project"],["mode"]);
    if((input.project!==undefined)!==(input.destination==="project"))throw new NativeDomainError("schedule_project_required");
    if(input.mode==="none"){if(input.destination!==undefined)throw new NativeDomainError("quiet_schedule_has_no_destination");return {mode:"none"};}
    if(input.mode!=="announce"||input.destination!==undefined&&!["current","notifications","project"].includes(String(input.destination)))throw new NativeDomainError("invalid_schedule_delivery");
    let target=input.destination==="notifications"?context.notificationTarget:context.deliveryTarget;
    if(input.destination==="project"){
      const query=text(input.project,160);
      const matches=context.reportTargets?.(query).filter(t=>t.to===query||t.title.toLowerCase()===query.toLowerCase())??[];
      if(matches.length!==1)throw new NativeDomainError(matches.length?"schedule_project_ambiguous":"schedule_project_not_found");
      target=matches[0];
    }
    if(!target)throw new NativeDomainError("schedule_delivery_destination_unavailable",409);
    if(selected==="personal"&&target.audience!=="private")throw new NativeDomainError("private_schedule_shared_delivery_forbidden",403);
    context.assertCurrent();
    return {mode:"announce",channel:target.channel,to:target.to,...(target.accountId?{accountId:target.accountId}:{}),...(target.threadId?{threadId:target.threadId}:{})};
  }
  async execute(name:string,args:unknown,context:NativeDomainContext):Promise<unknown> {
    context.assertCurrent();
    if(name==="household_schedule_list") {
      const input=closed(args,["limit","offset","reportTargetQuery"]);
      const raw=record(await this.rpc.request("cron.list",{agentId:context.agentId,includeDisabled:true,limit:integer(input.limit,50),offset:integer(input.offset,0,0,1_000_000),includeDeliveryPreviews:false},context));
      const jobs=(Array.isArray(raw.jobs)?raw.jobs:[]).map(record).filter(job=>isOwned(job,context)).map(job=>project(job,this.config.memberAccess));
      const limit=integer(input.limit,50),offset=integer(input.offset,0,0,1_000_000);
      return {source:"native_scheduler",untrusted:true,jobs,...(typeof input.reportTargetQuery==="string"?{
        reportTargets:context.reportTargets?.(input.reportTargetQuery).slice(0,100).map(({to,title,audience})=>({id:to,title,audience}))??[]}:{}),count:jobs.length,nextOffset:Number.isSafeInteger(raw.nextOffset)&&Number(raw.nextOffset)>offset?Number(raw.nextOffset):raw.hasMore===true?(Array.isArray(raw.jobs)&&raw.jobs.length?offset+raw.jobs.length:null):(Array.isArray(raw.jobs)&&raw.jobs.length===limit?offset+limit:null)};
    }
    if(name==="household_schedule_get") {
      const input=closed(args,["jobId","runLimit","runOffset"],["jobId"]);
      const limit=integer(input.runLimit,5,1,50),offset=integer(input.runOffset,0,0,1_000_000);
      const owned=await this.owned(input.jobId,context),job=project(owned,this.config.memberAccess);
      // Failure to load ancillary receipts must not obscure the live job or its grant.
      try {
        const page=record(await this.rpc.request("cron.runs",{id:owned.id,scope:"job",limit,offset,sortDir:"desc"},context));
        if(!Array.isArray(page.entries))throw new Error("missing receipts");
        job.recentRuns=page.entries.filter(x=>x&&typeof x==="object"&&x.jobId===owned.id)
          .slice(0,limit).map(receipt);
        if(page.hasMore&&Number.isSafeInteger(page.nextOffset)&&Number(page.nextOffset)>offset)job.nextRunOffset=page.nextOffset;
      } catch {job.runHistoryUnavailable=true;}
      context.assertCurrent();
      return {source:"native_scheduler",untrusted:true,job};
    }
    if(name==="household_schedule_create") {
      const input=closed(args,["operationId","scope","name","message","schedule","enabled","delivery","connectionAccess"],["operationId","scope","name","message","schedule"]);
      const selected=scope(input.scope,context),op=operation(input.operationId),enabled=this.activation(input.enabled);
      const family=context.sessionKey===familyRoute(context.conversationId).sessionKey;
      const anchor=family?scheduleAnchor(context.profileId,selected):context.conversationId;
      const ownerKey=family?familyRoute(anchor).sessionKey:context.sessionKey;
      const declarationKey="household:"+hash(context.profileId)+":"+hash(anchor)+":"+hash(op);
      const delivery=this.delivery(input.delivery,context,selected);
      const message=text(input.message,20_000);
      const member=this.memberGrant(input.connectionAccess,{key:declarationKey,scope:selected,message,delivery},op,context,text(input.name,180));
      const authorizationReady=this.config.allowActivation&&this.config.queuedNoticePolicy!=="recheck_each_attempt"&&(!this.config.deliveryScopeReady||this.config.deliveryScopeReady());
      context.assertCurrent();
      const result=await this.rpc.request("cron.add",{name:text(input.name,180),declarationKey,owner:{agentId:context.agentId,sessionKey:ownerKey},agentId:context.agentId,sessionKey:scheduleDeliverySessionKey(context.agentId,declarationKey),description:"Household task; audience="+selected+(member?"; member="+member:""),schedule:normalizeSchedule(input.schedule),enabled,deleteAfterRun:false,sessionTarget:"isolated",wakeMode:"now",payload:{kind:"agentTurn",message:text(input.message,20_000),toolsAllow:[...this.config.scheduledTools],toolsAllowIsDefault:false,timeoutSeconds:0},delivery,...(delivery.mode==="none"?{failureAlert:false}:{})},context);
      const job=jobFrom(result);if(!isOwned(job,context)||scheduleMeta(job.description)?.member!==member)throw new NativeDomainError("native_schedule_receipt_invalid",502,"unknown");assertDelivery(job,delivery);
      if(member)this.config.memberAccess!.bindJob(member,text(job.id,200));
      return {source:"native_scheduler",state:"committed",untrusted:true,job:project(job,this.config.memberAccess),activation:enabled?"enabled":"disabled",authorizationReady,deliveryAuthorizationBoundary:this.config.queuedNoticePolicy==="recheck_each_attempt"?"activation_blocked_retry_guard_unavailable":"native_preparation_then_committed_queue"};
    }
    if(!["household_schedule_update","household_schedule_cancel","household_schedule_remove"].includes(name))throw new NativeDomainError("unknown_tool",404);
    const remove=name==="household_schedule_remove",cancel=name==="household_schedule_cancel";
    const input=closed(args,["operationId","jobId",...(!remove?["expectedConfigRevision"]:[]),...(!remove&&!cancel?["name","message","schedule","enabled","delivery","connectionAccess"]:[])],["operationId","jobId",...(!remove?["expectedConfigRevision"]:[])]);
    operation(input.operationId);const job=await this.owned(input.jobId,context);
    const meta=scheduleMeta(job.description)!;
    if(remove) {
      if(!context.destructiveApproved&&!context.ownerAutonomy)throw new NativeDomainError("destructive_approval_required",403);
      context.assertCurrent();const result=await this.rpc.request("cron.remove",{id:text(input.jobId,200)},context);
      if(meta.member)this.config.memberAccess?.revoke(meta.member,definition(job));
      return {source:"native_scheduler",state:"provider_acknowledged",jobId:text(input.jobId,200),result};
    }
    const revision=text(input.expectedConfigRevision,128);
    if(job.configRevision!==revision)throw new NativeDomainError("schedule_revision_conflict",409);
    const patch:NativeJson={};
    if(cancel){
      patch.enabled=false;
      if(meta.member)patch.description=String(job.description).split("; member=")[0];
    }
    else {
      if(input.name!==undefined)patch.name=text(input.name,180);
      if(input.message!==undefined){
        patch.payload={kind:"agentTurn",message:text(input.message,20_000)};
        if(scheduleMeta(job.description)?.scope==="household")patch.description="Household task; audience=household; editor="+hash(context.profileId);
      }
      if(input.schedule!==undefined)patch.schedule=normalizeSchedule(input.schedule);
      if(input.enabled!==undefined){
        patch.enabled=this.activation(input.enabled);
        if(patch.enabled===true){
          if(job.sessionTarget!=="isolated"||record(job.payload).kind!=="agentTurn")throw new NativeDomainError("schedule_delivery_namespace_upgrade_required",409);
          patch.sessionKey=scheduleDeliverySessionKey(context.agentId,text(job.declarationKey,200));
        }
      }
      if(input.delivery!==undefined){
        const selected=scheduleMeta(job.description)?.scope;
        if(!selected)throw new NativeDomainError("schedule_audience_metadata_missing",409);
        patch.delivery=this.delivery(input.delivery,context,selected);
      }
      if(patch.enabled===true||job.enabled===true&&patch.enabled!==false&&input.delivery!==undefined){
        this.activation(true);
        const delivery=record(patch.delivery??job.delivery);
        if(!["none","announce"].includes(String(delivery.mode)))throw new NativeDomainError("unsupported_schedule_delivery",409);
        if(delivery.mode==="announce"&&input.delivery!==undefined&&record(input.delivery).destination!=="project"){
          const destinations=[context.deliveryTarget,context.notificationTarget].filter((target):target is NonNullable<NativeDomainContext["deliveryTarget"]>=>Boolean(target));
          if(!destinations.some(target=>target.channel===delivery.channel&&(target.to===delivery.to||target.channel==="discord"&&target.to==="channel:"+delivery.to)&&
            (target.accountId===undefined||target.accountId===delivery.accountId)&&String(target.threadId??"")===String(delivery.threadId??"")))throw new NativeDomainError("schedule_delivery_destination_not_authorized",403);
        }
      }
      if(input.connectionAccess!==undefined || meta.member && (input.message!==undefined || input.name!==undefined || input.delivery!==undefined)){
        const requested=input.connectionAccess??"standard";
        const member=this.memberGrant(requested,{key:String(job.declarationKey),scope:meta.scope,
          message:String(record(patch.payload??job.payload).message),delivery:record(patch.delivery??job.delivery)},String(input.operationId),context,text(patch.name??job.name,180));
        const editor=meta.scope==="household" && (member || input.message!==undefined)?hash(context.profileId):meta.editor;
        patch.description="Household task; audience="+meta.scope+(editor?"; editor="+editor:"")+(member?"; member="+member:"");
      }
      if(!Object.keys(patch).length)throw new NativeDomainError("empty_schedule_update");
    }
    context.assertCurrent();
    try {
      await this.rpc.request("cron.update",{id:text(input.jobId,200),patch,expectedConfigRevision:revision},context);
      const saved=await this.owned(input.jobId,context);
      if(patch.description!==undefined && saved.description!==patch.description)throw new NativeDomainError("schedule_access_readback_mismatch",502,"unknown");
      const savedMember=scheduleMeta(saved.description)?.member;
      if(savedMember && savedMember!==meta.member)this.config.memberAccess?.bindJob(savedMember,String(saved.id));
      if(meta.member && savedMember!==meta.member)this.config.memberAccess?.revoke(meta.member,definition(job));
      if(patch.delivery)assertDelivery(saved,record(patch.delivery));
      return {source:"native_scheduler",state:"committed",untrusted:true,job:project(saved,this.config.memberAccess)};
    }catch{throw new NativeDomainError("schedule_write_outcome_unknown",502,"unknown");}
  }
}
