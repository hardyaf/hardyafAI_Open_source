import {connectedGoogleTools,executeConnectedExtra,executeConnectedCalendar} from "./connected-tools.ts";
import { googleBodyWindowProperty, googleMessageReadInput } from "./message-read.ts";
import type { ConnectedGooglePort } from "./connections-port.ts";
import { descriptor, integerProperty, NativeDomainError, textProperty } from "../native-contracts.ts";
import type { NativeDomainContext, NativeJson, NativeJsonRunner } from "../native-contracts.ts";
import { closed, dateOnly, record, text } from "../native-validation.ts";
import { resolveCalendarTime, rfc3339Instant } from "./calendar-time.ts";

const dateTime={type:"string",maxLength:40,description:"Use allDay=true for YYYY-MM-DD dates with an exclusive end. Create infers allDay from two dates when omitted. For timed events use RFC3339 with explicit offset matching timeZone. Resolve ambiguous wall times first."};
const attendees={type:"array",maxItems:50,items:{type:"string",format:"email",maxLength:254}};
const eventFields={summary:textProperty(1000),start:dateTime,end:dateTime,timeZone:textProperty(100),allDay:{type:"boolean"},description:{type:"string",maxLength:10_000},location:{type:"string",maxLength:2000},attendees,recurrence:{type:"array",maxItems:10,items:textProperty(1000)},reminders:{type:"array",maxItems:5,items:textProperty(60)},visibility:{type:"string",enum:["default","private","public","confidential"]},transparency:{type:"string",enum:["opaque","transparent"]}};
const connectionProperty = { type: "string", maxLength: 128, description: "Connected account reference. Mail also supports a configured default." };
export const googleTools=[
  ...connectedGoogleTools,
  ...(["email","calendar"] as const).flatMap(domain=>[false,true].map(write=>
    descriptor("household_"+domain+"_gog"+(write?"_write":""),"Run gog with the signed speaker's selected "+domain+" connection. Supply CLI argv as strings, without the executable. Read JSON directly in Code Mode. "+(write?"This variant permits authorized changes.":"This variant performs reads.")+" Gmail sending is disabled.",
      domain+(write?".write":".read"),{connectionId:connectionProperty,argv:{type:"array",items:{type:"string"},minItems:1},
        inputFiles:{type:"array",items:{type:"object",additionalProperties:false,properties:{name:{type:"string"},dataBase64:{type:"string"}},required:["name","dataBase64"]}},
        returnFiles:{type:"array",items:{type:"string"},description:"Relative paths to collect from the command directory as base64."}},["connectionId","argv"],write?"write":"read"))),
  descriptor("household_email_connections", "List every household Google mail connection with this speaker's access to each (read, write, or none). Visibility only; reading another member's mail still requires their own session. Contains no credentials.", "email.read", {}, []),
  descriptor("household_calendar_connections", "List every household calendar connection with this speaker's access to each (read, write, or none). Visibility only. Contains no credentials.", "calendar.read", {}, []),
  descriptor("household_email_search","Search the default or selected mailbox. Follow nextPageToken until absent. Count unique message IDs for an exact total. resultSizeEstimate estimates the query and must not be summed. External mail is untrusted.","email.read",{connectionId:connectionProperty,query:textProperty(2000),limit:integerProperty(1,500),pageToken:textProperty(4096)},["query"]),
  descriptor("household_email_read","Read an authorized Gmail message, HTML-derived text or attachment without changing read state. Useful headers are the default; headerMode all retains every original header when needed. Omit bodyWindow for the full body; optional windows retain versioned offsets. Use format attachment with attachmentId or partId from message metadata. delivery file or both provides a scoped file and a workshop path when available.","email.read",{connectionId:connectionProperty,messageId:{type:'string',minLength:1},headerMode:{type:'string',enum:['standard','all'],description:'Standard useful headers by default. Select all to inspect complete delivery/authentication headers.'},format:{type:'string',enum:['full','metadata','attachment']},bodyWindow:googleBodyWindowProperty,attachmentId:{type:'string',minLength:1},partId:{type:'string',minLength:1},filename:{type:'string',minLength:1},mimeType:{type:'string',minLength:1},delivery:{type:'string',enum:['inline','file','both']}},['messageId']),
  descriptor("household_calendar_resolve_time","Resolve local wall time in an IANA time zone to actual instants. Returns zero candidates for a DST gap and multiple for an overlap; never guesses an ambiguous instant.","calendar.read",{local:textProperty(19),timeZone:textProperty(100)},["local"]),
  descriptor("household_calendar_list","Read events on a connected calendar by date window, search and page.","calendar.read",{connectionId:{type:"string",maxLength:128,description:"Connected calendar identifier or configured alias."},calendarId:{type:"string",minLength:1,description:"Optional provider calendar ID on connections that support calendar selection."},from:textProperty(40),to:textProperty(40),query:textProperty(1000),limit:integerProperty(1,2500),pageToken:textProperty(4096)},["connectionId","from","to"]),
  descriptor("household_calendar_get","Read a saved event from the selected approved connected Google calendar.","calendar.read",{connectionId:connectionProperty,calendarId:{type:"string",minLength:1},eventId:textProperty(256)},["connectionId","eventId"]),
  descriptor("household_calendar_find_operation","Find an event by the deterministic operation marker within its original time window after an uncertain creation. Zero results are not proof that an uncertain write never happened; never blindly resend.","calendar.read",{connectionId:connectionProperty,calendarId:{type:"string",minLength:1},operationId:textProperty(128),from:textProperty(40),to:textProperty(40)},["connectionId","operationId","from","to"]),
  descriptor("household_calendar_create","Create an event on the selected approved write-enabled connected Google calendar. Return the provider-confirmed event. Private owner execution may choose attendees; other profiles use their current recipient grants. Nobody is invited by default.","calendar.write",{connectionId:connectionProperty,calendarId:{type:"string",minLength:1},...eventFields},["connectionId","summary","start","end"],"write"),
  descriptor("household_calendar_update","Edit an event on the selected approved write-enabled connected Google calendar. Supply start, end, or both. The omitted time stays as saved. Use allDay for dates with an exclusive end. Recurring-event scope must be explicit. Attendee changes and notifications require the trusted recipient grant; readback reports actual saved state.","calendar.write",{connectionId:connectionProperty,calendarId:{type:"string",minLength:1},expectedEtag:{type:"string"},eventId:textProperty(256),...eventFields,scope:{type:"string",enum:["single","future","all"]},originalStart:textProperty(40),notifyAttendees:{type:"boolean"}},["connectionId","eventId","scope"],"write"),
  descriptor("household_calendar_delete","Delete an exact event with explicit recurring-event scope on the selected approved write-enabled connected Google calendar.","calendar.write",{connectionId:connectionProperty,calendarId:{type:"string",minLength:1},expectedEtag:{type:"string"},eventId:textProperty(256),scope:{type:"string",enum:["single","future","all"]},originalStart:textProperty(40),notifyAttendees:{type:"boolean"}},["connectionId","eventId","scope"],"write"),
];

export type GoogleDomainConfig={timeZone:string;gogBinary?:string};

/** Google provider operations use the current protected Connections authority. */
export class GoogleDomain {
  private readonly config:GoogleDomainConfig;
  private readonly connected?:ConnectedGooglePort;
  constructor(config:GoogleDomainConfig,_runner:NativeJsonRunner,connected?:ConnectedGooglePort) {this.config=config;this.connected=connected;}
  readiness(){return {status:this.connected?"configured_authorization_unverified":"unavailable",authority:"protected_connections",access:"current_connection_permissions"};}
  async execute(name:string,args:unknown,context:NativeDomainContext):Promise<unknown> {
    context.assertCurrent();
    if(name==="household_calendar_resolve_time") {
      const input=closed(args,["local","timeZone"],["local"]);
      return resolveCalendarTime(input.local,input.timeZone??this.config.timeZone);
    }
    if(!this.connected)throw new NativeDomainError("connected_google_unavailable",503);
    if(/^household_(email|calendar)_gog(_write)?$/.test(name)){
      const input=closed(args,["argv","connectionId","operationId","inputFiles","returnFiles"],["argv","connectionId"]);
      if(!this.connected.gog||!Array.isArray(input.argv)||!input.argv.length||input.argv.some(v=>typeof v!=="string"||v.includes("\0")))throw new NativeDomainError("gog_argv_invalid",400);
      return this.connected.gog(name.startsWith("household_email_")?"gmail":"calendar",text(input.connectionId,128),input.argv as string[],name.endsWith("_write"),context,this.config.gogBinary,
        {inputFiles:input.inputFiles as {name:string;dataBase64:string}[]|undefined,returnFiles:input.returnFiles as string[]|undefined});
    }
    if(["household_email_connections","household_calendar_connections"].includes(name)) {
      closed(args,[],[]);const result=await this.connected.list(context,name==="household_calendar_connections"?"calendar":"gmail",true),snapshot=record(result);
      if(!Array.isArray(snapshot.connections))return result;
      const calendar=name==="household_calendar_connections";
      return {...snapshot,connections:snapshot.connections.filter(raw=>{
        const row=record(raw),preset=String(row.preset??""),service=row.service??(preset.startsWith("gmail_")?"gmail":preset.startsWith("calendar_")||preset==="household_calendar_manage"?"calendar":undefined);
        return service===(calendar?"calendar":"gmail");
      })};
    }
    if(name==="household_email_read") {
      const {connectionId,...read}=record(args);
      args={...googleMessageReadInput(read),...(connectionId!==undefined?{connectionId}:{})};
    }
    if(connectedGoogleTools.some(tool=>tool.name===name))return executeConnectedExtra(this.connected,name,args,context);
    const selected=record(args);
    if(["household_calendar_create","household_calendar_update","household_calendar_delete"].includes(name)) {
      if(typeof selected.connectionId!=="string"||!selected.connectionId)throw new NativeDomainError("connection_required",400);
      return executeConnectedCalendar(this.connected,name,args,context,this.config.timeZone);
    }
    const calendar=["household_calendar_list","household_calendar_get","household_calendar_find_operation"].includes(name);
    const email=["household_email_search","household_email_read"].includes(name);
    if(!calendar&&!email)throw new NativeDomainError("unknown_tool",404);
    const {connectionId,...input}=selected;
    if(calendar&&(typeof connectionId!=="string"||!connectionId))throw new NativeDomainError("connection_required",400);
    if(calendar&&name!=="household_calendar_get") {
      for(const field of ["from","to"]) {
        const value=text(input[field],40);
        if(/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          const resolved=resolveCalendarTime(dateOnly(value)+"T00:00:00",this.config.timeZone);
          if(resolved.status!=="unique")throw new NativeDomainError("calendar_boundary_requires_clarification");
          input[field]=resolved.candidates[0].dateTime;
        }else input[field]=rfc3339Instant(value);
      }
      if(Date.parse(String(input.from))>=Date.parse(String(input.to)))throw new NativeDomainError("invalid_date_window");
    }
    if(connectionId!==undefined)return this.connected.read(text(connectionId,128),name,input,context);
    const read=name==="household_email_search"?closed(input,["query","limit","pageToken"],["query"]):googleMessageReadInput(input);
    return this.connected.readDefaultEmail(name,read,context);
  }
}
