import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp,rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createNativeCredentialConsumer,listenNativeCredentialConsumer } from "../src/connections/native-consumer.ts";
import { ConnectionsService } from "../src/connections/service.ts";
import { ConnectionRepository } from "../src/connections/repository.ts";
import { ConnectionsError } from "../src/connections/contracts.ts";
import type { ConnectionVault,GooglePreset,GoogleProvider } from "../src/connections/contracts.ts";
import { HouseholdDatabase } from "../src/database.ts";
import { ExecutionAuthorityRepository } from "../src/request-context.ts";
import type { ProfileDomainGrant } from "../src/domain-runtime/native-scope.ts";
import { householdCalendarConnectionId as shared } from "../src/domains/google/connections-port.ts";

const bot="house-agent@example.invalid",target="house-calendar@example.invalid";
const dates={from:"2026-12-01T00:00:00Z",to:"2026-12-04T00:00:00Z"};
const event={summary:"Synthetic household event",start:"2026-12-03T14:30:00Z",end:"2026-12-03T15:30:00Z",operationId:"fixture-event-create"};
const calendarGrant:ProfileDomainGrant={enabled:true,domains:["calendar"],sharedDomains:["calendar"],scopes:["household"],
  contactEditing:false,projectCodes:[],canManageProjects:false,canReviewReceipts:false,allowedAttendees:[]};

async function fixture(settings:{
  actor?:"alex"|"natasha"|"theo"; audience?:"household"|"private"; mode?:"conversation"|"brain_dump"; disableBinding?:boolean;
  sharedAgendaConnections?:Record<string,string>;
  grant?:ProfileDomainGrant; family?:boolean; requesterStorePolicy?:boolean;
}={}){
  const root=await mkdtemp(path.join(tmpdir(),"hardy-household-calendar-broker-"));
  const db=new HouseholdDatabase(":memory:"),sql=db.domainConnection();
  const actor=db.getProfile(settings.actor??"natasha")!,audience=settings.audience??"household";
  db.setProfileStatus(actor.id,"available","Synthetic fixture");
  sql.prepare("INSERT INTO devices(id,profile_id,display_name,public_key_der_base64,status,enrolled_at) VALUES('fixture-device',?,'Fixture','unused','active',?)")
    .run(actor.id,new Date().toISOString());
  const text="Read or change the approved Household calendar.";
  const conversation={id:"fixture-calendar-conversation",ownerProfileId:actor.id,agentId:actor.agentId,sessionKey:"hardy-home:fixture-calendar-broker",
    title:"Fixture",presetId:null,audience,updatedAt:new Date().toISOString()};
  if(settings.family){conversation.agentId="main";conversation.sessionKey="hardy-home:family:"+conversation.id;if(audience==="household")conversation.ownerProfileId="alex";}
  db.insertConversation(conversation);
  db.submissions.enqueue({submissionId:"fixture-source",conversationId:conversation.id,profileId:actor.id,agentId:conversation.agentId,
    textHash:createHash("sha256").update(text).digest("hex"),requestHash:"fixture-calendar-request",payload:{kind:"message",text,taskContext:{mode:settings.mode??"conversation",artifactIds:[]}},
    originDeviceId:"fixture-device"});
  const claim=db.submissions.claimNext(1,120000)!;
  db.submissions.accepted(claim.receipt.submissionId,claim.leaseToken!,{...claim.receipt,status:"running",runId:"fixture-calendar-run"});
  const context={agentId:conversation.agentId,sessionKey:conversation.sessionKey,sessionId:"fixture-calendar-session",
    nativeSessionId:"fixture-calendar-session",runId:"fixture-calendar-run",nativeRunId:"fixture-calendar-run"};
  const values=new Map<string,string>();
  let vaultReads=0,refreshes=0;
  const reads:Array<{action:string;operation:string;input:unknown}>=[];
  const writes:Array<{operation:string;input:unknown;attendees:readonly string[]|undefined}>=[];
  const vault:ConnectionVault={configured:async()=>true,bootstrap:async()=>{},
    put:async(key,value)=>{values.set(key,value);return{secretId:key,revision:"fixture"};},
    read:async key=>{vaultReads++;return values.get(key)!;},
    replace:async(key,previous,value)=>{assert.equal(values.get(key),previous);values.set(key,value);return{secretId:key,revision:"fixture"};}};
  const provider:GoogleProvider={
    authorizationUrl:async input=>"https://accounts.google.com/?state="+input.state,
    exchange:async input=>({refreshToken:"fixture-token:"+input.expectedEmail,email:input.expectedEmail,accountId:"fixture-subject:"+input.expectedEmail,scopes:input.scopes}),
    refresh:async(_client,token)=>{refreshes++;return{accessToken:token.replace("fixture-token:","fixture-access:")};},revoke:async()=>{},
    read:async(access,operation,input)=>{reads.push({action:access,operation,input});return {id:"fixture-event",items:[]};},
    write:async(access,operation,input,policy)=>{assert.equal(access,"fixture-access:"+bot);writes.push({operation,input,attendees:policy.calendarAttendeeAllowlist});
      return {state:"committed",operationId:(input as any).operationId,result:{calendarId:target,event:{id:"fixture-event"}}};},
  };
  const repo=new ConnectionRepository(sql);
  const service=new ConnectionsService({store:repo,vault,google:provider,securityReady:()=>true}),current=()=>{};
  const server=createNativeCredentialConsumer({database:db,service,configuration:{requesterStorePolicy:settings.requesterStorePolicy,profiles:{[actor.id]:settings.grant??calendarGrant},execution:{nativeEntries:[]},
    google:{account:bot,calendarId:target,sharedAgendaConnections:settings.sharedAgendaConnections,...(settings.disableBinding?{}:{householdCalendarOwnerProfileId:"alex"})}} as any});
  const socket=path.join(root,"consumer.sock");
  await listenNativeCredentialConsumer(server,socket);

  async function connect(owner:string,email:string,preset:GooglePreset,key:string){
    if(!repo.list(owner).some(row=>row.kind==="google_client"))
      await service.configureGoogle(owner,{operationId:"fixture-config-"+owner,clientId:"fixture.apps.googleusercontent.com",
        clientSecret:"fixture-client-secret",redirectUri:"http://localhost:8787/oauth2/callback"},current);
    const flow=await service.startGoogle(owner,{operationId:"fixture-google-"+key,label:"Fixture address",expectedEmail:email,preset},current);
    await service.completeGoogle(owner,{flowId:flow.flowId,callbackUrl:"http://localhost:8787/oauth2/callback?state="+new URL(flow.authorizationUrl).searchParams.get("state")+"&code=fixture-code"},current);
    vaultReads=0;
    return repo.list(owner).find(row=>row.kind==="google"&&row.status==="connected"&&row.preset==="google_account"&&row.account===email)!;
  }
  async function send(payload:Record<string,unknown>,endpoint="/google"){
    const body=JSON.stringify({context,...payload});
    return new Promise<{status:number;body:any}>((resolve,reject)=>{
      const outgoing=request({socketPath:socket,method:"POST",path:endpoint,
        headers:{"content-type":"application/json","content-length":Buffer.byteLength(body)}},response=>{
        let reply="";response.on("data",chunk=>reply+=chunk.toString());
        response.on("end",()=>resolve({status:response.statusCode!,body:JSON.parse(reply)}));
      });
      outgoing.on("error",reject);outgoing.end(body);
    });
  }
  const read=(tool:string,args:object,connectionId=shared)=>send({action:"read_household_calendar",connectionId,tool,args});
  const write=(tool:string,args:object,connectionId=shared)=>send({action:"write_household_calendar",connectionId,tool,args});
  return {db,sql,repo,service,context,connect,send,read,write,reads,writes,provider,values,counts:()=>({vaultReads,refreshes}),
    async close(){service.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();await rm(root,{recursive:true,force:true});}};
}

test("gog uses current signed grants, preserves no-send and rechecks account and device",async()=>{
  for(const audience of ["private","household"] as const){
    const f=await fixture({actor:"natasha",audience,family:true,requesterStorePolicy:true});
    try{
      const own=await f.connect("natasha","speaker@example.invalid","gmail_organize","gog-organize");
      const readonly=await f.connect("natasha","readonly@example.invalid","gmail_read","gog-read");
      const other=await f.connect("alex","other@example.invalid","gmail_organize","gog-other");
      const calendar=await f.connect("natasha","calendar@example.invalid","calendar_read","gog-events");
      const calls:string[]=[];
      f.provider.gog=async(token,input,url)=>{
        if (token==="fixture-access:readonly@example.invalid") return {status:403,contentType:"application/json",body:Buffer.from("{}").toString("base64")};
        assert.equal(token,input.host==="gmail.googleapis.com"?"fixture-access:speaker@example.invalid":"fixture-access:calendar@example.invalid");
        calls.push(input.method+" "+url.pathname);
        return {status:200,contentType:"application/json",body:Buffer.from("{}").toString("base64")};
      };
      const invoke=(id:string,path:string,method="GET",action="gog_read",service="gmail")=>f.send({connectionId:id,action,service,
        args:{host:service+".googleapis.com",path,method,contentType:"application/json",body:method==="GET"?"":Buffer.from("{}").toString("base64")}});
      const labels="/gmail/v1/users/me/labels";
      assert.equal((await invoke(other.id,labels)).status,403);
      assert.equal((await invoke(readonly.id,labels,"POST","gog_write")).body.status,403);
      assert.equal((await invoke(own.id,labels,"POST")).status,403);
      assert.equal((await invoke(own.id,"/gmail/v1/users/me/drafts/send","POST","gog_write")).status,403);
      assert.equal((await invoke(own.id,"/gmail/v1/users/me/messages/send","POST","gog_write")).status,403);
      assert.deepEqual(calls,[]);
      const result=await invoke(own.id,labels,"POST","gog_write");
      assert.equal(result.status,200,JSON.stringify(result.body));
      assert.doesNotMatch(JSON.stringify(result.body),/fixture-access|fixture-token/);
      assert.equal((await invoke(calendar.id,"/calendar/v3/calendars/primary/events","GET","gog_read","calendar")).status,200);
      f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run();
      assert.notEqual((await invoke(own.id,labels)).status,200);
      assert.deepEqual(calls,["POST "+labels,"GET /calendar/v3/calendars/primary/events"]);
    }finally{await f.close();}
  }
});

test("the credential broker gives a delegated Gmail search the originating speaker's connection",async()=>{
  for (const audience of ["private","household"] as const) {
    const f=await fixture({actor:"natasha",audience,family:true,requesterStorePolicy:true});
    try {
      const own=await f.connect("natasha","speaker@example.invalid","gmail_read","speaker-mail");
      const other=await f.connect("alex","other@example.invalid","gmail_read","other-mail");
      const authority=new ExecutionAuthorityRepository(f.sql);
      const root={sessionKey:f.context.sessionKey,rootSessionKey:f.context.sessionKey,sourceId:"fixture-source",parentSessionKey:null,
        agentId:"main",sessionId:f.context.sessionId,goalId:null,runId:f.context.runId,mode:"normal" as const};
      const child={...root,sessionKey:"agent:main:subagent:worker",sessionId:"native-child-session",runId:"native-child-run",parentSessionKey:root.sessionKey};
      authority.bind(root);authority.bind(child);
      const context={...f.context,sessionKey:child.sessionKey,sessionId:child.sessionId,runId:child.runId};
      const search=(connectionId:string)=>f.send({action:"catalog_read",connectionId,tool:"household_email_search",args:{query:"in:inbox"},context});
      assert.notEqual((await search(other.id)).status,200);
      assert.equal(f.reads.length,0);
      const ok=await search(own.id);
      assert.equal(ok.status,200,JSON.stringify(ok.body));
      assert.equal(f.reads[0].operation,"gmail.search");
      assert.doesNotMatch(JSON.stringify(ok.body),/fixture-access|fixture-token/);
      assert.notEqual((await f.send({action:"catalog_write",connectionId:own.id,tool:"household_email_send",args:{},context})).status,200);
      f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run();
      assert.notEqual((await search(own.id)).status,200);
      assert.equal(f.reads.length,1);
      assert.equal(f.writes.length,0);
    } finally {await f.close();}
  }
});

test("my-calendar reads only the signed speaker's opted-in primary agenda with the family calendar offline",async()=>{
  for (const audience of ["household","private"] as const) {
    const bindings:Record<string,string>={};
    const f=await fixture({actor:"alex",audience,family:true,grant:{...calendarGrant,scopes:["personal","household"]},sharedAgendaConnections:bindings});
    try {
      const row=await f.connect("alex","personal@example.invalid","calendar_manage","agenda");
      assert.equal((await f.read("household_calendar_list",dates,"my-calendar")).status,200);
      f.reads.length=0; bindings.alex=row.id;
      assert.equal((await f.send({action:"list_household_calendar"})).body.connections[0].id,"my-calendar");
      assert.equal((await f.read("household_calendar_list",dates,"my-calendar")).status,200);
      assert.deepEqual(f.reads.map(item=>[item.action,(item.input as any).calendarId]),[["fixture-access:personal@example.invalid","primary"]]);
      assert.equal((await f.read("household_calendar_list",{...dates,calendarId:"other@example.invalid"},"my-calendar")).status,403);
      assert.equal((await f.write("household_calendar_create",event,"my-calendar")).status,403);
      assert.equal((await f.read("household_calendar_list",dates)).body.error,"household_calendar_not_connected");
      f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run();
      assert.equal((await f.read("household_calendar_list",dates,"my-calendar")).status,403);
    } finally { await f.close(); }
  }
  const f=await fixture({actor:"natasha",family:true,sharedAgendaConnections:{alex:"fixture"}});
  try { assert.equal((await f.read("household_calendar_list",dates,"my-calendar")).status,403); }
  finally { await f.close(); }
});

test("signed Natasha Household requests use only the fixed authorized bot grant and a virtual calendar",async()=>{
  const f=await fixture();try{
    const preferred=await f.connect("alex",bot,"household_calendar_manage","house");
    const personal=await f.connect("natasha","private-member@example.invalid","calendar_manage","member");
    await f.connect("alex","other@example.invalid","calendar_manage","owner-other");
    const discovered=await f.send({action:"list_household_calendar"});
    assert.deepEqual(discovered,{status:200,body:{connections:[{id:shared,connectionId:shared,label:"Household Calendar",kind:"google",
      service:"calendar",access:"write",status:"connected"}]}});
    const calendars=await f.read("household_calendar_calendars",{});
    assert.deepEqual(calendars.body.result,{items:[{id:shared,summary:"Household Calendar",accessRole:"writer"}]});
    assert.deepEqual(f.counts(),{vaultReads:0,refreshes:0});
    for(const id of ["primary",target,"private-member@example.invalid"]){
      assert.equal((await f.read("household_calendar_list",{...dates,calendarId:id})).body.error,"household_calendar_target_mismatch");
      assert.equal((await f.write("household_calendar_create",{...event,calendarId:id})).body.error,"household_calendar_target_mismatch");
    }
    for(const id of [preferred.id,personal.id])assert.equal((await f.read("household_calendar_list",dates,id as any)).body.error,"household_calendar_target_mismatch");
    assert.equal((await f.read("household_email_search",{query:"private"})).body.error,"connection_operation_not_allowed");
    assert.equal((await f.read("household_calendar_get",{eventId:"fixture-event",account:"other@example.invalid"})).body.error,"invalid_connection_request");
    assert.equal((await f.send({action:"read_household_calendar",connectionId:shared,tool:"household_calendar_list",args:dates,
      context:{...f.context,runId:"unrelated-run",nativeRunId:undefined}})).body.error,"native_request_lineage_not_authorized");
    assert.equal((await f.send({action:"list"})).body.error,"private_connection_context_required");
    assert.equal((await f.send({args:{action:"x"}},"/plaid")).body.error,"private_connection_context_required");

    assert.equal((await f.write("household_calendar_delete",{operationId:"fixture-event-delete",eventId:"fixture-event",scope:"single"})).body.error,"connection_operation_not_allowed");
    assert.deepEqual(f.counts(),{vaultReads:0,refreshes:0});
    for(const [tool,args] of [
      ["household_calendar_list",dates],
      ["household_calendar_get",{calendarId:shared,eventId:"fixture-event"}],
      ["household_calendar_find_operation",{...dates,operationId:event.operationId}],
    ] as const)assert.equal((await f.read(tool,args)).status,200);
    assert.deepEqual(f.reads.map(x=>[x.action,x.operation,(x.input as any).calendarId]),
      [["fixture-access:"+bot,"calendar.list",target],["fixture-access:"+bot,"calendar.get",target],["fixture-access:"+bot,"calendar.find_operation",target]]);
    const write=await f.write("household_calendar_create",{...event,calendarId:shared});
    assert.equal(write.status,200);assert.equal(write.body.result.result.calendarId,shared);
    assert.equal(write.body.state,"committed");assert.equal(write.body.eventId,"fixture-event");
    const update=await f.write("household_calendar_update",{operationId:"fixture-event-update",eventId:"fixture-event",summary:"Updated synthetic event",scope:"single"});
    assert.equal(update.status,200);assert.equal(update.body.result.result.calendarId,shared);
    assert.equal(f.writes[1].operation,"calendar.update");
    assert.equal((await f.write("household_calendar_create",{...event,attendees:["foreign@example.invalid"]})).status,200);
    assert.equal((f.writes[0].input as any).calendarId,target);assert.equal(f.writes[0].attendees,undefined);
    assert.doesNotMatch(JSON.stringify({discovered,calendars,write}),/fixture-(?:access|token|subject)|house-agent@|house-calendar@/);
  }finally{await f.close();}
});

test("signed family turns use the designated calendar in either audience, including child members without personal provider grants",async()=>{
  for(const audience of ["household","private"] as const){
    const f=await fixture({actor:"theo",audience,family:true,grant:{...calendarGrant,enabled:false,domains:[],scopes:[],sharedDomains:[]}});
    try {
      await f.connect("alex",bot,"household_calendar_manage","house");
      assert.equal((await f.send({action:"list_household_calendar"})).status,200);
      assert.equal((await f.read("household_calendar_list",dates)).status,200);
      assert.equal((await f.write("household_calendar_create",{...event,calendarId:shared})).status,200);
      assert.equal((await f.send({action:"list"})).status,403);
      f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run();
      assert.equal((await f.read("household_calendar_list",dates)).status,403);
    } finally {await f.close();}
  }
});

test("shared broker rejects alternate source authority, no binding, ambiguous binding and a revoked device",async()=>{
  for(const settings of [{audience:"private"},{mode:"brain_dump"},{actor:"theo"},{grant:{...calendarGrant,sharedDomains:[]}},
    {disableBinding:true}] as const){
    const f=await fixture(settings);try{
      const value=await f.read("household_calendar_list",dates);
      assert.ok([403,503].includes(value.status),JSON.stringify({settings,value}));assert.deepEqual(f.counts(),{vaultReads:0,refreshes:0});
    }finally{await f.close();}
  }
  const f=await fixture();try{
    const row=await f.connect("alex",bot,"household_calendar_manage","house");
    f.repo.save({...row,id:"connection-fixture-ambiguous",status:"unknown"});
    assert.equal((await f.read("household_calendar_list",dates)).body.error,"household_calendar_binding_ambiguous");
    f.repo.save({...row,id:"connection-fixture-ambiguous",status:"disconnected"});
    f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run();
    assert.equal((await f.read("household_calendar_list",dates)).body.error,"domain_authority_revoked");
    assert.deepEqual(f.counts(),{vaultReads:0,refreshes:0});
  }finally{await f.close();}
});

test("a lost refresh automatically recovers the same household grant on the next authorized request",async()=>{
  const f=await fixture();
  try {
    const row=await f.connect("alex",bot,"household_calendar_manage","house");
    const original=f.provider.refresh;
    let attempts=0;
    f.provider.refresh=async(client,token)=>{
      if (++attempts===1) throw new ConnectionsError("google_refresh_unavailable",503);
      return original(client,token);
    };
    const first=await f.write("household_calendar_create",event);
    assert.equal(first.body.error,"google_refresh_unavailable");
    assert.equal(first.body.outcome,"not_sent");
    assert.equal(f.repo.get("alex",row.id)?.status,"unknown");
    assert.equal((await f.send({action:"list_household_calendar"})).status,200);
    assert.equal(f.repo.get("alex",row.id)?.status,"connected");
    assert.deepEqual([attempts,f.reads.length,f.writes.length],[2,0,0]);
    assert.equal((await f.read("household_calendar_list",dates)).status,200);
  } finally {await f.close();}
});

test("HH-CAL-CONN-DROP-001 a personal catalog read recovers the same connection after a refresh failure",async()=>{
  const f=await fixture({actor:"alex",family:true,requesterStorePolicy:true});try{
    const row=await f.connect("alex","personal@example.invalid","calendar_manage","personal");
    const payload={action:"catalog_read",connectionId:row.id,tool:"household_calendar_list",args:dates};
    f.provider.refresh=async()=>{throw new ConnectionsError("google_refresh_unavailable",503);};
    assert.equal((await f.send(payload)).body.error,"google_refresh_unavailable");
    assert.equal(f.repo.get("alex",row.id)?.status,"unknown");
    f.provider.refresh=async()=>({accessToken:"recovered",refreshToken:"rotated"});
    assert.equal((await f.send(payload)).status,200);
    assert.equal(f.repo.get("alex",row.id)?.status,"connected");
    assert.deepEqual([f.reads.length,f.writes.length],[1,0]);
    f.provider.refresh=async()=>{throw new ConnectionsError("google_refresh_grant_rejected",409);};
    assert.equal((await f.send(payload)).body.error,"google_refresh_grant_rejected");
    assert.equal(f.repo.get("alex",row.id)?.status,"needs_reauthorization");
  }finally{await f.close();}
});

test("an old unknown calendar uses its stored grant directly and retains a rotated token",async()=>{
  const f=await fixture();try {
    const row=await f.connect("alex",bot,"household_calendar_manage","house");
    f.repo.save({...row,status:"unknown"});
    f.provider.refresh=async(_client,token)=>{assert.equal(token,"fixture-token:"+bot);return {accessToken:"fixture-access:"+bot,refreshToken:"rotated"};};
    assert.equal((await f.read("household_calendar_list",dates)).status,200);
    assert.equal(JSON.parse(f.values.get(row.secretId)!).refreshToken,"rotated");
    assert.equal(f.repo.get("alex",row.id)?.status,"connected");
    assert.equal(f.reads.length,1);
  }finally{await f.close();}
});

test("a definitive token rejection requests consent and an incomplete or disconnected grant stays inactive",async()=>{
  const f=await fixture();try{
    const row=await f.connect("alex",bot,"household_calendar_manage","house");
    const saved=f.values.get(row.secretId)!;
    f.repo.save({...row,status:"unknown"});
    f.values.set(row.secretId,JSON.stringify({...JSON.parse(saved),scopes:[]}));
    assert.equal((await f.read("household_calendar_list",dates)).status,200);
    assert.equal(f.counts().refreshes,1);
    f.values.set(row.secretId,saved);
    let attempts=0;
    f.provider.refresh=async()=>{attempts++;throw new ConnectionsError("google_refresh_grant_rejected",409);};
    assert.equal((await f.read("household_calendar_list",dates)).body.error,"google_refresh_grant_rejected");
    assert.equal(f.repo.get("alex",row.id)?.status,"needs_reauthorization");
    assert.equal((await f.read("household_calendar_list",dates)).body.error,"google_refresh_grant_rejected");
    f.repo.save({...row,status:"disconnected"});
    assert.equal((await f.send({action:"list_household_calendar"})).body.error,"household_calendar_not_connected");
    assert.deepEqual([attempts,f.reads.length,f.writes.length],[1,1,0]);
  }finally{await f.close();}
});

test("website publishing resolves the signed speaker and shared accounts in both chat audiences",async()=>{
  for(const audience of ["private","household"] as const){
    const f=await fixture({actor:"natasha",family:true,requesterStorePolicy:true,audience});
    try{
      const save=async(owner:string,tag:string,shareWithFamily:boolean)=>(await f.service.saveWebsite(owner,{
        operationId:"fixture-website-"+tag,provider:"github",account:owner,label:tag,token:"test-token-"+tag,shareWithFamily},()=>{})).connection.id;
      const own=await save("natasha","portfolio",false), shared=await save("alex","family-site",true), other=await save("alex","personal",false);
      const call=(action:string,args:object)=>f.send({action,args},"/website");
      const catalog=await call("read",{action:"connections"});
      assert.equal(catalog.status,200);assert.deepEqual(catalog.body.connections.map((v:any)=>v.connectionId).sort(),[own,shared].sort());
      assert.ok(!JSON.stringify(catalog).includes("test-token"));
      assert.equal((await call("write",{action:"create_repository",connectionId:other,name:"bad"})).status,403);
      assert.equal((await call("read",{action:"push",connectionId:own})).status,400);
      await f.service.disconnectWebsite("alex",shared,{operationId:"test-disconnect-website"},()=>{});
      assert.deepEqual((await call("read",{action:"connections"})).body.connections.map((v:any)=>v.connectionId),[own]);
      f.sql.prepare("UPDATE devices SET status='revoked' WHERE id='fixture-device'").run();
      assert.equal((await call("read",{action:"connections"})).status,403);
    }finally{await f.close();}
  }
});

