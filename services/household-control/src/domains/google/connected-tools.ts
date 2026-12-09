import {descriptor,textProperty,integerProperty,NativeDomainError} from '../native-contracts.ts';
import type {NativeDomainContext} from '../native-contracts.ts';
import {closed,record,timezone,dateOnly} from '../native-validation.ts';
import {calendarInstant} from './calendar-time.ts';
import {googleWriteInput} from './write-input.ts';
import {householdCalendarConnectionId, type ConnectedGooglePort} from './connections-port.ts';
const connectionId={type:'string',minLength:1,description:'Catalog identifier for the exact destination.'};
const id={type:'string',minLength:1};
const email=(name:string,description:string,props:Record<string,unknown>,required:string[])=>descriptor('household_email_'+name,description,'email.read',{connectionId,...props},required,'read');
export const connectedGoogleTools=[
 email('drafts','List drafts in the selected mailbox with optional query and provider pagination.',{query:{type:'string'},limit:integerProperty(1,500),pageToken:id},[]),
 email('draft_get','Read the selected draft and its attachment handles.',{draftId:id},['draftId']),
 email('labels','Read the mailbox labels.',{},[]),
 descriptor('household_calendar_calendars','List calendars for an approved Google connection.','calendar.read',{connectionId,limit:integerProperty(1,250),pageToken:id},['connectionId']),
];
const reads=new Set(['household_email_drafts','household_email_draft_get','household_email_labels','household_calendar_calendars']);
export async function executeConnectedExtra(port:ConnectedGooglePort|undefined,name:string,args:unknown,context:NativeDomainContext){
 if(!port)throw new NativeDomainError('connected_google_unavailable',503);const input=record(args),{connectionId,...body}=input;
 context.assertCurrent();
 if(reads.has(name)){
  const allowed=name==='household_email_drafts'?['query','limit','pageToken']:name==='household_email_draft_get'?['draftId']:name==='household_calendar_calendars'?['limit','pageToken']:[];
  closed(body,allowed,name==='household_email_draft_get'?['draftId']:[]);
  if(connectionId!==undefined)return port.read(String(connectionId),name,body,context);
  if(name==='household_calendar_calendars'||!port.readDefaultEmail)throw new NativeDomainError('connection_required');return port.readDefaultEmail(name,body,context);
 }
 throw new NativeDomainError('connection_operation_not_allowed',403);
}
export async function executeConnectedCalendar(port:ConnectedGooglePort,name:string,args:unknown,context:NativeDomainContext,defaultZone:string){
 const {connectionId,...body}=record(args);if(typeof connectionId!=='string'||!port.write)throw new NativeDomainError('connected_google_unavailable',503);
 const kind=name.replace('household_calendar_',''),zone=timezone(body.timeZone??defaultZone);
 if(body.start!==undefined){body.start=body.allDay?dateOnly(body.start):calendarInstant(body.start,zone);body.end=body.allDay?dateOnly(body.end):calendarInstant(body.end,zone);if(!body.allDay)body.timeZone=zone;}
 if(body.attendees!==undefined&&!context.ownerAutonomy){const allowed=new Set(context.authorizedAttendees.map(x=>x.toLowerCase()));if(!Array.isArray(body.attendees)||body.attendees.some(x=>typeof x!=='string'||!allowed.has(x.toLowerCase())))throw new NativeDomainError('attendee_not_authorized',403);}
 if(kind==='delete'&&!context.destructiveApproved)throw new NativeDomainError('destructive_approval_required',403);
 if(body.notifyAttendees===true&&!context.ownerAutonomy){
  const envelope:any=await port.read(connectionId,'household_calendar_get',{eventId:body.eventId,...(body.calendarId?{calendarId:body.calendarId}:{})},context);
  const event=envelope?.result?.result??envelope?.result??envelope;
  const allowed=new Set(context.authorizedAttendees.map(x=>x.toLowerCase()));
  if(!Array.isArray(event?.attendees)||event.attendees.some((x:any)=>typeof x.email!=='string'||!allowed.has(x.email.toLowerCase())))throw new NativeDomainError('attendee_not_authorized',403);
 }
 if(body.scope==='future')throw new NativeDomainError('calendar_future_requires_series_split');
 if (!context.requesterStores && (context.audience === "household" || context.familyCalendar && connectionId === householdCalendarConnectionId) && body.calendarId === undefined) body.calendarId = householdCalendarConnectionId;
 const normalized=googleWriteInput(('calendar.'+kind) as any,body);
 if(context.requesterStores && body.calendarId===undefined)delete normalized.calendarId;
 return port.write(connectionId,name,normalized,context);
}
