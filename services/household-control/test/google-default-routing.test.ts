import assert from "node:assert/strict";
import test from "node:test";
import {request as httpRequest} from "node:http";
import {createHash,generateKeyPairSync,sign,randomUUID} from "node:crypto";
import {canonicalDeviceRequest} from "../src/device-auth.ts";
import {ScheduleCapabilities,capabilityPath} from "../src/domains/scheduling/capability.ts";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {HouseholdDatabase} from "../src/database.ts";
import {ArtifactStore} from "../src/platform/artifacts.ts";
import {HouseholdDomainRuntime} from "../src/domain-runtime/runtime.ts";
import {ConnectedGoogleClient} from "../src/domain-runtime/connected-google.ts";
import {NativeDomainAuthorization} from "../src/domain-runtime/native-scope.ts";
import {GoogleDomain} from "../src/domains/google/index.ts";
import {fingerprint} from "../src/domain-runtime/common.ts";
import {createNativeCredentialConsumer,listenNativeCredentialConsumer} from "../src/connections/native-consumer.ts";
import {ConnectionsService} from "../src/connections/service.ts";
import {ConnectionsError,presets} from "../src/connections/contracts.ts";
import {DestinationCatalog} from "../src/connections/destination-catalog.ts";
import {scheduleAnchor,shortHash} from "../src/domains/scheduling/ownership.ts";
import {familyRoute} from "../src/family-routing.ts";

test("HH-SESSION-SCOPE-001 permits a declared family journal run to use its calendar connection and knowledge store",async()=>{
 const f=await fixture(false,"private",false,true,"alex",undefined,true);
 try{
   const base=f.store.get("alex",f.connectionId)!;
   f.store.save({...base,id:"calendar-personal",label:"Personal calendar",preset:"calendar_manage",scopes:["https://www.googleapis.com/auth/calendar.events"]});
   const catalog=new DestinationCatalog(f.sql,f.configuration.google);
   catalog.save("alex",{sourceId:"calendar-personal",target:"fixture@example.invalid",aliases:["fixture-calendar"],purpose:"Test",familyRead:true,familyWrite:false,jointOwners:[]});
   const anchor=scheduleAnchor("alex","household");
   const allowed=["household_calendar_connections","household_calendar_list","household_memory_files_write","household_memory_files_read"];
   const job={id:"journal",agentId:"main",enabled:true,configRevision:"r1",owner:familyRoute(anchor),declarationKey:"household:"+shortHash("alex")+":"+shortHash(anchor)+":"+shortHash("test"),
     description:"Household task; audience=household",delivery:{mode:"none"},payload:{kind:"agentTurn",message:"Check the fixture calendar and journal",toolsAllow:allowed,toolsAllowIsDefault:false}};
   (f.runtime as any).adapter.requestDomainCapability=async()=>({job});
   const key="agent:main:cron:journal:run:fixture";
   await f.runtime.admission.admit({agentId:"main",sessionId:f.native.sessionId,runId:f.native.runId,jobId:job.id,sessionKey:key,inputProvenance:{kind:"internal_system"}});
   const invoke=(name:string,args:unknown)=>f.invoke(name,args,{sessionKey:key});
   const calendars=(await invoke(allowed[0],{}) as any).connections;
   const calendar=calendars.find((c:any)=>c.aliases.includes("fixture-calendar"));assert.ok(calendar);
   await invoke(allowed[1],{connectionId:calendar.connectionId,from:"2026-12-10",to:"2026-12-11"});
   assert.equal(f.providerCalls.at(-1)?.operation,"calendar.list");
   const file={scope:"household",store:"knowledge",path:"journal.md"};
   await invoke(allowed[2],{...file,action:"write",operationId:"journal-write-001",content:"Recorded in the knowledge store."});
   assert.equal((await invoke(allowed[3],{...file,action:"read"}) as any).content,"Recorded in the knowledge store.");
 }finally{await f.close();}
});
import {SqliteHouseholdStore} from "../src/sqlite-household-store.ts";
import {OpenClawAgentAdapter} from "../src/openclaw-adapter.ts";
function fixtureSigner(f:Awaited<ReturnType<typeof fixture>>,proposal:{id:string;commitment:string},owner="alex"){
   const {privateKey,publicKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
   f.sql.prepare("UPDATE devices SET public_key_der_base64=? WHERE id='fixture-device'").run(publicKey.export({type:"spki",format:"der"}).toString("base64"));
   return function decide(action:string,sequence:number,days=7){
     const timestamp=String(Date.now()),nonce=randomUUID(),body=Buffer.from(JSON.stringify({action,sequence,id:proposal!.id,commitment:proposal!.commitment,
       ...(action==="approve"?{expiresAt:Number(timestamp)+days*86400000}:{})}));
     const signature=sign("sha256",Buffer.from(canonicalDeviceRequest({method:"POST",path:capabilityPath,timestamp,nonce,body})),privateKey).toString("base64");
     return new ScheduleCapabilities(f.database).decide(owner,"fixture-device",body,{"x-hardy-signature":signature,"x-hardy-nonce":nonce,"x-hardy-timestamp":timestamp});
   }
}
test("a signed unified account grant binds the selected account and delegates Google operations to Jarvis",async()=>{
 const f=await fixture(false,"private",true,true,"alex",undefined,true);
 try {
   const flow=await f.service.startGoogle("alex",{operationId:"fixture-calendar-flow",label:"Personal",expectedEmail:"calendar-fixture@example.invalid",preset:"calendar_manage"},()=>{});
   const saved=await f.service.completeGoogle("alex",{flowId:flow.flowId,callbackUrl:"http://localhost:8787/oauth2/callback?state="+new URL(flow.authorizationUrl).searchParams.get("state")+"&code=fixture-code"},()=>{});
   const id=saved.connection.id;
   let job:any;f.runtime.configureNativePolicyReader(()=>({session:{scope:"per-sender"}}));
   (f.runtime as any).adapter.requestDomainCapability=async(method:string,params:any)=>{
     if(method==="cron.add")job={...params,id:"calendar-job",configRevision:"r1"};
     return {job};
   };
   const args={operationId:"calendar-request-001",scope:"personal",name:"Read calendar",message:"Read the agenda",
     schedule:{kind:"every",everyMs:60000},delivery:{mode:"none"},connectionAccess:{mode:"capability",connectionId:id,purpose:"Agenda",permissions:["read"]}};
   await f.invoke("household_schedule_create",args);
   const ledger=new ScheduleCapabilities(f.database),[proposal]=ledger.list("alex");
   assert.ok(proposal);
   const signed=fixtureSigner(f,proposal);
   assert.equal(signed("approve",0)?.status,"active");
   const key="agent:main:cron:calendar-job:run:fixture";
   await f.runtime.admission.admit({...f.context,sessionKey:key,jobId:job.id,inputProvenance:{kind:"internal_system"}});
   const list={connectionId:id,from:"2026-12-10",to:"2026-12-11"};
   await f.invoke("household_calendar_list",list,{sessionKey:key});
   await assert.rejects(()=>f.invoke("household_calendar_list",{...list,connectionId:"other"},{sessionKey:key}),/schedule_grant_scope_required/);
   await f.invoke("household_calendar_create",{connectionId:id,summary:"Fixture",start:"2026-12-10T10:00:00Z",end:"2026-12-10T11:00:00Z",timeZone:"UTC",operationId:"provider-edit-001"},{sessionKey:key});
   assert.deepEqual(f.providerCalls.map(call=>call.operation),["calendar.list","calendar.create"]);
   const entry=f.sql.prepare("SELECT signature FROM schedule_capability_decisions WHERE id=?").get(proposal.id)!;
   f.sql.prepare("UPDATE schedule_capability_decisions SET signature='' WHERE id=?").run(proposal.id);
   assert.equal(ledger.view(proposal.id)?.status,"invalid");
   await assert.rejects(()=>f.invoke("household_calendar_list",list,{sessionKey:key}),/schedule_grant_invalid/);
   f.sql.prepare("UPDATE schedule_capability_decisions SET signature=? WHERE id=?").run(entry.signature,proposal.id);
   assert.equal(ledger.view(proposal.id)?.status,"active");
 }finally{await f.close();}
});
for(const filing of [false,true]) for(const scope of ["personal","household"] as const) test("HH-SCHED-AUTH-001 "+(filing?"mail filing":"named capability")+" "+scope+" job retains exact invocation on retry and uses the member's mailbox grant",async()=>{
 const f=await fixture(false,"private",true,true,"alex",undefined,true);
 try{
   let job:any;
   f.runtime.configureNativePolicyReader(()=>({session:{scope:"per-sender"}}));
   (f.runtime as any).adapter.requestDomainCapability=async(method:string,params:any)=>{
     if(method==="cron.add")job={...params,id:"test-job",configRevision:"r1"};
     else if(method==="cron.update"){
       assert.equal(params.expectedConfigRevision,job.configRevision);
       job={...job,...params.patch,payload:{...job.payload,...params.patch.payload},configRevision:"r2"};
     }else assert.equal(method,"cron.get");
     return {job};
   };
   // Household chat also has signed-speaker Gmail access, even without a shared Gmail domain.
   f.grant.sharedDomains=f.grant.sharedDomains.filter(d=>d!=="email");
   const access={mode:"capability",connectionId:f.connectionId,permissions:["file","read"],purpose:"File mail"};
   const connectionAccess=filing?{mode:"mail_filing",connectionId:f.connectionId}:access;
   const created:any=await f.invoke("household_schedule_create",{operationId:"fixture-schedule-001",scope,name:"File mail",
     message:"File the fixture message",schedule:{kind:"every",everyMs:60000},delivery:{mode:"none"},connectionAccess});
   const returned=created.job??created.result.job;
   assert.deepEqual(returned.connectionAccess,{...access,service:"gmail"});
   assert.equal(returned.memberGrant.active,false);
   const ledger=new ScheduleCapabilities(f.database);
   const [proposal]=ledger.list("alex");assert.equal(proposal?.status,"pending");
   assert.equal(ledger.list("natasha").length,0);
   const decide=fixtureSigner(f,proposal!);
   const genuineMessage=job.payload.message;
   job.payload.message="Different batch";
   const forged={...f.context,sessionKey:"agent:main:cron:test-job:run:forged",jobId:job.id,inputProvenance:{kind:"internal_system"}};
   await assert.rejects(()=>f.runtime.admission.admit(forged),/schedule_grant_revoked/);
   job.payload.message=genuineMessage;
   const key="agent:main:cron:test-job:run:fixture", context={...f.context,sessionKey:key};
   const observed={...context,jobId:job.id,inputProvenance:{kind:"internal_system"}};
   await f.runtime.admission.admit(observed);
   await f.runtime.nativeEnd({success:true},context);
   await f.runtime.admission.admit(observed);
   const invoke=async(name:string,args:any)=>{
     const bound={...context,toolCallId:"native-"+Math.random()}, binding=await f.runtime.getTaskContext(bound);
     await f.runtime.bindNativeInvocation(binding,{toolName:name,params:args,runId:bound.runId,toolCallId:bound.toolCallId},bound);
     return f.runtime.executeNativeInvocation(name,args,bound);
   };
   await assert.rejects(()=>invoke("household_email_search",{connectionId:f.connectionId,query:"pending"}),/schedule_grant_pending/);
   assert.equal(f.providerCalls.length,0);
   assert.equal(decide("approve",0)?.status,"active");
   assert.throws(()=>decide("approve",0),/schedule_grant_changed/);
   const clock=Date.now;
   try{
     Date.now=()=>clock()+8*86400000;
     assert.equal(ledger.view(proposal!.id)?.status,"expired");
     await assert.rejects(()=>invoke("household_email_search",{connectionId:f.connectionId,query:"expired"}),/schedule_grant_expired/);
     assert.equal(f.providerCalls.length,0);
   }finally{Date.now=clock;}
   assert.equal(decide("approve",1,30)?.sequence,2);
   await invoke("household_email_search",{connectionId:f.connectionId,query:"is:unread"});
   await invoke("household_email_modify",{connectionId:f.connectionId,messageIds:["fixture-message"],removeLabelIds:["INBOX"],operationId:"fixture-file-001"});
   assert.deepEqual(f.providerCalls.map(row=>row.operation),["gmail.search","gmail.modify"]);
   if(filing){
     await assert.rejects(()=>invoke("household_email_modify",{connectionId:f.connectionId,messageIds:["fixture-message"],addLabelIds:["TRASH"],operationId:"no-trash-label"}),/scheduled_filing_label_not_allowed/);
     await assert.rejects(()=>invoke("household_email_trash",{connectionId:f.connectionId,resourceId:"fixture-message",operationId:"no-trash-tool"}),/scheduled_tool_not_authorized|schedule_grant_scope_required/);
   }
   await assert.rejects(()=>invoke("household_email_search",{connectionId:"another-members-mailbox",query:"is:unread"}),/connection_destination_not_allowed|schedule_grant_scope_required/);
   await assert.rejects(()=>invoke("household_schedule_update",{jobId:job.id,expectedConfigRevision:"r1",operationId:"self-grant-001",connectionAccess:{...access,mode:"approve"}}),/domain_tool_arguments_invalid/);
   if (filing) {
     assert.equal(decide("revoke",2)?.status,"revoked");
   } else {
     const old=f.store.get("alex",f.connectionId)!;
     f.store.save({...old,status:"needs_reauthorization"});
     assert.equal(ledger.view(proposal!.id)?.status,"revoked");
   }
   await assert.rejects(()=>invoke("household_email_modify",{connectionId:f.connectionId,messageIds:["other-message"],removeLabelIds:["INBOX"],operationId:"fixture-file-002"}));
   const receipt={jobId:"other",action:"finished",status:"ok",sessionId:f.native.sessionId,sessionKey:key,ts:Date.now()};
   const transport={connected:async()=>{},client:{request:async(method:string)=>{assert.equal(method,"cron.runs");return {entries:[receipt]};}}};
   const adapter={...((f.runtime as any).adapter),onEvent:()=>()=>{},getRunState:async()=>({status:"running",runId:f.native.runId,updatedAt:null}),
     getContext:async()=>{throw new Error("native_session_not_found");},
     getScheduledRunState:OpenClawAgentAdapter.prototype.getScheduledRunState.bind(transport as any)};
   const store=()=>new SqliteHouseholdStore(f.database,adapter as any,{dispatcherEnabled:true});
   await store().reconcileRuns(); // An unrelated final receipt cannot end this occurrence.
   assert.equal(f.database.submissions.listForConversation(f.database.findConversationBySessionKey(key)!.id).length,1);
   await f.invoke("household_schedule_update",{jobId:job.id,expectedConfigRevision:"r1",operationId:"revoke-job-grant-001",connectionAccess:"standard"});
   await assert.rejects(()=>invoke("household_email_search",{connectionId:f.connectionId,query:"is:unread"}));
   assert.equal(f.providerCalls.length,2);
   receipt.jobId=job.id;
   await store().reconcileRuns(); // A restarted control service sees the persistent final receipt.
   assert.equal(f.database.submissions.listForConversation(f.database.findConversationBySessionKey(key)!.id).length,0);
   await assert.rejects(()=>f.runtime.admission.admit(observed),/native_schedule_source_conflict/);
   f.native.runId="standard-run"; f.native.sessionId="standard-session";
   const next={...context,runId:f.native.runId,sessionId:f.native.sessionId,sessionKey:"agent:main:cron:test-job:run:standard-session"};
   await f.runtime.admission.admit({...next,jobId:job.id,inputProvenance:{kind:"internal_system"}});
   await assert.rejects(()=>f.runtime.execute("household_email_search",{connectionId:f.connectionId,query:"is:unread"},next),
     /scheduled_mail_connection_access_required|scheduled_tool_not_authorized|domain_private_conversation_required/);
   await assert.rejects(()=>f.runtime.execute("household_email_connections",{},next),/scheduled_mail_connection_access_required|scheduled_tool_not_authorized/);
   const request=await f.runtime.execute("household_schedule_update",{jobId:job.id,expectedConfigRevision:"r2",operationId:"propose-from-job-001",connectionAccess:access},next) as any;
   assert.equal((request.job??request.result.job).memberGrant.capability.status,"pending");
   assert.equal(f.providerCalls.length,2);
 }finally{await f.close();}
});
import {PlaidStore} from "../src/connections/plaid-store.ts";
import {ConnectionRepository} from "../src/connections/repository.ts";
import type {ConnectionVault,GoogleProvider} from "../src/connections/contracts.ts";

test("HH-CONV-DOMAIN-001 private adult scheduling uses her own signed mailbox approval and limits scheduled discovery",async()=>{
 const f=await fixture(false,"private",true,true,"natasha",undefined,true);
 try{
   Object.assign(f.grant,{domains:["memory","documents","calendar","schedule"],sharedDomains:["memory","documents","calendar"]});
   const id="connection-natasha-mail";
   const original=f.store.get("alex",f.connectionId)!;
   const account="member@example.invalid",accountId="member-subject",secretId="member-fixture-secret";
   f.store.save({...original,id,ownerProfileId:"natasha",account,accountId,secretId});
   f.values.set(secretId,JSON.stringify({...JSON.parse(f.values.get(original.secretId)!),email:account,accountId}));
   let job:any;
   f.runtime.configureNativePolicyReader(()=>({session:{scope:"per-sender"}}));
   (f.runtime as any).adapter.requestDomainCapability=async(method:string,params:any)=>{
     if(method==="cron.list")return {jobs:[],hasMore:false};
     if(method==="cron.add")job={...params,id:"member-job",configRevision:"r1"};
     else assert.equal(method,"cron.get");
     return {job};
   };
   await f.invoke("household_schedule_list",{});
   await f.invoke("household_schedule_create",{operationId:"member-schedule-001",scope:"personal",name:"Review mail",
     message:"Review the fixture",schedule:{kind:"every",everyMs:60000},delivery:{mode:"none"},
     connectionAccess:{mode:"capability",connectionId:id,permissions:["read"],purpose:"Review mail"}});
   const ledger=new ScheduleCapabilities(f.database),[proposal]=ledger.list("natasha");
   assert.equal(proposal?.status,"pending");
   assert.equal(ledger.list("alex").length,0);
   assert.equal(f.providerCalls.length,0);
   assert.equal(fixtureSigner(f,proposal!,"natasha")("approve",0)?.status,"active");
   const sessionKey="agent:main:cron:member-job:run:fixture";
   await f.runtime.admission.admit({...f.context,sessionKey,jobId:job.id,inputProvenance:{kind:"internal_system"}});
   const result=await f.invoke("household_email_connections",{},{sessionKey}) as any;
   assert.deepEqual(result.connections.map((row:any)=>row.connectionId),[id]);
   await f.invoke("household_email_search",{connectionId:id,query:"fixture"},{sessionKey});
   assert.equal(f.providerCalls.length,1);
 }finally{await f.close();}
});
test("HH-FITBIT-002 selects two linked trackers in one signed turn with separate write receipts",async()=>{
 const f=await fixture(false,"private",false,true,"alex");
 const original=globalThis.fetch,current=()=>{},writes:string[]=[];
 try{
   f.provider.exchange=async input=>({email:input.expectedEmail,accountId:"google-"+input.expectedEmail,
     accessToken:"fixture-access-secret:"+input.expectedEmail,refreshToken:"fixture-refresh-secret:"+input.expectedEmail,scopes:[]});
   globalThis.fetch=async(url,options)=>{
     const token=new Headers(options?.headers).get("authorization");
     const member=/^Bearer fixture-access-secret:(theo|belle)@example[.]invalid$/.exec(token??"")?.[1];
     assert.ok(member);
     const target=String(url);
     if(target.endsWith("/identity"))return Response.json({healthUserId:"fixture-id-"+member});
     if(target.endsWith("pairedDevices"))return Response.json({pairedDevices:[{deviceVersion:member+" tracker"}]});
     assert.ok(target.includes("/exercise/dataPoints"));
     writes.push(member);
     return Response.json({done:true,response:{name:"users/123/dataTypes/exercise/dataPoints/session-"+member}});
   };
   for(const owner of ["theo","belle"]){
     const flow=await f.service.startGoogle(owner,{label:"Tracker",expectedEmail:owner+"@example.invalid",operationId:"fitbit-"+randomUUID(),permissions:{gmail:"off",calendar:"off",health:"read"}},current) as any;
     await f.service.completeGoogle(owner,{flowId:flow.flowId,callbackUrl:"http://localhost:8787/oauth2/callback?state="+new URL(flow.authorizationUrl).searchParams.get("state")+"&code=fixture"},current);
   }
   for(const memberId of ["theo","belle","theo"]){
     const devices=await f.invoke("household_fitbit_stats",{memberId,metric:"devices"}) as any;
     assert.equal(devices.devices[0].model,memberId+" tracker");
     await f.invoke("household_fitbit_sync",{memberId,action:"create",metric:"exercise",exerciseType:"WALKING",startTime:"2026-12-23T09:00:00-05:00",endTime:"2026-12-23T09:10:00-05:00"});
   }
   assert.deepEqual(writes,["theo","belle"]);
   assert.equal(f.sql.prepare("SELECT count(*) AS n FROM domain_effects WHERE profile_id='alex' AND state='committed'").get()?.n,2);
 }finally{globalThis.fetch=original;await f.close();}
});

for(const [actor,owner] of [["theo","theo"],["belle","belle"],["alex","theo"],["natasha","belle"]])for(const audience of ["private","household"] as const)
test((actor===owner?"HH-FITBIT-001 signed Health":"HH-FITBIT-002 selected Health")+" discovery and broker "+actor+" for "+owner+" "+audience,async()=>{
 const f=await fixture(false,audience,false,true,actor);
 const selection=actor===owner?{}:{memberId:owner};
 const original=globalThis.fetch,current=()=>{};
 const peer=owner==="theo"?"belle":"theo";
 let identity="fixture-health-"+owner,reads=0,deny=false;
 const manual:string[]=[];
 try{
   f.provider.exchange=async input=>({email:input.expectedEmail,accountId:"google-"+owner,accessToken:"oauth-fixture",
     refreshToken:"fixture-refresh-secret:"+input.expectedEmail,scopes:[]});
   globalThis.fetch=async(url,options)=>{
     const target=String(url);
     assert.ok(target.startsWith("https://health.googleapis.com/v4/users/me/"));
     if(target.endsWith("/identity"))return Response.json({healthUserId:identity});
     reads++;
     if(target.endsWith("pairedDevices"))return Response.json({pairedDevices:[{deviceVersion:"Charge 6",lastSyncTime:"2026-12-01T13:30:00Z",secret:"ignored"}]});
     if(deny)return new Response("protected provider body",{status:403});
     if(target.includes("/sleep/dataPoints:reconcile?")){
       assert.equal(new URL(target).searchParams.get("filter"),'sleep.interval.civil_end_time >= "2026-12-22" AND sleep.interval.civil_end_time < "2026-12-25"');
       return Response.json({dataPoints:[{dataPointName:"users/123/dataTypes/sleep/dataPoints/night-1",sleep:{isMainSleep:true}}]});
     }
     if(target.includes("/exercise/dataPoints")){
       const data=JSON.parse(String(options?.body));
       manual.push(String(options?.method));
       if(target.endsWith(":batchDelete"))assert.deepEqual(data.names,["users/me/dataTypes/exercise/dataPoints/entry-1"]);
       else {
         assert.equal(data.dataSource.recordingMethod,"MANUAL");
         assert.equal(data.exercise.interval.startUtcOffset,"-18000s");
         assert.equal(data.exercise.metricsSummary.distanceMillimeters,1000000);
       }
       return Response.json({done:true,response:{name:"users/123/dataTypes/exercise/dataPoints/entry-1"}});
     }
     const request=JSON.parse(String(options?.body));
     assert.equal(request.dataSourceFamily,"users/me/dataSourceFamilies/google-wearables");
     return Response.json({rollupDataPoints:[{civilStartTime:request.range.start,steps:{countSum:"0"}}]});
   };
   const link=async(owner:string,permissions:object,email=owner+"@example.invalid")=>{
     const flow=await f.service.startGoogle(owner,{label:"Tracker",expectedEmail:email,operationId:"fitbit-"+randomUUID(),permissions},current) as any;
     return f.service.completeGoogle(owner,{flowId:flow.flowId,callbackUrl:"http://localhost:8787/oauth2/callback?state="+new URL(flow.authorizationUrl).searchParams.get("state")+"&code=fixture"},current);
   };
   const permissions={gmail:"off",calendar:"off",health:"read"};
   await assert.rejects(link(owner,{...permissions,health:"admin"}),/invalid_google_permissions/);
   await link(owner,permissions);
   const id=f.store.healthLink(owner)!.id;
   const device=await f.invoke("household_fitbit_status",selection) as any;
   assert.equal(device.wiring.profileId,owner);
   assert.equal(device.fitbit.dataConnection,"connected");
   assert.equal(device.fitbit.issue,"fitbit_not_bound");
   assert.match(device.wiring.checklist,/CLOUD-SETUP-CHECKLIST/);
   const snapshot=await f.service.snapshot(owner);
   assert.equal((snapshot.connections[0] as any).permissions.health,"read");
   assert.ok(!JSON.stringify(snapshot).includes(identity));
   const catalog=new DestinationCatalog(f.sql,f.configuration.google);
   assert.equal(catalog.list(owner,"gmail").length,0);
   await assert.rejects(f.service.fitbitStats(peer,{},current),/fitbit_cloud_not_configured/);
   await assert.rejects(link(peer,permissions),/fitbit_binding_conflict/);
   assert.equal(f.store.list(peer).length,0);
   await assert.rejects(link(owner,permissions,"second@example.invalid"),/fitbit_account_already_linked/);
   const invoke=(args:object)=>f.invoke("household_fitbit_stats",{...selection,...args}) as Promise<any>;
   if(actor!==owner){
     const self=await f.invoke("household_fitbit_stats",{}) as any;
     assert.equal(self.wiring.profileId,actor);
     assert.equal(self.error,"fitbit_cloud_not_configured");
   }
   const missing=await invoke({memberId:"missing-member"});
   assert.equal(missing.wiring.profileId,"missing-member");
   assert.equal(missing.error,"fitbit_cloud_not_configured");
   await assert.rejects(invoke({memberId:""}));
   await assert.rejects(f.service.fitbitStats(actor,{memberId:owner},current));
   const sleep=await invoke({metric:"sleep",days:3,endDate:"2026-12-24"});
   if(actor!==owner)assert.equal(sleep.memberId,owner);
   assert.equal(sleep.points[0].pointId,"night-1");
   assert.equal(sleep.points[0].sleep.isMainSleep,true);
   const entry={metric:"exercise",action:"create",startTime:"2026-12-23T09:00:00-05:00",endTime:"2026-12-23T09:10:00-05:00",exerciseType:"WALKING",distanceMeters:1000};
   const log=(args:object)=>f.invoke("household_fitbit_sync",{...selection,...args}) as Promise<any>;
   const created=await log(entry);
   if(actor!==owner)assert.equal(created.result.memberId,owner);
   assert.equal(f.sql.prepare("SELECT profile_id FROM domain_effects WHERE operation_id=?").get(created.operation.operationId)?.profile_id,actor);
   assert.equal(created.result.pointId,"entry-1");
   await log(entry); // durable operation receipt prevents duplicate writes
   await log({...entry,action:"update",pointId:"entry-1"});
   const remove={metric:"exercise",action:"delete",pointId:"entry-1"};
   await log(remove);
   assert.deepEqual(manual,["POST","PATCH","POST"]);
   await assert.rejects(invoke(remove));
   await assert.rejects(f.service.fitbitStats(owner,remove,current));
   await assert.rejects(log({...remove,pointId:"../entry-1"}));
   const steps=await invoke({metric:"steps",days:7});
   assert.equal(steps.countSum,0);assert.equal(steps.days.length,1);
   const devices=await invoke({metric:"devices"});
   assert.deepEqual(devices.devices,[{model:"Charge 6",lastSyncTime:"2026-12-01T13:30:00Z"}]);
   await assert.rejects(f.service.fitbitStats(owner,{profileId:peer},current));
   await assert.rejects(f.service.fitbitStats(owner,{days:31},current));
   assert.doesNotMatch(JSON.stringify([steps,devices]),/secret|token|fixture-health/);
   await link(owner,{...permissions,gmail:"read",health:"off"});
   assert.equal(f.store.healthLink(owner)?.id,id);
   assert.equal(catalog.list(owner,"gmail").length,1);
   deny=true;
   await assert.rejects(invoke({metric:"steps"}),/fitbit_cloud_read_denied/);
   assert.equal((await invoke({metric:"devices"})).devices.length,1);
   assert.equal(f.store.get(owner,id)?.status,"connected");
   identity="different-account";
   const before=reads;
   await assert.rejects(invoke({metric:"devices"}),/fitbit_identity_mismatch/);
   await assert.rejects(log({...entry,distanceMeters:2000}),/fitbit_identity_mismatch/);
   assert.equal(reads,before);
   await f.service.disconnect(owner,id,{operationId:"disconnect-health-fixture"},current);
   assert.equal(f.store.healthLink(owner),undefined);
   const absent=await invoke({metric:"devices"});
   assert.equal(absent.ok,false);
   assert.equal(absent.error,"fitbit_cloud_not_configured");
   assert.equal(absent.wiring.profileId,owner);
   assert.match(absent.wiring.guidance.join(" "),/Connections/);
   assert.match(absent.wiring.checklist,/CLOUD-SETUP-CHECKLIST/);
 }finally{globalThis.fetch=original;await f.close();}
});

async function fixture(goal=false,audience:"private"|"household"="private",write=false,family=false,speaker="alex",listWorkspace?:string,scheduled=false){
 const root=await mkdtemp(path.join(tmpdir(),"hardy-native-credential-snapshot-")),workspace=path.join(root,"workspace"),skills=path.join(root,"skills");
 await mkdir(workspace);await mkdir(skills);await writeFile(path.join(skills,"household-domains.json"),JSON.stringify({schemaVersion:1,domains:{}}));
 const database=new HouseholdDatabase(":memory:"),sql=database.domainConnection();database.setProfileStatus(speaker,"available","Fixture");
 sql.prepare("INSERT INTO devices(id,profile_id,display_name,public_key_der_base64,status,enrolled_at) VALUES ('fixture-device',?,'Fixture','unused','active',?)").run(speaker,new Date().toISOString());
 const text="Fixture selected Gmail read",conversation={id:"fixture-conversation",ownerProfileId:audience==="household"?"alex":speaker,agentId:"main",sessionKey:family?"hardy-home:family:fixture-conversation":"hardy-home:fixture",title:"Fixture",presetId:null,audience,updatedAt:new Date().toISOString()};
 database.insertConversation(conversation);database.submissions.enqueue({submissionId:"fixture-source",conversationId:conversation.id,profileId:speaker,agentId:"main",
  textHash:createHash("sha256").update(text).digest("hex"),requestHash:"fixture-request",payload:{kind:"message",text},originDeviceId:"fixture-device"});
 const claim=database.submissions.claimNext(2,120000)!;database.submissions.accepted(claim.receipt.submissionId,claim.leaseToken!,{...claim.receipt,status:"running",runId:"fixture-run"});
 const native={sessionId:"fixture-session",runId:"fixture-run",goal:goal?{id:"fixture-goal",status:"active",objective:"Fixture"}:null};
 if(goal)sql.prepare("UPDATE submissions SET goal_id='fixture-goal',domain_goal_bound=1 WHERE id='fixture-source'").run();
 const grant={enabled:true,domains:["email","calendar"],scopes:["personal","household"],contactEditing:false,projectCodes:[],canManageProjects:false,canReviewReceipts:false,allowedAttendees:[],sharedDomains:["email","calendar"]};
 if(scheduled){grant.domains.push("schedule","memory");grant.sharedDomains.push("schedule","memory");}
 const configuration={version:1,requesterStorePolicy:family,profiles:{alex:grant,natasha:grant},capture:{python:"/usr/bin/python3",script:listWorkspace?path.resolve(import.meta.dirname,"../../../skills/household-capture/scripts/capture.py"):"/fixture/capture.py",workspaces:{main:listWorkspace??workspace}},
  google:{gogBinary:"/fixture/gog",account:"fixture@example.invalid",client:"fixture",calendarId:"fixture",timezone:"America/New_York"},
  memory:{workspaces:{main:workspace},sharedAgentId:"household-knowledge",wikiVaults:{main:path.join(root,"wiki")}},
  execution:{skillsRoot:skills,nativeConfigPath:"/fixture/openclaw.json",openclawBinary:"/fixture/openclaw",sandboxImage:"fixture",sandboxRoots:[root],nativeEntries:[],schedulingEnabled:scheduled},
  documents:{python:"/usr/bin/python3",script:"/fixture/documents.py",cacheRoot:path.join(root,"documents")},
  uplift:{python:"/usr/bin/python3",moduleRoot:"/fixture/uplift",database:path.join(root,"uplift.sqlite"),vaultRoot:path.join(root,"uplift")}} as any;
 if(scheduled){configuration.memory.wikiVaults["household-knowledge"]=path.join(root,"family-wiki");await mkdir(configuration.memory.wikiVaults["household-knowledge"]);}
 const values=new Map<string,string>();let vaultReads=0,refreshes=0,providerReads=0,legacyCalls=0,writes=0,writeUnknown=false;const providerCalls:Array<{operation:string;input:unknown}>=[];
 const vault:ConnectionVault={configured:async()=>true,bootstrap:async()=>{},put:async(key,value)=>{values.set(key,value);return{secretId:key,revision:"fixture"};},
  read:async key=>{vaultReads++;return values.get(key)!;},replace:async(key,previous,value)=>{assert.equal(values.get(key),previous);values.set(key,value);return{secretId:key,revision:"fixture"};}};
 const provider:GoogleProvider={authorizationUrl:async input=>"https://accounts.google.com/?state="+input.state,
  exchange:async input=>({refreshToken:"fixture-refresh-secret:"+input.expectedEmail,email:input.expectedEmail,accountId:"fixture-subject:"+input.expectedEmail,scopes:input.scopes}),revoke:async()=>{},
  refresh:async(_client,token)=>{refreshes++;const account=token.split(":").at(-1);return{accessToken:"fixture-access-secret:"+account,refreshToken:"fixture-rotated-secret:"+account};},
  write:async(access,operation,input,context)=>{writes++;assert.equal(access,"fixture-access-secret:"+context.from);if(writeUnknown)throw new ConnectionsError("google_write_outcome_unknown",503,"unknown");providerCalls.push({operation,input});return {state:"committed",operationId:(input as any).operationId,result:{id:"fixture-sent"}};},
  read:async(access,operation,input)=>{providerReads++;assert.match(access,/^fixture-access-secret:/);providerCalls.push({operation,input});return operation==="gmail.search"?{messages:[{id:"fixture-message"}]}:{id:"fixture-message",payload:{headers:[]}};}};
 const store=new ConnectionRepository(sql);const service=new ConnectionsService({store,vault,google:provider,providerOwner:"alex",securityReady:()=>true}),current=()=>{};
 await service.configureGoogle("alex",{operationId:"fixture-config-0001",clientId:"fixture.apps.googleusercontent.com",clientSecret:"fixture-client-secret",redirectUri:"http://localhost:8787/oauth2/callback"},current);
 const flow=await service.startGoogle("alex",{operationId:"fixture-google-0001",label:"Fixture",expectedEmail:"fixture@example.invalid",preset:"gmail_read"},current);
 await service.completeGoogle("alex",{flowId:flow.flowId,callbackUrl:"http://localhost:8787/oauth2/callback?state="+new URL(flow.authorizationUrl).searchParams.get("state")+"&code=fixture-code"},current);
 const connectionId=(await service.snapshot("alex")).connections.find(row=>row.kind==="google")!.id;vaultReads=0;
 if(write)store.save({...store.get("alex",connectionId)!,preset:"gmail_organize",scopes:presets.gmail_organize});
 const plaidCalls:Array<{owner:string;args:any}>=[];
 const plaid={async invoke(owner:string,args:any,current:()=>void){current();plaidCalls.push({owner,args});return {accountId:args.accountId};}};
 const server=createNativeCredentialConsumer({database,service,configuration,plaid:plaid as any}),socket=path.join(root,"consumer.sock");await listenNativeCredentialConsumer(server,socket);
 const client=new ConnectedGoogleClient(socket);let observed:any;
 const connected={fitbitEntry:client.fitbitEntry.bind(client),fitbitStats:client.fitbitStats.bind(client),bank:(args:any,context:any)=>client.bank(args,context),writeDefaultEmail(tool:string,args:unknown,context:any){observed=context;return client.writeDefaultEmail(tool,args,context);},write(id:string,tool:string,args:unknown,context:any){observed=context;return client.write(id,tool,args,context);},readDefaultEmail(tool:string,args:unknown,context:any){observed=context;return client.readDefaultEmail(tool,args,context);},list(context:any,service?:"gmail"|"calendar",view?:boolean){observed=context;return client.list(context,service,view);},read(id:string,tool:string,args:unknown,context:any){observed=context;return client.read(id,tool,args,context);}};
 const artifacts=new ArtifactStore({root:path.join(root,"artifacts")});await artifacts.initialize();
 const runtime=new HouseholdDomainRuntime({database,artifacts,configuration,connectedGoogle:connected,adapter:{getContext:async()=>({...native}),listMessages:async()=>[{id:"fixture-user",role:"user",text}]} as any});
 if(!listWorkspace)(runtime as any).runner.runJson=async()=>{legacyCalls++;throw Error("legacy_must_not_run");};
 runtime.admission.authority.bind({sessionKey:conversation.sessionKey,rootSessionKey:conversation.sessionKey,sourceId:"fixture-source",parentSessionKey:null,agentId:"main",sessionId:"fixture-session",goalId:native.goal?.id??null,runId:"fixture-run",mode:"normal"});
 const context={agentId:"main",sessionKey:conversation.sessionKey,sessionId:"fixture-session",runId:"fixture-run",
  nativeSessionId:"old-discovery-session",nativeRunId:"old-discovery-run",nativeGoalId:"old-discovery-goal",nativeGoalStatus:"complete",assertInvocationCurrent(){}};
 const authorization=new NativeDomainAuthorization(database,configuration.profiles);
 async function invoke(name:string,args:unknown,patch:Record<string,unknown>={}){
  const bound={...context,...patch,toolCallId:"fixture-call-"+Math.random()};
  const identity={agentId:bound.agentId,sessionKey:bound.sessionKey,sessionId:bound.sessionId,toolCallId:bound.toolCallId,toolName:name,argumentHash:fingerprint(args)};
  runtime.admission.authority.invocations.bind(identity,"fixture-run",()=>{});
  return runtime.executeNativeInvocation(name,args,bound);
 }
 async function load(){await runtime.execute("household_task_select_domains",{domains:["email"]},context);}
 return{provider,artifacts,plaidCalls,writes:()=>writes,unknown(){writeUnknown=true;},root,database,sql,runtime,context,native,grant,client,connectionId,authorization,invoke,load,store,service,configuration,values,providerCalls,legacyCalls:()=>legacyCalls,observed:()=>observed,
  counts:()=>({vaultReads,refreshes,providerReads}),
  async close(){await runtime.close();service.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));database.close();await rm(root,{recursive:true,force:true});}};
}

const search={query:"AYSO newer_than:7d",limit:50};
const unchangedCounts={vaultReads:0,refreshes:0,providerReads:0};
test("ordinary Gmail search and read omit IDs and use the protected configured mailbox through real IPC",async()=>{
 const f=await fixture();try{
  f.configuration.google.account="  FIXTURE@EXAMPLE.INVALID  ";
  await f.load();
  const found=await f.invoke("household_email_search",search) as any;
  assert.equal(found.source,"connected_google");assert.equal(found.result.connectionId,f.connectionId);
  assert.equal(found.result.account,"fixture@example.invalid");
  const read=await f.invoke("household_email_read",{messageId:"fixture-message",format:"metadata"}) as any;
  assert.equal(read.result.connectionId,f.connectionId);
  assert.deepEqual(f.providerCalls,[{operation:"gmail.search",input:search},{operation:"gmail.get",input:{messageId:"fixture-message",format:"metadata"}}]);
  assert.equal(f.legacyCalls(),0);
  assert.doesNotMatch(JSON.stringify([found,read]),/fixture-access-secret|fixture-refresh-secret|fixture-rotated-secret|fixture-client-secret/);
  const discovery=await f.invoke("household_email_connections",{}) as any;
  assert.equal(discovery.connections[0].connectionId,discovery.connections[0].id);
 }finally{await f.close();}
});
test("another connected personal account does not replace the configured default and explicit selection remains available",async()=>{
 const f=await fixture();try{
  await f.load();const original=f.store.get("alex",f.connectionId)!;
  f.store.save({...original,id:"connection-other-personal",account:"personal@example.invalid",accountId:"personal-subject",secretId:"other-fixture-secret"});
  const grant=JSON.parse(f.values.get(original.secretId)!);
  f.values.set("other-fixture-secret",JSON.stringify({...grant,email:"personal@example.invalid",accountId:"personal-subject"}));
  const ordinary=await f.invoke("household_email_search",search) as any;
  assert.equal(ordinary.result.connectionId,f.connectionId);
  const explicit=await f.invoke("household_email_search",{...search,connectionId:"connection-other-personal"}) as any;
  assert.equal(explicit.result.connectionId,"connection-other-personal");assert.equal(explicit.result.account,"personal@example.invalid");assert.equal(f.legacyCalls(),0);
 }finally{await f.close();}
});
test("reconnection retains disconnected history without making a unique current default ambiguous",async()=>{
 const f=await fixture();try{
  await f.load();f.store.save({...f.store.get("alex",f.connectionId)!,id:"connection-retained-history",status:"disconnected"});
  const result=await f.invoke("household_email_search",search) as any;
  assert.equal(result.result.connectionId,f.connectionId);assert.equal(f.legacyCalls(),0);
 }finally{await f.close();}
});
test("multiple current binding IDs stay ambiguous while a refresh is unknown instead of switching defaults",async()=>{
 for(const status of ["connected","unknown","needs_reauthorization"] as const){
  const f=await fixture();try{
   await f.load();f.store.save({...f.store.get("alex",f.connectionId)!,id:"connection-duplicate-current",status});
   await assert.rejects(f.invoke("household_email_search",search),/google_default_mailbox_ambiguous/);
   assert.deepEqual(f.counts(),unchangedCounts);assert.equal(f.legacyCalls(),0);
  }finally{await f.close();}
 }
});
test("missing wrong-owner wrong-account wrong-preset and alias guesses never select another personal mailbox",async()=>{
 for(const patch of [
  {ownerProfileId:"natasha"},{account:"another@example.invalid"},{preset:"calendar_read"},
  {account:"fix.ture@example.invalid"},{account:"fixture+alias@example.invalid"},
 ]){
  const f=await fixture();try{
   await f.load();const original=f.store.get("alex",f.connectionId)!;
   f.sql.prepare("DELETE FROM credential_connections WHERE id=?").run(f.connectionId);
   f.store.save({...original,...patch,id:"connection-nonmatching"} as any);
   await assert.rejects(f.invoke("household_email_search",search),/google_default_mailbox_not_connected/);
   assert.deepEqual(f.counts(),unchangedCounts);assert.equal(f.legacyCalls(),0);
  }finally{await f.close();}
 }
 const f=await fixture();try{await f.load();f.sql.prepare("DELETE FROM credential_connections WHERE id=?").run(f.connectionId);
  await assert.rejects(f.invoke("household_email_search",search),/google_default_mailbox_not_connected/);assert.deepEqual(f.counts(),unchangedCounts);
 }finally{await f.close();}
});
test("disconnected reauthorization and missing-scope defaults stop before vault or providers",async()=>{
 for(const [patch,code]of [
  [{status:"disconnected"},"google_default_mailbox_unavailable"],

  [{status:"needs_reauthorization"},"google_default_mailbox_needs_reauthorization"],

 ] as Array<[Record<string,unknown>,string]>){
  const f=await fixture();try{
   await f.load();f.store.save({...f.store.get("alex",f.connectionId)!,...patch} as any);
   await assert.rejects(f.invoke("household_email_search",search),new RegExp(code));assert.deepEqual(f.counts(),unchangedCounts);assert.equal(f.legacyCalls(),0);
  }finally{await f.close();}
 }
});
test("a provider denial leaves the unified account and signed Jarvis turn usable",async()=>{
 const f=await fixture(false,"private",false,true);
 try {
   await f.load();
   const account=f.store.get("alex",f.connectionId)!;
   f.store.save({...account,scopes:[]});
   const read=f.provider.read.bind(f.provider);
   f.provider.read=async(token,operation,input,context)=>{
     if (operation==="gmail.search") throw new ConnectionsError("google_read_not_authorized",403);
     return read(token,operation,input,context);
   };
   await assert.rejects(f.invoke("household_email_search",{connectionId:account.id,query:"fixture"}),/google_read_not_authorized/);
   await f.invoke("household_calendar_list",{connectionId:account.id,from:"2026-12-10",to:"2026-12-11"});
   assert.equal(f.store.get("alex",account.id)?.status,"connected");
   assert.equal(f.providerCalls.at(-1)?.operation,"calendar.list");
 } finally {await f.close();}
});

test("a default Gmail read recovers an uncertain saved grant without selecting another mailbox",async()=>{
 const f=await fixture();try{
  const row=f.store.get("alex",f.connectionId)!;
  f.store.save({...row,status:"unknown"});
  await f.load();await f.invoke("household_email_search",search);
  assert.equal(f.store.get("alex",f.connectionId)?.status,"connected");
  assert.equal(f.counts().refreshes,1);
 }finally{await f.close();}
});
test("default IPC accepts only email operations and derives its account from protected configuration",async()=>{
 const f=await fixture();try{
  await f.load();await f.invoke("household_email_connections",{});const context=f.observed();
  await assert.rejects(f.client.readDefaultEmail("household_calendar_list",{from:"2026-11-25",to:"2026-11-26"},context),/connection_operation_not_allowed/);
  f.configuration.google.account="";await assert.rejects(f.client.readDefaultEmail("household_email_search",search,context),/google_default_mailbox_not_configured/);
  assert.deepEqual(f.counts(),unchangedCounts);assert.equal(f.legacyCalls(),0);
 }finally{await f.close();}
});
test("ordinary default requests preserve private audience source generation device grant and cancellation fences",async()=>{
 for(const patch of [
  (f:any)=>{f.context.sessionId="stale-sdk-session";},
  (f:any)=>{f.context.assertInvocationCurrent=()=>{throw Error("fixture-revoked");};},
  (f:any)=>f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run(),
  (f:any)=>f.database.setProfileStatus("alex","paused","Fixture"),
  (f:any)=>{f.grant.enabled=false;},
  (f:any)=>f.database.submissions.failWithCode("fixture-source","fixture-run","operator_stop","cancelled"),
  (f:any)=>f.sql.prepare("UPDATE conversations SET audience='household' WHERE id='fixture-conversation'").run(),
 ]){
  const f=await fixture();try{
   await f.load();patch(f);await assert.rejects(f.invoke("household_email_search",search));assert.deepEqual(f.counts(),unchangedCounts);assert.equal(f.legacyCalls(),0);
  }finally{await f.close();}
 }
 const shared=await fixture(false,"household");try{await shared.load();await assert.rejects(shared.invoke("household_email_search",search),/private_connection_context_required/);assert.deepEqual(shared.counts(),unchangedCounts);assert.equal(shared.legacyCalls(),0);}finally{await shared.close();}
});
test("a connected-port failure never falls back to the legacy CLI",async()=>{
 let legacy=0;const current=()=>{};
 const context={profileId:"alex",agentId:"main",sessionKey:"fixture",conversationId:"fixture",audience:"private",allowedScopes:["personal"],authorizedAttendees:[],assertCurrent:current} as any;
 const config={gogBinary:"/fixture/gog",account:"fixture@example.invalid",client:"fixture",calendarId:"fixture",timeZone:"America/New_York"};
 const broken={list:async()=>({connections:[]}),read:async()=>{throw Error("unexpected_explicit");},readDefaultEmail:async()=>{throw Error("connected_google_unavailable");}};
 const domain=new GoogleDomain(config,{runJson:async()=>{legacy++;return{};}} as any,broken);
 await assert.rejects(domain.execute("household_email_search",search,context),/connected_google_unavailable/);
 assert.equal(legacy,0);
 const compatibility=new GoogleDomain(config,{runJson:async()=>{legacy++;return{messages:[]};}} as any);
 await assert.rejects(compatibility.execute("household_email_search",search,context),/connected_google_unavailable/);
 assert.equal(legacy,0);
});

test("default consumer wire rejects caller account and connection-ID overrides before vault access",async()=>{
 const f=await fixture();try{
  await f.load();await f.invoke("household_email_connections",{});const authority=f.observed().credentialAuthority;
  for(const override of [{account:"different@example.invalid"},{connectionId:"connection-caller-override"}]){
   const value=await new Promise<{status:number;body:any}>((resolve,reject)=>{
    const body=JSON.stringify({action:"read_default_email",tool:"household_email_search",args:search,context:authority,...override});
    const request=httpRequest({socketPath:path.join(f.root,"consumer.sock"),method:"POST",path:"/google",headers:{"content-type":"application/json","content-length":Buffer.byteLength(body)}},response=>{
     const chunks:Buffer[]=[];response.on("data",chunk=>chunks.push(chunk));response.on("end",()=>resolve({status:response.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString("utf8"))}));
    });request.on("error",reject);request.end(body);
   });
   assert.equal(value.status,400);assert.equal(value.body.error,"invalid_connection_request");
  }
  assert.deepEqual(f.counts(),unchangedCounts);assert.equal(f.legacyCalls(),0);
 }finally{await f.close();}
});


test("all four signed household speakers can edit the same list without per-person domain configuration",async()=>{
 const database=new HouseholdDatabase(":memory:"),members=database.listProfiles().map(profile=>profile.id);database.close();
 assert.equal(members.length,4);
 const root=await mkdtemp(path.join(tmpdir(),"signed-household-list-")),workspace=path.join(root,"workspace");
 try{
  await mkdir(workspace);
  for(const [index,speaker] of members.entries()){
   const f=await fixture(false,speaker==="natasha"?"household":"private",false,true,speaker,workspace);
   try{
    await f.invoke("household_lists_capture",{listId:"family-trip",items:[{kind:"task",text:"item-"+speaker}]});
    const stored=JSON.stringify(await f.invoke("household_lists_read",{listId:"family-trip"}));
    for(const previous of members.slice(0,index+1))assert.ok(stored.includes("item-"+previous));
   }finally{await f.close();}
  }
 }finally{await rm(root,{recursive:true,force:true});}
});

test("a second speaker in Household chat can read Oscoda and only the selected joint bank account",async()=>{
 const f=await fixture(false,"household",false,true,"natasha");
 try{
  const base=f.store.get("alex",f.connectionId)!;
  f.store.save({...base,id:"calendar-work",label:"Oscoda",preset:"calendar_manage",scopes:["https://www.googleapis.com/auth/calendar.events"]});
  const catalog=new DestinationCatalog(f.sql,f.configuration.google);
  const policy={sourceId:"calendar-work",target:"county@example.invalid",aliases:["work","county"],purpose:"Oscoda calendar",familyRead:true,familyWrite:false,jointOwners:[]};
  catalog.save("alex",policy);
  const calendar=(await f.invoke("household_calendar_connections",{}) as any).connections.find((row:any)=>row.aliases.includes("work"));
  const window={from:"2026-12-08",to:"2026-12-09",connectionId:calendar.connectionId};
  await f.invoke("household_calendar_list",window);
  assert.equal((f.providerCalls[0].input as any).calendarId,policy.target);
  await assert.rejects(()=>f.invoke("household_calendar_list",{...window,calendarId:"primary"}),/connection_destination_not_allowed/);
  const create={summary:"Fixture",timeZone:"UTC",start:"2026-12-08T12:00:00Z",end:"2026-12-08T13:00:00Z",connectionId:calendar.connectionId};
  await assert.rejects(()=>f.invoke("household_calendar_create",{...create,operationId:"cal-no-grant"}),/connection_destination_not_allowed/);
  catalog.save("alex",{...policy,familyWrite:true});
  await f.invoke("household_calendar_create",{...create,operationId:"cal-with-grant"});
  assert.equal(f.writes(),1);
  new PlaidStore(f.sql).saveLink({id:"bank",owner:"alex",environment:"production",label:"Flagstar",itemId:"item",secretId:"fixture",
   accounts:["joint","personal"].map(accountId=>({accountId,name:accountId,mask:null,type:"checking"})),status:"connected",syncedAt:null,syncStatus:null,cursor:""});
  catalog.save("alex",{...policy,sourceId:"bank",target:"joint",aliases:[],familyRead:false,jointOwners:["natasha"]});
  const accounts=(await f.invoke("household_bank",{action:"accounts"}) as any).result.accounts;
  assert.equal(accounts.length,1);
  await f.invoke("household_bank",{action:"balances",connectionId:accounts[0].connectionId});
  assert.deepEqual(f.plaidCalls,[{owner:"alex",args:{action:"balances",connectionId:"bank",accountId:"joint"}}]);
  await assert.rejects(()=>f.invoke("household_bank",{action:"balances",connectionId:accounts[0].connectionId,accountId:"personal"}),/connection_destination_not_allowed/);
 }finally{await f.close();}
});

for(const family of [false,true])test('Gmail sending is unavailable with requester policy '+family,async()=>{
 const f=await fixture(false,'private',true,family);
 try {
  await f.load();
  for(const name of ['send','draft_send']){
   await assert.rejects(()=>f.invoke('household_email_'+name,{operationId:'mail-blocked-001'}),/domain_tool_unavailable/);
  }
  await assert.rejects(()=>f.service.writeGoogle('alex',f.connectionId,'gmail.send',{},()=>{}),/connection_operation_not_allowed/);
  await assert.rejects(()=>f.service.writeDefaultGoogleEmail('alex','fixture@example.invalid','gmail.send',{},()=>{}),/connection_operation_not_allowed/);
  assert.deepEqual(f.counts(),unchangedCounts); assert.equal(f.writes(),0);
 }finally{await f.close();}
});

for (const audience of ['private','household'] as const) for (const speaker of ['alex','natasha'])
 test('catalog and mailbox reads follow '+speaker+' in '+audience+' chat through native admission',async()=>{
  const f=await fixture(false,audience,false,true,speaker);
  try {
   const catalog=await f.invoke('household_email_connections',{}) as any;
   assert.equal(catalog.connections.length,1);
   assert.equal(catalog.connections[0].ownerProfileId,"alex");
   if(speaker!=="alex")assert.equal(catalog.connections[0].access,"none");
   if(speaker==='alex'){
    const result=await f.invoke('household_email_search',search) as any;
    assert.equal(result.result.connectionId,f.connectionId); assert.equal(f.counts().providerReads,1);
   }else{
    await assert.rejects(()=>f.invoke('household_email_search',{...search,connectionId:f.connectionId}),/connection_destination_not_allowed/);
    assert.deepEqual(f.counts(),unchangedCounts);
   }
  }finally{await f.close();}
 });

for (const audience of ['private','household'] as const) test('inbox filing follows grant and speaker in '+audience,async()=>{
 const args={messageIds:['one','two'],removeLabelIds:['INBOX']};
 const f=await fixture(false,audience,true,true);
 try {
  const catalog=await f.invoke('household_email_connections',{}) as any;
  assert.equal(catalog.connections[0].access,'write');
  await f.invoke('household_email_modify',args);
  await f.invoke('household_email_modify',args);
  assert.equal(f.writes(),1);
  await f.invoke('household_email_filter_create',{connectionId:f.connectionId,criteria:{query:'from:example.org'},action:{removeLabelIds:['INBOX']}});
  assert.deepEqual(f.providerCalls.map(x=>x.operation),['gmail.modify','gmail.filter.create']);
  f.store.save({...f.store.get('alex',f.connectionId)!,status:'disconnected'});
  const before=f.counts();
  await assert.rejects(()=>f.invoke('household_email_modify',{...args,messageIds:['three']}),/connection_not_available|google_default_mailbox_requires_selection/);
  assert.equal(f.writes(),2);assert.deepEqual(f.counts(),before);
 }finally{await f.close();}
 const other=await fixture(false,audience,true,true,'natasha');
 try{
  await assert.rejects(()=>other.invoke('household_email_modify',{...args,connectionId:other.connectionId}),/connection_destination_not_allowed/);
  assert.equal(other.writes(),0);assert.deepEqual(other.counts(),unchangedCounts);
 }finally{await other.close();}
});

test("member alerts use the signed speaker, a private recipient and an idempotent phone alert",async()=>{
 const f=await fixture(false,"household",true,true,"natasha");
 try {
  const {AppNotifications}=await import("../src/app-notifications.ts");
  const inbox=new AppNotifications(f.database);
  const alex=f.database.getProfile("alex")!,natasha=f.database.getProfile("natasha")!;
  f.sql.prepare("INSERT INTO devices(id,profile_id,display_name,public_key_der_base64,status,enrolled_at,device_kind) VALUES ('target',?,'Fixture','unused2','active',?,'personal')").run("alex",new Date().toISOString());
  (f.runtime as any).adapter.ensureConversation=async()=>{};
  const args={member:"Alex",message:"Please check the schedule",operationId:"test-alert-004"};
  const out=await f.invoke("household_notify_member",args) as any;
  assert.equal(out.result.requestedBy,"natasha");
  await f.invoke("household_notify_member",args);
  assert.deepEqual(inbox.list(alex,0).notifications.map(x=>x.preview),[natasha.displayName+": Please check the schedule"]);
  assert.equal(inbox.list(natasha,0).notifications.length,0);
  await assert.rejects(()=>f.invoke("household_notify_member",{...args,requestedBy:"alex"}));
  await assert.rejects(()=>f.invoke("household_notify_member",{...args,member:"missing",operationId:"test-alert-005"}),/notification_member_not_found/);
  f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='target'").run();
  await assert.rejects(()=>f.invoke("household_notify_member",{...args,operationId:"test-alert-006"}),/notification_device_unavailable/);
  assert.equal(inbox.list(alex,0).notifications.length,1);
 } finally{await f.close();}
});
