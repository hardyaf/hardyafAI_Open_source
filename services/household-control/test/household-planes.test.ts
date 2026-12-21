import assert from "node:assert/strict";
import test from "node:test";
import {HouseholdDatabase} from "../src/database.ts";
import {HouseholdPlanes,planeRecord} from "../src/household-planes.ts";
import {familyRoute} from "../src/family-routing.ts";
import {ScheduleDomain} from "../src/domains/scheduling/index.ts";
import {scheduleActors} from "../src/domains/scheduling/ownership.ts";
import {HouseholdDomainRuntime,discordRouteOpen} from "../src/domain-runtime/runtime.ts";

test("family streams are shared, Private follows the member, and three personal pins survive recency changes",async()=>{
 const db=new HouseholdDatabase(":memory:");
 try{
   const alex=db.getProfile("alex")!,natasha=db.getProfile("natasha")!;
   const made:string[]=[];const planes=new HouseholdPlanes(db,async c=>{made.push(c.id);});
   const [a,n]=await Promise.all([planes.open(alex),planes.open(natasha)]);
   assert.equal(a.main,n.main);assert.equal(a.tasks,n.tasks);assert.notEqual(a.private,n.private);
   assert.equal(made.length,4);assert.ok(!db.listConversations(natasha.id).some(c=>c.id===a.private));
   const ids=["conv-one","conv-two","conv-three","conv-four"];
   for(const id of ids)db.insertConversation({...planeRecord("main",alex),...familyRoute(id),id});
   for(const id of ids.slice(0,3))planes.change(alex,id,"pin");
   assert.throws(()=>planes.change(alex,ids[3],"pin"),/three_projects_already_pinned/);
   assert.deepEqual(planes.change(alex,ids[2],"pin",0).pins,[ids[2],ids[0],ids[1]]);
   assert.deepEqual(planes.layout(natasha).pins,[]);
   planes.change(alex,ids[0],"use");const layout=planes.change(alex,ids[1],"use");
   assert.ok(Number(layout.used[ids[1]])>Number(layout.used[ids[0]]));
   planes.change(natasha,ids[0],"pin");planes.change(alex,ids[0],"private");
   assert.deepEqual(planes.layout(natasha).pins,[]);assert.equal(db.getConversation(ids[0])?.audience,"private");
 }finally{db.close();}
});

test("a household job survives project deletion, another member can resume it and instructions run as their editor",async()=>{
 const db=new HouseholdDatabase(":memory:");
 try{
   for(const id of ["alex","natasha"])db.setProfileStatus(id,"available","Fixture");
   const alex=db.getProfile("alex")!,home=planeRecord("main",alex);
   const proj={...home,id:"conv-project",...familyRoute("conv-project")};db.insertConversation(proj);db.insertConversation(home);
   const context=(profileId:string,c=proj)=>({profileId,agentId:"main",sessionKey:c.sessionKey,conversationId:c.id,audience:c.audience,
     allowedScopes:["household","personal"],householdScheduleManagement:true,assertCurrent(){},deliveryTarget:{audience:c.audience,channel:"hardy-home",to:c.id,accountId:profileId}});
   let job:any,revision=0;
   const rpc={async request(method:string,p:any){if(method==="cron.add")job={...p,id:"test",configRevision:"r0"};
     if(method==="cron.update")job={...job,...p.patch,payload:{...job.payload,...p.patch.payload},configRevision:"r"+ ++revision};
     return {job};}};
   const domain=new ScheduleDomain({allowActivation:true,scheduledTools:[]},rpc as any);
   await domain.execute("household_schedule_create",{operationId:"household-swim-001",scope:"household",name:"Pack",message:"Pack the bag",schedule:{kind:"every",everyMs:60000}},context("alex") as any);
   const route={...job.delivery};
   db.domainConnection().prepare("UPDATE conversations SET deleted_at=? WHERE id=?").run(new Date().toISOString(),proj.id);
   await domain.execute("household_schedule_update",{operationId:"household-swim-002",jobId:job.id,message:"Pack both bags",enabled:true,expectedConfigRevision:"r0"},context("natasha",home) as any);
   assert.deepEqual(job.delivery,route);assert.equal(scheduleActors(db,job,"main")?.actor.id,"natasha");
   const grant={enabled:true,scopes:["personal","household"],sharedDomains:["schedule"]};
   const runtime={database:db,config:{profiles:{alex:grant}}};
   assert.equal(HouseholdDomainRuntime.prototype.appDeliveryConversation.call(runtime,proj.id,"alex").id,"conv-plane-tasks");
 }finally{db.close();}
});

test("closing either Discord switch retires the Discord route and reopening restores it",()=>{
  const make=(channel:boolean,plugin:boolean)=>({channels:{discord:{enabled:channel}},plugins:{entries:{discord:{enabled:plugin}}}});
  assert.equal(discordRouteOpen(make(true,true)),true);
  assert.equal(discordRouteOpen(make(true,false)),false);
  assert.equal(discordRouteOpen(make(false,true)),false);
  assert.equal(discordRouteOpen(make(false,false)),false);
});
