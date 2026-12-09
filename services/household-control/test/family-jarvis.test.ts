import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HouseholdDatabase } from "../src/database.ts";
import { SqliteHouseholdStore } from "../src/sqlite-household-store.ts";
import { MockHouseholdAgentAdapter } from "../src/mock-adapter.ts";
import { familyRoute } from "../src/family-routing.ts";
import { familyPersona } from "../src/domain-runtime/family-persona.ts";
import { registerNativeTaskBridge } from "../../../plugins/household-domains/native-task-hooks.mjs";
import { familyLocalGrant } from "../src/domain-runtime/native-scope.ts";
import type { Conversation } from "../src/domain.ts";

test("idle signed legacy chats resume on Main and keep both native histories and the old job origin",async t=>{
  const db=new HouseholdDatabase(":memory:");
  const actor=db.getProfile("natasha")!;
  const chat:Conversation={id:"conv-legacy-sample",ownerProfileId:actor.id,agentId:actor.agentId,sessionKey:"hardy-home:conv-legacy-sample",title:"Original chat",audience:"private",presetId:null,updatedAt:new Date().toISOString()};
  db.insertConversation(chat);
  class Adapter extends MockHouseholdAgentAdapter {
    async listMessages(route:Conversation) { return [{id:"msg",role:"assistant" as const,conversationId:route.id,text:route.agentId,createdAt:chat.updatedAt}]; }
  }
  const store=new SqliteHouseholdStore(db,new Adapter([]),{dispatcherEnabled:false});
  t.after(()=>store.close());
  db.domainConnection().prepare("INSERT INTO devices(id,profile_id,display_name,public_key_der_base64,status,enrolled_at) VALUES(?,?,?,?,?,?)")
    .run("member-device",actor.id,"Fixture","unused","active",chat.updatedAt);
  const request={profile:actor,conversationId:chat.id,submissionId:"resume-original-01",text:"Continue",originDeviceId:"member-device"};
  const receipt=await store.submitMessage(request);
  assert.equal(receipt?.agentId,"main");
  assert.equal(receipt?.profileId,"natasha");
  assert.deepEqual(db.retainedHistory(db.getConversation(chat.id)!)?.sessionKey,chat.sessionKey);
  assert.equal(db.scheduledOrigin(chat.sessionKey)?.agentId,actor.agentId);
  assert.equal(db.findConversationBySessionKey(chat.sessionKey),undefined);
  assert.equal(db.getConversation(chat.id)?.sessionKey,familyRoute(chat.id).sessionKey);
  assert.deepEqual((await store.listMessages(actor,chat.id))?.map(x=>[x.id,x.text]),[["retained:msg","natasha"],["msg","main"]]);
  assert.equal((await store.submitMessage(request))?.submissionId,receipt?.submissionId);
  assert.equal(db.submissions.listForConversation(chat.id).length,1);
});

test("member notes are selected per turn, with shared disclosure guidance and no host link traversal",async t=>{
  const root=await mkdtemp(path.join(tmpdir(),"family-persona-"));
  const db=new HouseholdDatabase(":memory:");
  t.after(async()=>{db.close();await chmod(root,0o700);await rm(root,{recursive:true,force:true});});
  const family=path.join(root,"system","opt","jarvis-data","family");
  for(const member of ["alex","natasha","fred","belle"]){
    const dir=path.join(family,"members",member);
    await mkdir(dir,{recursive:true});
    await writeFile(path.join(dir,"SOUL.md"),"member voice "+member);
  }
  await writeFile(path.join(family,"SHARING.md"),"Keep the surprise birthday private");
  // The host mount grants traversal without permission to list its root.
  await chmod(root,0o100);
  const notes=await Promise.all(["alex","natasha","fred","belle"].map(id=>familyPersona(root,db.getProfile(id)!)));
  notes.forEach((text,i)=>{
    const id = ["alex","natasha","fred","belle"][i];
    assert.equal(text, [JSON.stringify({speakerId:id}), "Keep the surprise birthday private", "member voice " + id].join("\n\n"));
    assert.deepEqual([...text.matchAll(/member voice (\w+)/g)].map(m=>m[1]),[["alex","natasha","fred","belle"][i]]);
  });
  await symlink(path.join(family,"SHARING.md"),path.join(family,"members","alex","USER.md"));
  await assert.rejects(familyPersona(root,db.getProfile("alex")!),{code:"ELOOP"});
});

test("family local work and the designated calendar do not grant a personal provider account",()=>{
  const config={enabled:true,scopes:["household" as const],domains:["calendar","email"],sharedDomains:["calendar"],allowedAttendees:[],contactEditing:false,canReviewReceipts:false,canManageProjects:false,projectCodes:[]};
  const grant=familyLocalGrant(config,"private",true);
  assert.deepEqual(grant.domains.sort(),["calendar","documents","memory"]);
  assert.equal(grant.contactEditing,false);
  assert.deepEqual(familyLocalGrant(undefined,"household",true).sharedDomains.sort(),["calendar","documents","memory"]);
});

test("Hardy appends only its file-backed instructions and preserves the native provider payload",async()=>{
  const hooks = new Map<string,Function>();
  const api = {id:"hardy-household",config:{plugins:{entries:{"hardy-household":{hooks:{allowPromptModification:true,allowConversationAccess:true}}}}},
    on(name:string,fn:Function){hooks.set(name,fn);},registerHook(){},registerTool(){},registerTrustedToolPolicy(){}};
  const trace:unknown[]=[];
  registerNativeTaskBridge(api,{catalog:()=>[],isManagedAgent:()=>true,modelPersona:async()=>({
    instructions:"editable Markdown",history:[],record:(model:string,system:string)=>trace.push([model,system])
  })});
  const turns=[{role:"user",content:"my own words",images:["picture"]},
    {role:"user",content:"native runtime context"},{role:"assistant",content:"",tool_calls:[{function:{name:"read",arguments:{}}}]},
    {role:"tool",content:"actual reply",tool_call_id:"id"}];
  const payload={model:"fixture",tools:["preserved"],messages:[{role:"system",content:"native instructions"},...turns]};
  const hook=hooks.get("before_model_request")!;
  const request={runtime:"embedded",requestKind:"turn",provider:"ollama",model:"fixture",payload};
  const result=await hook(request,{agentId:"main",sessionKey:"agent:main:hardy-home:family:fixture"});
  const system="native instructions\n\neditable Markdown";
  assert.deepEqual(result.payload,{...payload,messages:[{role:"system",content:system},...turns]});
  assert.deepEqual(trace,[["fixture",system]]);
  assert.equal(payload.messages[0].content,"native instructions");
});
