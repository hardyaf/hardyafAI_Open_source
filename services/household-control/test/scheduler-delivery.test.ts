import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {HouseholdDatabase} from '../src/database.ts';
import {AppNotifications} from '../src/app-notifications.ts';
import {NativeAdmission} from '../src/domain-runtime/native-admission.ts';
import {ArtifactStore} from '../src/platform/artifacts.ts';
import {scheduleDeliverySessionKey} from '../src/domains/scheduling/delivery-session.ts';
import {ScheduleDomain} from '../src/domains/scheduling/index.ts';
import {appDeliveryId} from '../../../plugins/household-domains/native-app-channel.mjs';

test('app delivery cursors survive retries and expose only visible conversations',()=>{
 const db=new HouseholdDatabase(':memory:');try{
  const alex=db.getProfile('alex')!,natasha=db.getProfile('natasha')!;
  for(const [id,owner,audience] of [['a','alex','private'],['n','natasha','private'],['s','alex','household']])db.insertConversation({id,ownerProfileId:owner,agentId:owner==='alex'?'main':'natasha',sessionKey:'fixture:'+id,title:id,presetId:null,audience,updatedAt:new Date().toISOString()} as any);
  const inbox=new AppNotifications(db);assert.equal(inbox.list(alex,null).cursor,0);
  inbox.record('delivery-a','a','native-a','Private bill reminder');inbox.record('delivery-a','a','native-a','Private bill reminder');
  inbox.record('delivery-n','n','native-n','Other private reminder');inbox.record('delivery-s','s','native-s','Shared reminder');
  assert.deepEqual(inbox.list(alex,0).notifications.map(x=>x.id),['delivery-a','delivery-s']);
  assert.deepEqual(inbox.list(natasha,0).notifications.map(x=>x.id),['delivery-n','delivery-s']);
  const first=inbox.list(alex,0,1);assert.equal(first.hasMore,true);assert.equal(inbox.list(alex,first.cursor).notifications.length,1);
  assert.equal(inbox.list(alex,inbox.list(alex,0).cursor).notifications.length,0);
  assert.throws(()=>inbox.record('delivery-a','n','native-a','Wrong conversation'),/conflict/);
 }finally{db.close();}
});
test('app routes preserve job owner and audience while private owner scheduled work includes workshop tools',async()=>{
 const db=new HouseholdDatabase(':memory:');try{
  db.setProfileStatus('alex','available','Fixture');
  const origin={id:'conv-origin',ownerProfileId:'alex',agentId:'main',sessionKey:'hardy-home:origin',title:'Owner',presetId:null,audience:'private',updatedAt:new Date().toISOString()} as const;db.insertConversation(origin);
  const grant={enabled:true,domains:['schedule'],scopes:['personal','household'],sharedDomains:['schedule'],contactEditing:false,allowedAttendees:[],projectCodes:[],canManageProjects:false,canReviewReceipts:false};
  const options:any={schedulingEnabled:true,workshopOwnerProfileId:'alex',scheduledToolNames:['exec','read'],profileGrants:{alex:grant},queuedNoticePolicy:'finish_accepted'};
  const admission=new NativeAdmission(db,{} as any,[],new ArtifactStore({root:'/unused'}),options);
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex').slice(0,20);
  const declarationKey='household:'+hash('alex')+':'+hash(origin.id)+':'+hash('create');
  const sessionKey=scheduleDeliverySessionKey('main',declarationKey);
  const job={agentId:'main',owner:{agentId:'main',sessionKey:origin.sessionKey},declarationKey,sessionKey,sessionTarget:'isolated',description:'Household task; audience=personal',payload:{kind:'agentTurn'},delivery:{mode:'announce',channel:'hardy-home',to:origin.id,accountId:'alex'}};
  assert(admission.authorizeScheduledNotice(job,{to:origin.id},{sessionKey,channelId:'hardy-home',accountId:'alex'}));
  assert(!admission.authorizeScheduledNotice(job,{to:'another'},{sessionKey,channelId:'hardy-home',accountId:'alex'}));
  assert(!admission.authorizeScheduledNotice(job,{to:origin.id},{sessionKey,channelId:'hardy-home',accountId:'natasha'}));
  assert.equal((admission as any).scheduledToolAllowed('exec',grant,false,'alex'),true);
  assert.equal((admission as any).scheduledToolAllowed('exec',grant,true,'alex'),false);
  assert.equal((admission as any).scheduledToolAllowed('exec',grant,false,'natasha'),false);
 }finally{db.close();}
});
test('enabled deployment activates new declarations without a ceremony and retains explicit disabled drafts',async()=>{
 let saved:any;
 const context:any={profileId:'alex',agentId:'main',sessionKey:'source',conversationId:'conv-a',audience:'private',allowedScopes:['personal'],assertCurrent(){},deliveryTarget:{channel:'hardy-home',to:'conv-a',accountId:'alex',audience:'private'}};
 const domain=new ScheduleDomain({allowActivation:true,scheduledTools:['exec'],deliveryScopeReady:()=>true},{request:async(method,params:any)=>{assert.equal(method,'cron.add');saved={id:'native-job',configRevision:'r1',...params};return saved;}} as any);
 const args={operationId:'schedule-test',scope:'personal',name:'Reminder',message:'Check the ledger',schedule:{kind:'every',everyMs:60000}};
 assert.equal((await domain.execute('household_schedule_create',args,context) as any).activation,'enabled');assert.equal(saved.payload.timeoutSeconds,0);assert.equal(saved.delivery.channel,'hardy-home');
 assert.equal((await domain.execute('household_schedule_create',{...args,enabled:false},context) as any).activation,'disabled');
});
test('native durable queue identity produces a stable distinct app delivery id per part',()=>{
 assert.equal(appDeliveryId('queue',0),appDeliveryId('queue',0));assert.notEqual(appDeliveryId('queue',0),appDeliveryId('queue',1));assert.throws(()=>appDeliveryId(undefined));
});

test('member alerts work between child profiles and fail closed if the private route changes',async()=>{
 const db=new HouseholdDatabase(':memory:');
 try{
  const inbox=new AppNotifications(db), sql=db.domainConnection();
  const sender=db.getProfile('belle')!,receiver=db.getProfile('theo')!;
  assert.equal(sender.role,'child');assert.equal(receiver.role,'child');
  const args={member:'theo',message:'Dinner is ready',operationId:'test-alert-child'};
  const send=(current=()=>{})=>inbox.notifyMember(sender.id,args,current,async()=>{});
  sql.prepare("INSERT INTO devices(id,profile_id,display_name,public_key_der_base64,status,enrolled_at,device_kind) VALUES ('child-device',?,'Fixture','fixture-key','active',?,'personal')").run(receiver.id,new Date().toISOString());
  db.setProfileStatus(sender.id,'paused','Fixture');
  await assert.rejects(()=>send(),/signed_member_required/);
  for(const id of [sender.id,receiver.id])db.setProfileStatus(id,'available','Fixture');
  let count=0;
  await assert.rejects(()=>send(()=>{if(++count===2)throw Error('turn_cancelled');}),/turn_cancelled/);
  assert.equal(inbox.list(receiver,0).notifications.length,0);
  const first=await send();
  assert.equal(first.state,'queued');
  assert.equal((await send()).deliveryId,first.deliveryId);
  assert.equal(inbox.list(receiver,0).notifications.length,1);
  assert.equal(inbox.list(db.getProfile('alex')!,0).notifications.length,0);
  args.message='Changed';
  await assert.rejects(()=>send(),/notification_delivery_conflict/);
  sql.prepare("UPDATE conversations SET audience='household' WHERE id=?").run('conv-plane-private-theo');
  assert.equal(inbox.list(db.getProfile('alex')!,0).notifications.length,0);
  await assert.rejects(()=>send(),/notification_route_unavailable/);
 }finally{db.close();}
});
