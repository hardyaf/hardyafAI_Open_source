import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {ConnectionsService} from '../src/connections/service.ts';
import {ConnectionsError,presets} from '../src/connections/contracts.ts';
import type {ConnectionRecord,GoogleAuthorization,GoogleProvider} from '../src/connections/contracts.ts';
import {createGoogleProvider} from '../src/connections/google.ts';
import {googleWriteInput} from '../src/domains/google/write-input.ts';
import {executeConnectedCalendar} from '../src/domains/google/connected-tools.ts';
import type {NativeDomainContext} from '../src/domains/native-contracts.ts';
import type {ConnectedGooglePort} from '../src/domains/google/connections-port.ts';

test('signed Calendar tool changes either endpoint in place using the selected event revision',async()=>{
 const originalFetch=globalThis.fetch;
 const provider=await createGoogleProvider();
 const timed={start:{dateTime:'2026-12-15T15:00:00-05:00',timeZone:'America/New_York'},end:{dateTime:'2026-12-15T18:00:00-05:00',timeZone:'America/New_York'}};
 const dates={start:{date:'2026-12-15'},end:{date:'2026-12-18'}};
 let prior:any=timed, patch:any, requests:string[]=[],etag:string|undefined='"r1"',conflict=false;
 const port={write:async(_connection:string,_tool:string,input:Record<string,unknown>)=>{
  return provider.write!('fixture','calendar.update',{...input,operationId:'calendar-partial-fixture'},{from:'owner@example.invalid',operationKey:'a'.repeat(64)});
 }} as unknown as ConnectedGooglePort;
 const edit=(fields:Record<string,unknown>)=>executeConnectedCalendar(port,'household_calendar_update',
  {connectionId:'fixture',eventId:'meet',scope:'single',operationId:'calendar-partial-fixture',...fields},
  {ownerAutonomy:true,authorizedAttendees:[]} as unknown as NativeDomainContext,'America/New_York');
 globalThis.fetch=async(url,options)=>{
  const parsed=new URL(String(url));
  assert.equal(parsed.pathname,'/calendar/v3/calendars/primary/events/meet');
  requests.push(String(options?.method));
  if(options?.method==='GET')return Response.json({id:'meet',etag,...prior});
  assert.equal(options?.method,'PATCH');
  assert.equal((options.headers as any)['if-match'],etag);
  patch=JSON.parse(String(options.body));
  if(conflict)return Response.json({error:{code:412}},{status:412});
  return Response.json({id:'meet',...prior,...patch});
 };
 try{
  for(const [field,value] of [['end','2026-12-15T19:30:00-05:00'],['start','2026-12-15T14:30:00-05:00']]){
   requests=[];await edit({[field]:value});assert.deepEqual(requests,['GET','PATCH']);
   assert.deepEqual(patch,{[field]:{dateTime:value,timeZone:'America/New_York'}});
  }
  requests=[];await assert.rejects(edit({end:'2026-12-15T14:00:00-05:00'}),{code:'calendar_end_must_follow_start'});assert.deepEqual(requests,['GET']);
  requests=[];await assert.rejects(edit({expectedEtag:'"old"',end:timed.end.dateTime}),{code:'google_revision_conflict'});assert.deepEqual(requests,['GET']);
  conflict=true;requests=[];await assert.rejects(edit({end:timed.end.dateTime}),{code:'google_revision_conflict'});assert.deepEqual(requests,['GET','PATCH']);conflict=false;
  etag=undefined;requests=[];await assert.rejects(edit({end:timed.end.dateTime}),{code:'calendar_event_revision_required'});assert.deepEqual(requests,['GET']);etag='"r2"';
  prior=dates;await edit({end:'2026-12-19',allDay:true});assert.deepEqual(patch,{end:{date:'2026-12-19'}});
  requests=[];await assert.rejects(edit({end:timed.end.dateTime}),{code:'calendar_time_type_change_requires_both_endpoints'});assert.deepEqual(requests,['GET']);
  for(const times of [{start:timed.start.dateTime},{end:timed.end.dateTime}])
   assert.throws(()=>googleWriteInput('calendar.create',{operationId:'calendar-create-test',summary:'Meet',...times}),{code:'invalid_google_write'});
 }finally{globalThis.fetch=originalFetch;}
});

for(const [operation,input,method,path,reply] of [
 ['gmail.draft.save',{draftId:'draft_a',subject:'Updated draft'},'PUT','/drafts/draft_a',{id:'draft_a',message:{id:'message_a'}}],
 ['gmail.filter.create',{criteria:{query:'from:example.org'},action:{removeLabelIds:['INBOX']}},'POST','/settings/filters',{id:'filter_a'}],
 ['gmail.filter.delete',{filterId:'filter_a'},'DELETE','/settings/filters/filter_a',null],
 ['gmail.draft.delete',{draftId:'draft_a'},'DELETE','/drafts/draft_a',null],
 ['gmail.label.save',{name:'Fixture label'},'POST','/labels',{id:'Label_a',name:'Fixture label'}],
 ['gmail.label.save',{labelId:'Label_a',name:'Renamed'},'PATCH','/labels/Label_a',{id:'Label_a',name:'Renamed'}],
 ['gmail.label.delete',{labelId:'Label_a'},'DELETE','/labels/Label_a',null],
 ['gmail.trash',{resourceId:'thread_a',kind:'thread'},'POST','/threads/thread_a/trash',{id:'thread_a'}],
 ['gmail.trash',{resourceId:'message_a',restore:true},'POST','/messages/message_a/untrash',{id:'message_a'}],
] as const)test('fixed provider route and committed receipt: '+operation+' '+path,async()=>{
 const provider=await createGoogleProvider(),prior=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,options)=>{calls++;assert.equal(new URL(String(url)).origin,'https://gmail.googleapis.com');assert.ok(new URL(String(url)).pathname.endsWith(path));assert.equal(options?.method,method);return reply?new Response(JSON.stringify(reply)):new Response(null,{status:204});};
 try{const result:any=await provider.write!('synthetic-token',operation,{...input,operationId:'route-fixture-001'},{from:'owner@example.invalid',operationKey:'a'.repeat(64)});assert.equal(result.state,'committed');assert.equal(calls,1);}finally{globalThis.fetch=prior;}
});

test('recurring Calendar edits select one occurrence and preserve its current revision',async()=>{
 const provider=await createGoogleProvider(),prior=globalThis.fetch,calls:Array<{url:URL;method:string}>=[];
 globalThis.fetch=async(url,options)=>{const u=new URL(String(url));calls.push({url:u,method:String(options?.method)});
  if(calls.length===1)return new Response(JSON.stringify({id:'series_a',recurrence:['RRULE:FREQ=WEEKLY']}));
  if(calls.length===2){assert.equal(u.searchParams.get('originalStart'),'2026-12-01T12:00:00Z');return new Response(JSON.stringify({items:[{id:'instance_a',etag:'"revision-a"',originalStartTime:{dateTime:'2026-12-01T12:00:00Z'}}]}));}
  assert.ok(u.pathname.endsWith('/instance_a'));assert.equal((options?.headers as any)['if-match'],'"revision-a"');return new Response(JSON.stringify({id:'instance_a',summary:'Changed occurrence'}));
 };
 try{const result:any=await provider.write!('synthetic-token','calendar.update',{operationId:'calendar-instance-001',eventId:'series_a',scope:'single',originalStart:'2026-12-01T12:00:00Z',summary:'Changed occurrence'},{from:'owner@example.invalid',operationKey:'a'.repeat(64)});assert.equal(result.result.event.id,'instance_a');assert.deepEqual(calls.map(x=>x.method),['GET','GET','PATCH']);}finally{globalThis.fetch=prior;}
});

test('invalid all-day intervals are rejected before provider access',()=>{
 assert.throws(()=>googleWriteInput('calendar.create',{operationId:'invalid-date-001',summary:'Fixture',allDay:true,start:'2026-02-30',end:'2026-03-03'}));
});

function fixture(preset='gmail_read'){
 const now='2026-11-27T00:00:00Z',records=new Map<string,ConnectionRecord>(),values=new Map<string,string>(),calls={read:0,write:0,vault:0,refresh:0,exchange:0};let authorization:GoogleAuthorization|undefined,exchangeFailure:Error|undefined;let replacements=0,replaceFailure:Error|undefined;
 const client:ConnectionRecord={id:'client-fixture',ownerProfileId:'alex',label:'Client',kind:'google_client',scopes:[],secretId:'client-secret',status:'connected',createdAt:now,updatedAt:now};
 const account:ConnectionRecord={id:'connection-fixture',ownerProfileId:'alex',label:'Fixture Google',kind:'google',account:'owner@example.invalid',accountId:'fixture-account',preset:"google_account",scopes:presets[preset as keyof typeof presets],secretId:'account-secret',status:'connected',createdAt:now,updatedAt:now};
 records.set(client.id,client);records.set(account.id,account);
 values.set('client-secret',JSON.stringify({clientId:'fixture.apps.googleusercontent.com',clientSecret:'fixture-client-secret',redirectUri:'http://localhost:8787/oauth2/callback'}));
 values.set('account-secret',JSON.stringify({type:'google_oauth_v1',email:account.account,accountId:account.accountId,clientId:'fixture.apps.googleusercontent.com',clientSecretId:'client-secret',refreshToken:'fixture-refresh'}));
 const store={removeDisconnected:(owner:string,id:string)=>store.get(owner,id)?.status==="disconnected" && records.delete(id),list:(owner:string)=>[...records.values()].filter(x=>x.ownerProfileId===owner),get:(owner:string,id:string)=>{const r=records.get(id);return r?.ownerProfileId===owner?r:undefined;},save:(r:ConnectionRecord)=>{records.set(r.id,{...r});}};
 const provider:GoogleProvider={authorizationUrl:async value=>{authorization=value;return 'https://accounts.google.com/o/oauth2/auth?state='+value.state;},exchange:async()=>{calls.exchange++;if(exchangeFailure)throw exchangeFailure;return {email:account.account!,accountId:account.accountId!,refreshToken:'new-fixture-refresh',scopes:[...authorization!.scopes]};},refresh:async()=>{calls.refresh++;return {accessToken:'fixture-access'};},revoke:async()=>{},read:async()=>{calls.read++;return {id:'fixture-message'};},write:async(_token,_op,_input,context)=>{calls.write++;assert.equal(context.from,account.account);assert.match(context.operationKey,/^[a-f0-9]{64}$/);return {state:'committed',id:'written-fixture'};}};
 const service=new ConnectionsService({store,google:provider,securityReady:()=>true,vault:{configured:async()=>true,bootstrap:async()=>{},read:async id=>{calls.vault++;return values.get(id)!;},put:async(key,value)=>{const secretId=records.get(key)?.secretId||key+'-secret';if(values.has(secretId)&&values.get(secretId)!==value)throw new ConnectionsError('connection_operation_conflict',409);values.set(secretId,value);return {secretId,revision:'fixture'};},replace:async(id,prior,value)=>{replacements++;if(replaceFailure){const e=replaceFailure;replaceFailure=undefined;if((e as any).outcome==='unknown')values.set(id,value);throw e;}assert.ok(values.get(id)===prior||values.get(id)===value);values.set(id,value);return {secretId:id,revision:'fixture-rotate'};}}});
 const current=()=>{},send={operationId:'send-fixture-001',to:['target@example.invalid'],subject:'Fixture',text:'Synthetic only'};
 return {replacements:()=>replacements,failReplace:(error:Error)=>replaceFailure=error,service,records,values,calls,current,send,account,getAuthorization:()=>authorization!,failExchange:(error:Error)=>exchangeFailure=error};
}
test('scope hints describe consent while the provider decides which writes succeed',async()=>{
 assert.ok(presets.gmail_manage.includes('https://www.googleapis.com/auth/gmail.modify'));assert.ok(presets.calendar_manage.includes('https://www.googleapis.com/auth/calendar.events'));
 const f=fixture();
 await f.service.writeGoogle('alex',f.account.id,'gmail.modify',{operationId:'read-only-fixture',messageIds:['one'],removeLabelIds:['INBOX']},f.current);
 await assert.rejects(()=>f.service.writeGoogle('alex',f.account.id,'gmail.send',f.send,f.current),{code:'connection_operation_not_allowed'});assert.deepEqual(f.calls,{read:0,write:1,vault:2,refresh:1,exchange:0});
 await f.service.readGoogle('alex',f.account.id,'gmail.get',{messageId:'fixture-message'},f.current);assert.equal(f.calls.read,1);assert.equal(f.calls.write,1);
 await assert.rejects(()=>f.service.writeGoogle('other',f.account.id,'gmail.send',f.send,f.current));assert.equal(f.calls.write,1);
});
test('consent upgrades the same working connection and preserves Calendar reads',async()=>{
 const f=fixture('calendar_read'),started=await f.service.startGoogle('alex',{operationId:'upgrade-fixture-001',connectionId:f.account.id,label:f.account.label,expectedEmail:f.account.account,preset:'calendar_manage'},f.current);
 assert.equal(f.records.get(f.account.id)!.preset,'google_account');assert.equal((await f.service.snapshot('alex')).connections[0].access,'read');
 await f.service.readGoogle('alex',f.account.id,'calendar.get',{eventId:'fixture-message'},f.current);assert.equal(f.calls.read,1);
 const result=await f.service.completeGoogle('alex',{flowId:started.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+f.getAuthorization().state+'&code=fixture-code'},f.current);
 assert.equal(f.replacements(),1);assert.equal(result.connection.id,f.account.id);assert.equal(Object.values(result.connection.permissions!).includes('write'),true);assert.equal([...f.records.values()].filter(x=>x.kind==='google').length,1);
 await f.service.writeGoogle('alex',f.account.id,'calendar.create',{operationId:'calendar-write-001',summary:'Test',start:'2026-12-01T12:00:00Z',end:'2026-12-01T13:00:00Z'},f.current);assert.equal(f.calls.write,1);
 assert.doesNotMatch(JSON.stringify(result),/fixture-refresh|client-secret|account-secret|secretId/);
});
test('a failed consent leaves the prior read connection usable',async()=>{
 const f=fixture('calendar_read'),started=await f.service.startGoogle('alex',{operationId:'upgrade-fixture-002',connectionId:f.account.id,label:f.account.label,expectedEmail:f.account.account,preset:'calendar_manage'},f.current);
 f.failExchange(new ConnectionsError('google_consent_denied',403));await assert.rejects(()=>f.service.completeGoogle('alex',{flowId:started.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+f.getAuthorization().state+'&code=fixture-code'},f.current));
 assert.equal(f.records.get(f.account.id)!.preset,'google_account');await f.service.readGoogle('alex',f.account.id,'calendar.get',{eventId:'fixture-message'},f.current);assert.equal(f.calls.read,1);
});
for(const preset of ['gmail_organize','calendar_manage','household_calendar_manage'])test('Google receives a valid credential even with stale local metadata for '+preset,async()=>{
 const f=fixture(preset);
 f.records.set(f.account.id,{...f.account,scopes:[]});
 const gmail=preset==='gmail_organize';
 await f.service.writeGoogle('alex',f.account.id,gmail?'gmail.modify':'calendar.create',gmail?
   {operationId:'fixture-file-001',messageIds:['one'],removeLabelIds:['INBOX']}:
   {operationId:'calendar-fixture-001',summary:'Fixture',start:'2026-12-01T12:00:00Z',end:'2026-12-01T13:00:00Z'},f.current);
 assert.equal(f.calls.write,1);
});
test('a changed connection invalidates an older outstanding permission flow before code exchange',async()=>{
 const f=fixture('calendar_manage'),started=await f.service.startGoogle('alex',{operationId:'upgrade-fixture-003',connectionId:f.account.id,label:f.account.label,expectedEmail:f.account.account,preset:'calendar_manage'},f.current);
 await f.service.startGoogle('alex',{operationId:'rename-fixture-002',connectionId:f.account.id,label:'Edited',expectedEmail:f.account.account,permissions:{gmail:'off',calendar:'off'}},f.current);
 await assert.rejects(()=>f.service.completeGoogle('alex',{flowId:started.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+f.getAuthorization().state+'&code=fixture-code'},f.current),{code:'google_connection_changed'});assert.equal(f.calls.exchange,0);
});
test('malformed writes cannot choose credentials, sender, URL or host attachments',async()=>{
 const f=fixture('gmail_organize');
 for(const patch of [{from:'other@example.invalid'},{url:'http://localhost/private'},{accessToken:'forged'},{subject:'Subject\r\nBcc: attacker@example.invalid'},{attachments:[{filename:'x',path:'/var/lib/private'}]}]){
  await assert.rejects(()=>f.service.writeGoogle('alex',f.account.id,'gmail.draft.save',{...f.send,...patch},f.current));
 }
 assert.equal(f.calls.vault,0);assert.equal(f.calls.write,0);
});
const context={from:'owner@example.invalid',operationKey:'a'.repeat(64)};
test('MIME composition preserves Unicode, Bcc and attachment bytes without SMTP or file access',async()=>{
 const provider=await createGoogleProvider(),previous=globalThis.fetch,bytes=Buffer.from([0,1,2,254,255]);let raw=Buffer.alloc(0),calls=0;
 globalThis.fetch=async(url,options)=>{calls++;assert.equal(String(url),'https://gmail.googleapis.com/gmail/v1/users/me/drafts');assert.equal(options?.method,'POST');assert.equal((options?.headers as any).authorization,'Bearer fixture-access');raw=Buffer.from(JSON.parse(String(options?.body)).message.raw,'base64url');return new Response(JSON.stringify({id:'draft',message:{id:'message',threadId:'thread'}}));};
 try{
  const result=await provider.write!('fixture-access','gmail.draft.save',{operationId:'draft-fixture-004',to:['target@example.invalid'],bcc:['private@example.invalid'],subject:'Résumé 🚀',text:'Hello café',attachments:[{filename:'data.bin',mimeType:'application/octet-stream',data:bytes.toString('base64url')}]},context) as any;
  const script="import sys,email,json,hashlib\nfrom email import policy\nm=email.message_from_bytes(sys.stdin.buffer.read(),policy=policy.default)\na=list(m.iter_attachments())\nprint(json.dumps({'subject':str(m['Subject']),'from':str(m['From']),'bcc':str(m['Bcc']),'body':m.get_body(preferencelist=('plain',)).get_content().strip(),'attachment':hashlib.sha256(a[0].get_payload(decode=True)).hexdigest()}))";
  const parsed=JSON.parse(execFileSync('/usr/bin/python3',['-c',script],{input:raw,encoding:'utf8'}));assert.equal(parsed.subject,'Résumé 🚀');assert.equal(parsed.from,context.from);assert.equal(parsed.bcc,'private@example.invalid');assert.equal(parsed.body,'Hello café');assert.equal(parsed.attachment,createHash('sha256').update(bytes).digest('hex'));assert.equal(calls,1);assert.equal(result.state,'committed');assert.match(result.result.reconciliationQuery,/rfc822msgid/);
 }finally{globalThis.fetch=previous;}
});
test('mutation transport distinguishes rejection from uncertain network/provider effects and never retries',async()=>{
 const provider=await createGoogleProvider(),previous=globalThis.fetch;let calls=0;const input={operationId:'trash-fixture-001',resourceId:'message',kind:'message'};
 try{
  globalThis.fetch=async()=>{calls++;throw Error('fixture-provider-token-do-not-leak');};await assert.rejects(()=>provider.write!('fixture-access','gmail.trash',input,context),(error:any)=>error.outcome==='unknown'&&!String(error).includes('do-not-leak'));assert.equal(calls,1);
  globalThis.fetch=async()=>{calls++;return new Response('{}',{status:403});};await assert.rejects(()=>provider.write!('fixture-access','gmail.trash',input,context),(error:any)=>error.outcome==='not_sent');assert.equal(calls,2);
  globalThis.fetch=async()=>{calls++;return new Response('{}',{status:500});};await assert.rejects(()=>provider.write!('fixture-access','gmail.trash',input,context),(error:any)=>error.outcome==='unknown');assert.equal(calls,3);
 }finally{globalThis.fetch=previous;}
});
test('connected calendar creation uses deterministic identity, actual account/calendar and event fields',async()=>{
 const provider=await createGoogleProvider(),previous=globalThis.fetch;let posted:any;
 globalThis.fetch=async(url,options)=>{assert.match(String(url),/\/calendars\/shared%40group\.calendar\.google\.com\/events\?sendUpdates=all$/);posted=JSON.parse(String(options?.body));return new Response(JSON.stringify(posted));};
 try{const result=await provider.write!('fixture-access','calendar.create',{operationId:'calendar-fixture-002',calendarId:'shared@group.calendar.google.com',summary:'Synthetic only',start:'2026-12-01T12:00:00Z',end:'2026-12-01T13:00:00Z',timeZone:'Etc/UTC',attendees:['target@example.invalid']},context) as any;assert.equal(result.state,'committed');assert.equal(posted.id,'h'+context.operationKey);assert.equal(posted.extendedProperties.private.hardyOperation,context.operationKey);assert.equal(posted.start.dateTime,'2026-12-01T12:00:00Z');}finally{globalThis.fetch=previous;}
});
test('calendar edits use the actual revision and reject concurrent changes before claiming success',async()=>{
 const provider=await createGoogleProvider(),previous=globalThis.fetch;let calls=0;
 globalThis.fetch=async(_url,options)=>{calls++;if(options?.method==='GET')return new Response(JSON.stringify({id:'event',etag:'"revision-1"',summary:'Before'}));assert.equal((options?.headers as any)['if-match'],'"revision-1"');return new Response('{}',{status:412});};
 try{await assert.rejects(()=>provider.write!('fixture-access','calendar.update',{operationId:'calendar-fixture-003',eventId:'event',scope:'all',summary:'After'},context),(error:any)=>error.code==='google_revision_conflict'&&error.outcome==='not_sent');assert.equal(calls,2);}finally{globalThis.fetch=previous;}
});
test('batch mailbox changes encode exact IDs and label sets, with the provider’s 1000-message boundary',()=>{
 const input=googleWriteInput('gmail.modify',{operationId:'labels-fixture-001',messageIds:['a','b','a'],removeLabelIds:['UNREAD','INBOX']});assert.deepEqual(input.messageIds,['a','b']);assert.deepEqual(input.removeLabelIds,['UNREAD','INBOX']);
 assert.throws(()=>googleWriteInput('gmail.modify',{operationId:'labels-fixture-002',messageIds:Array.from({length:1001},(_,i)=>String(i)),addLabelIds:['STARRED']}));
});


test('OAuth upgrade retries a lost replacement receipt without another code exchange or token overwrite',async()=>{
 const f=fixture('calendar_read'),started=await f.service.startGoogle('alex',{operationId:'upgrade-retry-001',connectionId:f.account.id,label:f.account.label,expectedEmail:f.account.account,preset:'calendar_manage'},f.current);
 const body={flowId:started.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+f.getAuthorization().state+'&code=fixture-code'};
 f.failReplace(new ConnectionsError('credential_vault_outcome_unknown',503,'unknown'));
 await assert.rejects(()=>f.service.completeGoogle('alex',body,f.current),/outcome_unknown/);assert.equal(f.records.get(f.account.id)!.status,'unknown');
 const result=await f.service.completeGoogle('alex',body,f.current);assert.equal(Object.values(result.connection.permissions!).includes('write'),true);assert.equal(f.calls.exchange,1);assert.equal(f.replacements(),2);
});

test('a known replacement conflict keeps the working grant and a later edit invalidates its saved flow',async()=>{
 const f=fixture('calendar_manage'),started=await f.service.startGoogle('alex',{operationId:'upgrade-conflict-001',connectionId:f.account.id,label:f.account.label,expectedEmail:f.account.account,preset:'calendar_manage'},f.current);
 const body={flowId:started.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+f.getAuthorization().state+'&code=fixture-code'},original=f.values.get('account-secret');
 f.failReplace(new ConnectionsError('connection_operation_conflict',409));await assert.rejects(()=>f.service.completeGoogle('alex',body,f.current),/operation_conflict/);
 assert.equal(f.records.get(f.account.id)!.status,'connected');assert.equal(f.values.get('account-secret'),original);
 await f.service.startGoogle('alex',{operationId:'rename-fixture-001',connectionId:f.account.id,label:'Edited',expectedEmail:f.account.account,permissions:{gmail:'off',calendar:'off'}},f.current);
 await assert.rejects(()=>f.service.completeGoogle('alex',body,f.current),/google_connection_changed/);assert.equal(f.replacements(),1);assert.equal(f.records.get(f.account.id)!.preset,'google_account');
});

test('Household Calendar notifications check the resolved series guests before changing it',async()=>{
 const provider=await createGoogleProvider(),prior=globalThis.fetch;
 const calls:Array<{url:URL;method:string}>=[],recipient='allowed@example.invalid',other='other@example.invalid';
 let allowedSeries=false;
 globalThis.fetch=async(url,options)=>{
  const u=new URL(String(url)),method=String(options?.method);calls.push({url:u,method});
  assert.match(u.pathname,/\/calendars\/family%40example\.invalid\/events\//);
  if(u.pathname.endsWith('/occurrence'))return new Response(JSON.stringify({id:'occurrence',recurringEventId:'series',attendees:[{email:recipient}]}));
  if(method==='GET')return new Response(JSON.stringify({id:'series',etag:'"fixture-series"',attendees:[{email:allowedSeries?recipient:other}]}));
  assert.equal(u.searchParams.get('sendUpdates'),'all');assert.equal((options?.headers as any)['if-match'],'"fixture-series"');
  return new Response(JSON.stringify({id:'series'}));
 };
 const input={operationId:'fixture-shared-notify',eventId:'occurrence',calendarId:'family@example.invalid',scope:'all',summary:'Synthetic change',notifyAttendees:true};
 const actor={from:'fixture@example.invalid',operationKey:'b'.repeat(64),calendarAttendeeAllowlist:[recipient]};
 try{
  await assert.rejects(provider.write!('synthetic-token','calendar.update',input,actor),{code:'attendee_not_authorized',outcome:'not_sent'});
  assert.deepEqual(calls.map(c=>c.method),['GET','GET']);
  allowedSeries=true;calls.length=0;
  const result=await provider.write!('synthetic-token','calendar.update',input,actor) as any;
  assert.equal(result.state,'committed');assert.deepEqual(calls.map(c=>c.method),['GET','GET','PATCH']);
 }finally{globalThis.fetch=prior;}
});

test('additional Gmail consent keeps the same account and the no-send contract',async()=>{
 const f=fixture('gmail_manage');
 const args={operationId:'archive-inbox-fixture',messageIds:['one'],removeLabelIds:['INBOX']};
 await f.service.writeGoogle('alex',f.account.id,'gmail.modify',args,f.current);
 const flow=await f.service.startGoogle('alex',{operationId:'upgrade-inbox-fixture',label:f.account.label,connectionId:f.account.id,expectedEmail:f.account.account,preset:'gmail_manage'},f.current);
 assert.deepEqual(f.getAuthorization().scopes,presets.gmail_organize);
 const result=await f.service.completeGoogle('alex',{flowId:flow.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+f.getAuthorization().state+'&code=fixture-code'},f.current);
 assert.equal(result.connection.id,f.account.id);assert.equal(Object.values(result.connection.permissions!).includes('write'),true);
 const before={...f.calls};
 for(const operation of ['gmail.send','gmail.draft.send','gmail.settings.updateVacation','gmail.forward'] as const){
  await assert.rejects(()=>f.service.writeGoogle('alex',f.account.id,operation as any,args,f.current),{code:'connection_operation_not_allowed'});
 }
 await assert.rejects(()=>f.service.writeGoogle('alex',f.account.id,'gmail.filter.create',{operationId:'forward-fixture',criteria:{},action:{forward:'x@example.org',removeLabelIds:['INBOX']}},f.current));
 assert.deepEqual(f.calls,before);
 await f.service.writeGoogle('alex',f.account.id,'gmail.modify',args,f.current);
 assert.equal(f.calls.write,2);
});

test('Gmail inspection uses fixed read endpoints and identifies an expired history cursor',async()=>{
 const provider=await createGoogleProvider(),before=globalThis.fetch;
 const paths:string[]=[];
 globalThis.fetch=async(url,options)=>{assert.equal(options?.method,'GET');paths.push(new URL(String(url)).pathname+new URL(String(url)).search);return new Response('{}');};
 try {
  await provider.read('fixture','gmail.profile',{});
  await provider.read('fixture','gmail.history',{startHistoryId:'12',limit:20,pageToken:'cursor'});
  await provider.read('fixture','gmail.thread',{threadId:'one'});
  await provider.read('fixture','gmail.filters.list',{});
  await provider.read('fixture','gmail.labels.list',{});
  assert.deepEqual(paths.map(p=>p.replace('/gmail/v1/users/me/','')),['profile','history?startHistoryId=12&maxResults=20&pageToken=cursor','threads/one?format=minimal','settings/filters','labels']);
  globalThis.fetch=async()=>new Response('{}',{status:404});
  await assert.rejects(()=>provider.read('fixture','gmail.history',{startHistoryId:'12'}),{code:'gmail_history_cursor_expired'});
 }finally{globalThis.fetch=before;}
});
test('the provider adapter itself has no outbound route even with an organizer token',async()=>{
 const provider=await createGoogleProvider(),before=globalThis.fetch;
 let calls=0;globalThis.fetch=async()=>{calls++;throw Error('unexpected network');};
 try {
  for(const op of ['gmail.send','gmail.draft.send','gmail.settings.updateVacation','gmail.forward']){
   await assert.rejects(()=>provider.write!('fixture',op as any,{operationId:'blocked-provider'},context));
  }
  await assert.rejects(()=>provider.write!('fixture','gmail.filter.create',{operationId:'blocked-filter',criteria:{},action:{forward:'outside@example.org'}},context));
  assert.equal(calls,0);
 }finally{globalThis.fetch=before;}
});

test('Gmail label styling accepts only complete provider palette pairs before credentials or HTTP',async()=>{
 const fixtureOwner=fixture('gmail_organize');
 const input={operationId:'cleanup-label-001',name:'Cleanup-2026-12'};
 for (const color of [{backgroundColor:'#9e9e9e',textColor:'#ffffff'},{backgroundColor:'#999999'},{}]) {
  await assert.rejects(()=>fixtureOwner.service.writeGoogle('alex',fixtureOwner.account.id,'gmail.label.save',{...input,color},fixtureOwner.current),{code:'gmail_label_color_unsupported'});
 }
 assert.equal(fixtureOwner.calls.vault,0);assert.equal(fixtureOwner.calls.write,0);
 assert.deepEqual(googleWriteInput('gmail.label.save',{...input,color:{backgroundColor:'#999999',textColor:'#FFFFFF'}}).color,{backgroundColor:'#999999',textColor:'#ffffff'});
 const before=globalThis.fetch;
 try{
  const provider=await createGoogleProvider();
  globalThis.fetch=async(url,options)=>{
   assert.equal(String(url),'https://gmail.googleapis.com/gmail/v1/users/me/labels');
   assert.deepEqual(JSON.parse(String(options?.body)),{name:'Cleanup-2026-12'});
   return new Response(JSON.stringify({id:'Label_123',name:input.name}));
  };
  const saved=await provider.write!('fixture','gmail.label.save',input,context) as any;
  assert.equal(saved.result.id,'Label_123');
  for (const [status,code] of [[400,'google_write_invalid_request'],[403,'google_write_not_authorized'],[429,'google_write_rate_limited']] as const) {
   globalThis.fetch=async()=>new Response('provider private text',{status});
   await assert.rejects(()=>provider.write!('fixture','gmail.label.save',input,context),{code,outcome:'not_sent'});
  }
 }finally{globalThis.fetch=before;}
});
