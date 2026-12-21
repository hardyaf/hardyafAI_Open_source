import {NativeDomainError} from '../native-contracts.ts';
import {record,closed} from '../native-validation.ts';
export type GoogleWriteOperation = 'gmail.filter.create'|'gmail.filter.delete'|'gmail.draft.save'|'gmail.draft.delete'|'gmail.label.save'|'gmail.label.delete'|'gmail.modify'|'gmail.trash'|'calendar.create'|'calendar.update'|'calendar.delete';
const object=record,fields=(value:Record<string,unknown>,keys:string[])=>{closed(value,keys,[]);};
const fail=():never=>{throw new NativeDomainError('invalid_google_write',400);};
export function providerId(value:unknown):string{if(typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value))return fail();return value;}
export function calendarId(value:unknown='primary'):string{if(typeof value!=='string'||!value||/[\x00-\x20\x7f/\\?#%]/.test(value)||value==='.'||value==='..')return fail();return value;}
function text(value:unknown,empty=false):string{if(typeof value!=='string'||!empty&&!value)return fail();return value;}
function header(value:unknown,empty=false):string{const s=text(value,empty);if(/[\r\n\x00]/.test(s))return fail();return s;}
function emails(value:unknown):string[]{if(!Array.isArray(value))return fail();return [...new Set(value.map(x=>{const s=header(x);if(!/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(s))return fail();return s;}))];}
function ids(value:unknown):string[]{if(!Array.isArray(value))return fail();return [...new Set(value.map(providerId))];}
// Gmail users.labels Color: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels#Color
const gmailLabelColors = new Set(`#000000 #434343 #666666 #999999 #cccccc #efefef #f3f3f3 #ffffff #fb4c2f #ffad47 #fad165 #16a766 #43d692 #4a86e8 #a479e2 #f691b3
#f6c5be #ffe6c7 #fef1d1 #b9e4d0 #c6f3de #c9daf8 #e4d7f5 #fcdee8 #efa093 #ffd6a2 #fce8b3 #89d3b2 #a0eac9 #a4c2f4 #d0bcf1 #fbc8d9
#e66550 #ffbc6b #fcda83 #44b984 #68dfa9 #6d9eeb #b694e8 #f7a7c0 #cc3a21 #eaa041 #f2c960 #149e60 #3dc789 #3c78d8 #8e63ce #e07798
#ac2b16 #cf8933 #d5ae49 #0b804b #2a9c68 #285bac #653e9b #b65775 #822111 #a46a21 #aa8831 #076239 #1a764d #1c4587 #41236d #83334c
#464646 #e7e7e7 #0d3472 #b6cff5 #0d3b44 #98d7e4 #3d188e #e3d7ff #711a36 #fbd3e0 #8a1c0a #f2b2a8 #7a2e0b #ffc8af #7a4706 #ffdeb5
#594c05 #fbe983 #684e07 #fdedc1 #0b4f30 #b3efd3 #04502e #a2dcc1 #c2c2c2 #4986e7 #2da2bb #b99aff #994a64 #f691b2 #ff7537 #ffad46
#662e37 #ebdbde #cca6ac #094228 #42d692 #16a765`.split(/\s+/));
const compose=['to','cc','bcc','subject','text','html','threadId','inReplyTo','references','attachments'];
const eventFields=['calendarId','summary','start','end','timeZone','allDay','description','location','attendees','recurrence','reminders','visibility','transparency','scope','originalStart','notifyAttendees','expectedEtag'];
/** Validate canonical, typed provider input before touching account credentials. */
export function googleWriteInput(operation:GoogleWriteOperation,value:unknown):Record<string,any>{
 const input=object(value),result:Record<string,any>={};
 const keys:Record<GoogleWriteOperation,string[]>={
  'gmail.filter.create':['criteria','action'],'gmail.filter.delete':['filterId'],'gmail.draft.save':['draftId',...compose],'gmail.draft.delete':['draftId'],
  'gmail.label.save':['labelId','name','labelListVisibility','messageListVisibility','color'],'gmail.label.delete':['labelId'],
  'gmail.modify':['messageIds','addLabelIds','removeLabelIds'],'gmail.trash':['resourceId','kind','restore'],
  'calendar.create':eventFields,'calendar.update':['eventId',...eventFields],'calendar.delete':['eventId','calendarId','scope','originalStart','notifyAttendees','expectedEtag'],
 };
 if(!Object.hasOwn(keys,operation))return fail();fields(input,['operationId',...keys[operation]]);
 if(typeof input.operationId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(input.operationId))return fail();result.operationId=input.operationId;
 if(operation==='gmail.draft.save'){
  for(const k of ['to','cc','bcc'])if(input[k]!==undefined)result[k]=emails(input[k]);
  for(const k of ['subject','inReplyTo'])if(input[k]!==undefined)result[k]=header(input[k],k==='subject');
  if(input.references!==undefined){if(!Array.isArray(input.references))return fail();result.references=input.references.map(x=>header(x));}
  for(const k of ['text','html'])if(input[k]!==undefined)result[k]=text(input[k],true);
  for(const k of ['threadId','draftId'])if(input[k]!==undefined)result[k]=providerId(input[k]);
  if(input.attachments!==undefined){
   if(!Array.isArray(input.attachments))return fail();result.attachments=input.attachments.map(value=>{
    const part=object(value);fields(part,['filename','mimeType','data']);const filename=header(part.filename),mimeType=header(part.mimeType),data=text(part.data,true);
    if(/[\/\\]/.test(filename)||filename==='.'||filename==='..'||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mimeType)||!/^[A-Za-z0-9_-]*$/.test(data)||Buffer.from(data,'base64url').toString('base64url')!==data)return fail();
    return {filename,mimeType,data};
   });
  }
 }else if(operation==='gmail.filter.create'){
  const criteria=object(input.criteria),action=object(input.action);
  fields(criteria,['from','to','subject','query','negatedQuery','hasAttachment','excludeChats','size','sizeComparison']);
  fields(action,['addLabelIds','removeLabelIds']);
  for(const k of ['from','to','subject','query','negatedQuery'])if(criteria[k]!==undefined)text(criteria[k]);
  for(const k of ['hasAttachment','excludeChats'])if(criteria[k]!==undefined && typeof criteria[k]!=='boolean')return fail();
  if(criteria.size!==undefined && (!Number.isSafeInteger(criteria.size)||Number(criteria.size)<0))return fail();
  if(criteria.sizeComparison!==undefined && !['smaller','larger','unspecified'].includes(String(criteria.sizeComparison)))return fail();
  const add=ids(action.addLabelIds??[]),remove=ids(action.removeLabelIds??[]);
  if(!add.length&&!remove.length || add.some(id=>remove.includes(id)))return fail();
  result.criteria=criteria;result.action={addLabelIds:add,removeLabelIds:remove};
 }else if(operation==='gmail.filter.delete')result.filterId=providerId(input.filterId);
 else if(operation.startsWith('gmail.draft.'))result.draftId=providerId(input.draftId);
 else if(operation==='gmail.label.save'){
  if(input.labelId!==undefined)result.labelId=providerId(input.labelId);
  if(input.name!==undefined)result.name=header(input.name);
  if(!result.labelId&&!result.name)return fail();
  for(const [key,choices] of [['labelListVisibility',['labelShow','labelShowIfUnread','labelHide']],['messageListVisibility',['show','hide']]] as const){if(input[key]!==undefined){if(!choices.includes(input[key] as never))return fail();result[key]=input[key];}}
  if (input.color !== undefined) {
   const color=object(input.color);
   fields(color,['backgroundColor','textColor']);
   const normalize=(value:unknown)=>{
    if (typeof value!=='string' || !gmailLabelColors.has(value.toLowerCase())) throw new NativeDomainError('gmail_label_color_unsupported',400);
    return value.toLowerCase();
   };
   result.color={backgroundColor:normalize(color.backgroundColor),textColor:normalize(color.textColor)};
  }
 }else if(operation==='gmail.label.delete')result.labelId=providerId(input.labelId);
 else if(operation==='gmail.modify'){
  result.messageIds=ids(input.messageIds);if(!result.messageIds.length||result.messageIds.length>1000)return fail();
  result.addLabelIds=input.addLabelIds===undefined?[]:ids(input.addLabelIds);result.removeLabelIds=input.removeLabelIds===undefined?[]:ids(input.removeLabelIds);
  if(!result.addLabelIds.length&&!result.removeLabelIds.length||result.addLabelIds.some((x:string)=>result.removeLabelIds.includes(x)))return fail();
 }else if(operation==='gmail.trash'){
  result.resourceId=providerId(input.resourceId);result.kind=input.kind??'message';if(!['message','thread'].includes(result.kind))return fail();
  if(input.restore!==undefined&&typeof input.restore!=='boolean')return fail();result.restore=input.restore??false;
 }else{
  result.calendarId=calendarId(input.calendarId);if(operation!=='calendar.create')result.eventId=providerId(input.eventId);
  for(const k of ['summary','timeZone','location','expectedEtag','originalStart'])if(input[k]!==undefined)result[k]=header(input[k],k==='summary'||k==='location');
  if(input.description!==undefined)result.description=text(input.description,true);
  for(const k of ['allDay','notifyAttendees'])if(input[k]!==undefined){if(typeof input[k]!=='boolean')return fail();result[k]=input[k];}
  if(input.attendees!==undefined)result.attendees=emails(input.attendees);
  if(input.scope!==undefined){if(!['single','future','all'].includes(String(input.scope)))return fail();result.scope=input.scope;}
  for(const k of ['start','end'])if(input[k]!==undefined){const s=header(input[k]);if(input.allDay?(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s):!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(s)||!Number.isFinite(Date.parse(s)))return fail();result[k]=s;}
  if(result.start && result.end && Date.parse(result.end)<=Date.parse(result.start))
    throw new NativeDomainError('calendar_end_must_follow_start',400);
  if(operation==='calendar.create'&&(!result.summary||!result.start||!result.end))return fail();
  if(input.recurrence!==undefined){if(!Array.isArray(input.recurrence)||input.recurrence.some(x=>typeof x!=='string'||!/^(RRULE|EXRULE|RDATE|EXDATE):[A-Za-z0-9:;,=+\-TZ]+$/.test(x)))return fail();result.recurrence=input.recurrence;}
  if(input.reminders!==undefined){if(!Array.isArray(input.reminders)||input.reminders.some(x=>typeof x!=='string'||!/^(popup|email):\d+(m|h|d|w)$/.test(x)))return fail();result.reminders=input.reminders;}
  for(const [k,choices] of [['visibility',['default','private','public','confidential']],['transparency',['opaque','transparent']]] as const)if(input[k]!==undefined){if(!choices.includes(input[k] as never))return fail();result[k]=input[k];}
  if(operation==='calendar.update'&&!['summary','start','end','timeZone','description','location','attendees','recurrence','reminders','visibility','transparency'].some(k=>result[k]!==undefined))return fail();
 }
 return result;
}
