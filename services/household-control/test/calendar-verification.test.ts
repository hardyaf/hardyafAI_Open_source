import test from "node:test";
import assert from "node:assert/strict";
import {matchesCalendarEvent} from "../src/domains/google/event-verification.ts";
import {GoogleDomain} from "../src/domains/google/index.ts";
import type {NativeDomainContext,NativeJson,NativeJsonRunner} from "../src/domains/native-contracts.ts";
const input={summary:"Soccer",start:"2026-11-08T10:00:00-05:00",end:"2026-11-08T11:00:00-05:00",timeZone:"America/New_York",reminders:["popup:1h","email:1d"]};
function event():NativeJson{return {id:"event-one",summary:input.summary,start:{dateTime:"2026-11-08T15:00:00Z",timeZone:input.timeZone},end:{dateTime:"2026-11-08T16:00:00Z",timeZone:input.timeZone},reminders:{useDefault:false,overrides:[{method:"email",minutes:1440},{method:"popup",minutes:60}]}};}
test("calendar readback normalizes reminder units and ordering, and zone aliases",()=>{
  assert.equal(matchesCalendarEvent(event(),input),true);
  assert.equal(matchesCalendarEvent(event(),{...input,timeZone:"US/Eastern",reminders:["email:1440m","popup:60m"]}),true);
});
test("calendar readback rejects missing, default, different or malformed reminders",()=>{
  for(const reminders of [undefined,{useDefault:true},{useDefault:false,overrides:[]},{useDefault:false,overrides:[{method:"popup",minutes:30}]},{useDefault:false,overrides:[{method:"popup",minutes:"60"}]}])
    assert.equal(matchesCalendarEvent({...event(),reminders},input),false);
  assert.equal(matchesCalendarEvent({...event(),reminders:{useDefault:false}},{...input,reminders:[]}),true);
});
test("equivalent instants do not verify a missing or different stored time zone",()=>{
  for(const zone of [undefined,"UTC","America/Chicago"]){const value=event();value.start={dateTime:"2026-11-08T15:00:00Z",...(zone?{timeZone:zone}:{})};assert.equal(matchesCalendarEvent(value,input),false);}
  assert.equal(matchesCalendarEvent({start:{date:"2026-11-08"},end:{date:"2026-11-09"}},{start:"2026-11-08",end:"2026-11-09",allDay:true}),true);
});
test("connected create forwards the effective zone and requested reminders without a mandatory readback",async()=>{
 const context:any={audience:"private",ownerAutonomy:true,authorizedAttendees:[],assertCurrent(){}};let writes=0,reads=0,received:any;
 const port:any={list:async()=>({connections:[]}),read:async()=>{reads++;throw Error("extra_read_not_needed");},write:async(id:string,tool:string,args:any)=>{writes++;assert.equal(id,"personal");assert.equal(tool,"household_calendar_create");received=args;return {state:"committed",event:event()};}};
 const domain=new GoogleDomain({timeZone:"America/New_York"},{runJson:async()=>{throw Error("command_not_available");}},port);
 const {timeZone,...requested}=input;
 const result:any=await domain.execute("household_calendar_create",{...requested,connectionId:"personal",operationId:"connected-create"},context);
 assert.equal(result.state,"committed");assert.equal(received.timeZone,"America/New_York");assert.deepEqual(received.reminders,input.reminders);assert.equal(writes,1);assert.equal(reads,0);
});

test("connected empty reminders remain an explicit request to disable provider defaults",async()=>{
 const context:any={audience:"private",ownerAutonomy:true,authorizedAttendees:[],assertCurrent(){}};
 for(const action of ["create","update"]){let received:any;const port:any={write:async(_id:string,_tool:string,args:any)=>{received=args;return {state:"committed"};}};
  const domain=new GoogleDomain({timeZone:"America/New_York"},{runJson:async()=>{throw Error("command_not_available");}},port);
  await domain.execute("household_calendar_"+action,{...input,connectionId:"personal",reminders:[],operationId:"no-reminders",...(action==="update"?{eventId:"event-one",scope:"all"}:{})},context);
  assert.deepEqual(received.reminders,[]);
 }
});

test("connected timezone-only edits retain their requested zone and reject interval-less all-day changes",async()=>{
 const context:any={audience:"private",ownerAutonomy:true,authorizedAttendees:[],assertCurrent(){}};let received:any;
 const domain=new GoogleDomain({timeZone:"America/New_York"},{runJson:async()=>{throw Error("command_not_available");}},{write:async(_id:string,_tool:string,args:any)=>{received=args;return {state:"committed"};}} as any);
 await domain.execute("household_calendar_update",{connectionId:"personal",eventId:"event-one",scope:"all",timeZone:"America/Chicago",operationId:"zone-only"},context);
 assert.equal(received.timeZone,"America/Chicago");assert.equal(matchesCalendarEvent(event(),{timeZone:"America/Chicago"}),false);
 await assert.rejects(domain.execute("household_calendar_update",{connectionId:"personal",eventId:"event-one",scope:"all",allDay:true,operationId:"type-only"},context),/invalid_google_write/);
});
