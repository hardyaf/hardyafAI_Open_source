import {ConnectionsError} from './contracts.ts';
import type {GoogleWriteContext,GoogleWriteOperation} from './contracts.ts';
import {googleWriteInput,calendarId,providerId} from '../domains/google/write-input.ts';
import {googleHttp} from './google-http.ts';
const gmail='https://gmail.googleapis.com/gmail/v1/users/me/';
function message(value:any){return {id:value?.id,threadId:value?.threadId,...(Array.isArray(value?.labelIds)?{labelIds:value.labelIds}:{}),...(value?.historyId?{historyId:value.historyId}:{})};}
async function compose(input:Record<string,any>,context:GoogleWriteContext){
 const {default:MailComposer}=await import('nodemailer/lib/mail-composer/index.js');
 const messageId='<hardy-'+context.operationKey+'@hardyai.invalid>';
 const mail=new MailComposer({from:context.from,to:input.to,cc:input.cc,bcc:input.bcc,subject:input.subject??'',text:input.text,html:input.html,
  inReplyTo:input.inReplyTo,references:input.references,messageId,disableFileAccess:true,disableUrlAccess:true,
  attachments:input.attachments?.map((part:any)=>({filename:part.filename,contentType:part.mimeType,content:Buffer.from(part.data,'base64url')}))});
 const compiled=mail.compile();compiled.keepBcc=true;const bytes:Buffer=await compiled.build();
 if(bytes.length>35*1024*1024)throw new ConnectionsError('gmail_message_exceeds_provider_limit',400);
 return {messageId,body:{raw:bytes.toString('base64url'),...(input.threadId?{threadId:input.threadId}:{})}};
}
export async function writeGoogle(accessToken:string,operation:GoogleWriteOperation,value:unknown,context:GoogleWriteContext):Promise<unknown>{
 const input=googleWriteInput(operation,value);
 if(!context||!context.from||!/^[a-f0-9]{64}$/.test(context.operationKey))throw new ConnectionsError('connection_identity_mismatch',403);
 const call=(url:string|URL,method='GET',body?:unknown)=>googleHttp(accessToken,new URL(url),method,body,context.signal);
 const receipt=(result:unknown)=>({state:'committed',operationId:input.operationId,result});
 if(operation==='gmail.draft.save'){
  const built=await compose(input,context);
  const url=gmail+'drafts'+(input.draftId?'/'+providerId(input.draftId):'');
  const result=await call(url,input.draftId?'PUT':'POST',{message:built.body});
  if(!result?.id||!result.message?.id)throw new ConnectionsError('google_write_outcome_unknown',503,'unknown');
  return receipt({...message(result.message),draftId:result.id,messageIdHeader:built.messageId,reconciliationQuery:'in:anywhere rfc822msgid:'+built.messageId});
 }
 if(operation==='gmail.filter.create'){
  const result=await call(gmail+'settings/filters','POST',{criteria:input.criteria,action:input.action});
  if(!result?.id)throw new ConnectionsError('google_write_outcome_unknown',503,'unknown');
  return receipt(result);
 }
 if(operation==='gmail.filter.delete'){
  await call(gmail+'settings/filters/'+input.filterId,'DELETE');
  return receipt({filterId:input.filterId,deleted:true});
 }
 if(operation==='gmail.draft.delete'){await call(gmail+'drafts/'+input.draftId,'DELETE');return receipt({draftId:input.draftId,deleted:true});}
 if(operation==='gmail.label.save'){
  const {operationId,labelId,...body}=input;const result=await call(gmail+'labels'+(labelId?'/'+labelId:''),labelId?'PATCH':'POST',body);
  if(!result?.id)throw new ConnectionsError('google_write_outcome_unknown',503,'unknown');return receipt(result);
 }
 if(operation==='gmail.label.delete'){await call(gmail+'labels/'+input.labelId,'DELETE');return receipt({labelId:input.labelId,deleted:true});}
 if(operation==='gmail.modify'){
  await call(gmail+'messages/batchModify','POST',{ids:input.messageIds,addLabelIds:input.addLabelIds,removeLabelIds:input.removeLabelIds});return receipt({messageIds:input.messageIds,addLabelIds:input.addLabelIds,removeLabelIds:input.removeLabelIds,providerAccepted:true});
 }
 if(operation==='gmail.trash'){
  const result=await call(gmail+(input.kind==='thread'?'threads':'messages')+'/'+input.resourceId+'/'+(input.restore?'untrash':'trash'),'POST');
  return receipt({...message(result),resourceId:input.resourceId,kind:input.kind,trashed:!input.restore});
 }
 return writeCalendar(accessToken,operation,input,context);
}

async function writeCalendar(accessToken:string,operation:GoogleWriteOperation,input:Record<string,any>,context:GoogleWriteContext){
 const base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId(input.calendarId))+'/events';
 const request=(url:string,method='GET',body?:unknown,etag?:string)=>{
  // Conditional update headers are fixed by the adapter, never selected as arbitrary HTTP fields.
  if(!etag)return googleHttp(accessToken,new URL(url),method,body,context.signal);
  return calendarConditional(accessToken,new URL(url),method,body,etag,context.signal);
 };
 if(input.scope==='future')throw new ConnectionsError('calendar_future_requires_series_split',400);
 const event:Record<string,any>={};
 for(const k of ['summary','description','location','recurrence','visibility','transparency'])if(input[k]!==undefined)event[k]=input[k];
 if(input.attendees!==undefined)event.attendees=input.attendees.map((email:string)=>({email}));
 for(const endpoint of ['start','end']){
  if(input[endpoint]!==undefined)event[endpoint]=input.allDay?{date:input[endpoint]}:{dateTime:input[endpoint],...(input.timeZone?{timeZone:input.timeZone}:{})};
 }
 if(input.reminders!==undefined)event.reminders={useDefault:false,overrides:input.reminders.map((value:string)=>{const [,method,count,unit]=value.match(/^(popup|email):(\d+)(m|h|d|w)$/)!;return {method,minutes:Number(count)*({m:1,h:60,d:1440,w:10080}[unit]??1)};})};
 const updates=input.notifyAttendees??(operation==='calendar.create'&&!!input.attendees?.length)?'all':'none';
 let id=input.eventId,before:any;
 if(operation!=='calendar.create'){
  before=await request(base+'/'+providerId(id));
  if(input.scope==='all'&&before.recurringEventId){id=providerId(before.recurringEventId);before=await request(base+'/'+id);}
  if(input.scope==='single'&&Array.isArray(before.recurrence)){
   if(!input.originalStart)throw new ConnectionsError('calendar_original_start_required',400);
   const url=new URL(base+'/'+id+'/instances');url.searchParams.set('originalStart',input.originalStart);
   const result=await request(url.href);const items=Array.isArray(result.items)?result.items:[];
   const matches=items.filter((value:any)=>{const s=value.originalStartTime?.dateTime??value.originalStartTime?.date;return s===input.originalStart||s&&Number.isFinite(Date.parse(s))&&Date.parse(s)===Date.parse(input.originalStart);});
   if(matches.length!==1)throw new ConnectionsError('calendar_instance_not_unique',409);
   id=providerId(matches[0].id);before=matches[0];
  }
 }
 if(context.calendarAttendeeAllowlist&&(updates==='all'||input.attendees!==undefined)&&operation!=='calendar.create'){
  const existing=before?.attendees??[];
  if(!Array.isArray(existing)||existing.some((entry:unknown)=>{
   const email=entry&&typeof entry==='object'&&'email' in entry?entry.email:null;
   return typeof email!=='string'||!context.calendarAttendeeAllowlist!.includes(email.toLowerCase());
  }))throw new ConnectionsError('attendee_not_authorized',403);
 }
 if(operation==='calendar.update' && (input.start!==undefined)!==(input.end!==undefined)){
  const field=input.allDay?'date':'dateTime';
  const changed=input.start!==undefined?'start':'end';
  const other=changed==='start'?'end':'start';
  const saved=before?.[other]?.[field];
  if(typeof saved!=='string')throw new ConnectionsError('calendar_time_type_change_requires_both_endpoints',400);
  if(!input.allDay && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(saved))
   throw new ConnectionsError('calendar_saved_interval_unverifiable',409);
  const start=Date.parse(changed==='start'?input.start:saved);
  const end=Date.parse(changed==='end'?input.end:saved);
  if(!Number.isFinite(start)||!Number.isFinite(end))throw new ConnectionsError('calendar_saved_interval_unverifiable',409);
  if(end<=start)throw new ConnectionsError('calendar_end_must_follow_start',400);
  if(!before.etag)throw new ConnectionsError('calendar_event_revision_required',409);
  if(input.expectedEtag && input.expectedEtag!==before.etag)throw new ConnectionsError('google_revision_conflict',409);
  if(!input.allDay && !input.timeZone && before[changed]?.timeZone)event[changed].timeZone=before[changed].timeZone;
 }
 if(input.timeZone&&input.start===undefined&&input.end===undefined&&operation==='calendar.update'){
  if(!before?.start?.dateTime||!before?.end?.dateTime)throw new ConnectionsError('calendar_interval_required',400);
  event.start={dateTime:before.start.dateTime,timeZone:input.timeZone};event.end={dateTime:before.end.dateTime,timeZone:input.timeZone};
 }
 if(operation==='calendar.delete'){
  await request(base+'/'+id+'?sendUpdates='+updates,'DELETE',undefined,input.expectedEtag??before?.etag);return {state:'committed',operationId:input.operationId,result:{calendarId:input.calendarId,eventId:id,deleted:true}};
 }
 let result:any;
 if(operation==='calendar.create'){
  id='h'+context.operationKey;event.id=id;event.extendedProperties={private:{hardyOperation:context.operationKey}};
  try{result=await request(base+'?sendUpdates='+updates,'POST',event);}
  catch(error){
   if((error as ConnectionsError).code!=='google_write_conflict')throw error;
   const saved=await request(base+'/'+id);if(saved.extendedProperties?.private?.hardyOperation!==context.operationKey)throw error;result=saved;
  }
 }else result=await request(base+'/'+id+'?sendUpdates='+updates,'PATCH',event,input.expectedEtag??before?.etag);
 if(!result?.id)throw new ConnectionsError('google_write_outcome_unknown',503,'unknown');
 return {state:'committed',operationId:input.operationId,result:{calendarId:input.calendarId,event:result}};
}
async function calendarConditional(token:string,url:URL,method:string,body:unknown,etag:string,signal?:AbortSignal){
 return googleHttp(token,url,method,body,signal,etag);
}
