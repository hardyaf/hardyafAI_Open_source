import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {mkdtemp,mkdir,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {HouseholdDatabase} from "../src/database.ts";
import {ConnectionRepository} from "../src/connections/repository.ts";
import {DestinationCatalog} from "../src/connections/destination-catalog.ts";
import {PlaidStore} from "../src/connections/plaid-store.ts";
import {presets} from "../src/connections/contracts.ts";
import {ListDomain} from "../src/domains/lists/index.ts";
import {NativeDataFiles} from "../src/domains/memory/data-files.ts";
import {BoundedProcessRunner} from "../src/domain-runtime/bounded-process.ts";
import type {NativeDomainContext} from "../src/domains/native-contracts.ts";

test("catalog binds grants, aliases and joint ownership to the exact destination",()=>{
 const db=new HouseholdDatabase(":memory:");
 try {
  const sql=db.domainConnection(),google=new ConnectionRepository(sql),bank=new PlaidStore(sql);
  const catalog=new DestinationCatalog(sql,{account:"bot@example.invalid",calendarId:"family@example.invalid",householdCalendarOwnerProfileId:"alex"} as any);
  const add=(id:string,owner:string,preset:"calendar_manage"|"gmail_read")=>google.save({id,ownerProfileId:owner,preset,kind:"google",label:id,
    secretId:"protected-fixture",account:"fixture@example.invalid",scopes:presets[preset],status:"connected",createdAt:"now",updatedAt:"now"});
  add("work","alex","calendar_manage");add("mail","alex","gmail_read");add("other","natasha","calendar_manage");
  google.save({...google.get("alex","work")!,id:"family-binding",account:"bot@example.invalid",preset:"household_calendar_read"});
  const pinned=catalog.resolve("natasha","calendar","family-binding",undefined,false);
  assert.equal(pinned.target,"family@example.invalid");
  assert.throws(()=>catalog.resolve("alex","calendar","family-binding","primary",false));
  assert.throws(()=>catalog.resolve("alex","calendar","family-binding",pinned.target,true));
  const settings={sourceId:"work",target:"primary",aliases:["Oscoda","county"],purpose:"Work calendar",familyRead:true,familyWrite:false,jointOwners:[]};
  catalog.save("alex",settings);
  assert.deepEqual(catalog.list("natasha","calendar").find(row=>row.connectionId==="work")?.aliases,settings.aliases);
  assert.doesNotMatch(JSON.stringify(catalog.list("alex","gmail")),/secret|protected-fixture|scopes_json/i);
  assert.equal(catalog.list("natasha","gmail").length,0);
  assert.throws(()=>catalog.resolve("natasha","gmail","mail",undefined,false));
  assert.throws(()=>catalog.resolve("alex","gmail","mail",undefined,true));
  assert.equal(catalog.resolve("alex","calendar","other",undefined,false).ownerProfileId,"natasha");
  assert.throws(()=>catalog.resolve("natasha","calendar","work",undefined,true));
  assert.throws(()=>catalog.save("natasha",settings));
  catalog.save("alex",{...settings,target:"county@example.invalid",familyWrite:true});
  const destination=catalog.list("natasha","calendar").find(row=>row.calendarId==="county@example.invalid")!;
  assert.equal(catalog.resolve("natasha","calendar",destination.connectionId,undefined,true).target,destination.calendarId);
  assert.throws(()=>catalog.resolve("natasha","calendar",destination.connectionId,"primary",true));
  catalog.save("alex",{...settings,target:destination.calendarId,familyRead:false});
  assert.throws(()=>catalog.resolve("natasha","calendar",destination.connectionId,undefined,false));
  bank.saveLink({id:"bank",owner:"alex",label:"Flagstar",environment:"production",itemId:"item-secret",secretId:"protected-fixture",
    accounts:["joint","individual"].map(accountId=>({accountId,name:accountId,mask:null,type:"checking"})),status:"connected",cursor:"",syncedAt:null,syncStatus:null});
  catalog.save("alex",{...settings,sourceId:"bank",target:"joint",familyRead:false,aliases:[],jointOwners:["natasha"]});
  const joint=catalog.list("natasha","bank");
  assert.deepEqual(joint.map(row=>row.accountId),["joint"]);
  assert.doesNotMatch(JSON.stringify(joint),/protected-fixture|item-secret|individual/);
  assert.throws(()=>catalog.resolve("natasha","bank",joint[0].connectionId,"individual",false));
  assert.throws(()=>catalog.resolve("natasha","bank",joint[0].connectionId,"joint",true));
  assert.equal(catalog.list("theo","bank").length,0);
 }finally{db.close();}
});

test("list access follows the signed speaker across chats, legacy Markdown, raw files and named lists",async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"requester-lists-"));
 const main=path.join(root,"workspace"),other=path.join(root,"workspace-natasha");
 await mkdir(main);await mkdir(other);
 const workspaces={main,natasha:other};
 const lists=new ListDomain({python:"/usr/bin/python3",script:path.resolve(import.meta.dirname,"../../../skills/household-capture/scripts/capture.py"),workspaces,householdOwner:"alex"},new BoundedProcessRunner());
 const files=new NativeDataFiles({workspaces,vaults:{}});
 const ctx=(actor:string,audience:"private"|"household"="household"):NativeDomainContext=>({profileId:actor,memberMemoryAgentId:actor==="alex"?"main":actor,agentId:"main",sessionKey:"family",conversationId:"chat",audience,allowedScopes:["personal","household"],requesterStores:true,familyLocal:true,authorizedAttendees:[],assertCurrent(){}});
 const call=async(actor:string,tool:string,args:any,audience:"private"|"household"="household")=>(await lists.execute("household_lists_"+tool,args,ctx(actor,audience)) as any).result;
 const put=(actor:string,word:string,extra:any={},scope?:string)=>call(actor,"capture",{operationId:"operation-0001",...extra,items:[{kind:"task",text:word,...(scope?{scope}:{})}]},"private");
 const change=(actor:string,listId:string,sharing:string)=>call(actor,"capture",{operationId:"operation-0002",listId,sharing});
 try{
  const added=await put("natasha","buy milk");
  const id=added.saved[0].id;
  for(const speaker of ["alex","natasha","theo","belle"])assert.match(JSON.stringify(await call(speaker,"read",{})),/buy milk/);
  await call("theo","complete",{id,operationId:"operation-0003"});
  await call("belle","restore",{id,operationId:"operation-0004"});
  await put("natasha","private note",{},"personal");
  assert.doesNotMatch(JSON.stringify(await call("alex","read",{scope:"personal"})),/private note/);
  assert.match(JSON.stringify(await call("natasha","read",{scope:"personal"})),/private note/);
  await put("natasha","get tickets",{listId:"vacation"});
  await put("alex","pack bags",{listId:"vacation"});
  await change("natasha","vacation","read-only");
  assert.match(JSON.stringify(await call("alex","read",{listId:"vacation"})),/pack bags/);
  await assert.rejects(()=>put("alex","edit",{listId:"vacation"}),/list_read_only/);
  await assert.rejects(()=>change("alex","vacation","shared"),/list_owner_required/);
  await change("natasha","vacation","private");
  assert.doesNotMatch(JSON.stringify(await call("alex","read",{catalog:true})),/vacation/);
  await assert.rejects(()=>call("alex","read",{listId:"vacation"}),/list_not_available/);
  await put("natasha","owner edit",{listId:"vacation"});
  await change("alex","household","read-only");
  await assert.rejects(()=>put("natasha","forbidden"),/list_read_only/);
  await assert.rejects(()=>files.execute("household_memory_files_write",{scope:"household",store:"lists",path:"LISTS.md",action:"append",content:"forbidden",operationId:"operation-0005"},"main","household",ctx("natasha")),/list_read_only/);
  await change("alex","household","private");
  await assert.rejects(()=>call("natasha","read",{}),/list_not_available/);
  await assert.rejects(()=>lists.execute("household_lists_read",{scope:"household"},{...ctx("alex"),requesterStores:false}),/list_not_available/);
  await assert.rejects(()=>files.execute("household_memory_files_read",{scope:"household",store:"lists",path:"LISTS.md",action:"read"},"main","household",ctx("natasha")),/list_not_available/);
  await change("alex","household","shared");
  assert.match(await readFile(path.join(root,"shared/household/LISTS.md"),"utf8"),new RegExp(id));
 }finally{await rm(root,{recursive:true,force:true});}
});
