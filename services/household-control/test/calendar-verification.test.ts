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

test("all-day cron and app writes accept verified local midnight without shifting civil dates",async()=>{
  const sent:any[]=[];
  const domain=new GoogleDomain({timeZone:"America/New_York"},{runJson:async()=>{throw Error("unexpected");}},
    {write:async(_id:string,_tool:string,args:any)=>{sent.push(args);return {state:"committed"};}} as any);
  const args={connectionId:"family",operationId:"calendar-fixture",summary:"Journal",allDay:true,
    start:"2026-12-15T00:00:00-05:00",end:"2026-12-16T00:00:00-05:00"};
  for(const sessionKey of ["agent:main:cron:fixture","agent:main:app:fixture"]){
    const context:any={sessionKey,audience:"household",requesterStores:true,assertCurrent(){}};
    await domain.execute("household_calendar_create",args,context);
    await domain.execute("household_calendar_create",{...args,start:"2026-12-15",end:"2026-12-16"},context);
    assert.deepEqual(sent.at(-1),sent.at(-2));
    assert.equal(sent.at(-1).end,"2026-12-16");
    await domain.execute("household_calendar_update",{...args,eventId:"event-one",scope:"all",
      start:"2026-03-08T00:00:00.000-05:00",end:"2026-03-09T00:00:00-04:00"},context);
    assert.equal(sent.at(-1).start,"2026-03-08");assert.equal(sent.at(-1).end,"2026-03-09");
    for(const start of ["2026-12-15T01:00:00-05:00","2026-12-15T00:00:00.001-05:00","bad",null])
      await assert.rejects(domain.execute("household_calendar_create",{...args,start},context),/invalid_all_day_boundary/);
    await assert.rejects(domain.execute("household_calendar_create",{...args,start:"2026-12-15T00:00:00Z"},context),/datetime_timezone_mismatch/);
    await assert.rejects(domain.execute("household_calendar_create",{...args,end:args.start},context),/calendar_end_must_follow_start/);
  }
  assert.equal(sent.length,6);
});
