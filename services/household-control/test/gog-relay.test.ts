import assert from "node:assert/strict";
import test from "node:test";
import {gogTarget} from "../src/connections/gog-relay.ts";
import type {GogRequest} from "../src/domain-runtime/gog-runner.ts";

const base:GogRequest={host:"gmail.googleapis.com",path:"/gmail/v1/users/me/labels",body:"",method:"GET",contentType:""};
const mail={service:"gmail",account:"test@example.invalid",ownerProfileId:"alex",target:"mailbox"};
const calendar={service:"calendar",account:mail.account,ownerProfileId:"alex",target:"test@example.invalid"};
test("gog uses the selected Google resource and supports an authorized mailbox organization request",()=>{
  assert.equal(gogTarget(base,mail,"alex").hostname,base.host);
  const request={...base,method:"POST",path:"/gmail/v1/users/me/messages/batchModify",body:Buffer.from('{"ids":["fixture"],"removeLabelIds":["INBOX"]}').toString("base64")};
  assert.equal(gogTarget(request,mail,"alex").pathname,request.path);
  for(const path of ["/gmail/v1/users/me/messages/send","/gmail/v1/users/me/drafts/send"]){
    assert.throws(()=>gogTarget({...request,path},mail,"alex"),/destination_not_allowed/);
  }
});
test("gog cannot use a different account, cross product or send via a shared calendar",()=>{
  assert.throws(()=>gogTarget({...base,host:"example.invalid"},mail,"alex"));
  assert.throws(()=>gogTarget({...base,path:"/gmail/v1/users/other@example.invalid/labels"},mail,"alex"));
  const event={...base,host:"www.googleapis.com",path:"/calendar/v3/calendars/test%40example.invalid/events",method:"POST"};
  assert.equal(gogTarget(event,calendar,"natasha").hostname,event.host);
  assert.equal(gogTarget({...event,path:"/calendar/v3/calendars/primary/events"},calendar,"natasha").pathname,"/calendar/v3/calendars/test%40example.invalid/events");
  assert.throws(()=>gogTarget({...event,path:event.path.replace("test%40","another%40")},calendar,"natasha"));
  const metadata={...event,method:"GET",path:"/calendar/v3/users/me/calendarList/primary"};
  assert.equal(gogTarget(metadata,calendar,"natasha").pathname,"/calendar/v3/users/me/calendarList/test%40example.invalid");
  assert.throws(()=>gogTarget({...metadata,path:metadata.path.replace("primary","other")},calendar,"natasha"));
  assert.throws(()=>gogTarget({...event,body:Buffer.from('{"attendees":[{"email":"other@example.invalid"}]}').toString("base64")},calendar,"natasha"));
});
