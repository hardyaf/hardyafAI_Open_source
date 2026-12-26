import { fitbitMember } from "../fitbit/contracts.ts";
import {ScheduleCapabilities,permits} from "../domains/scheduling/capability.ts";
import {ScheduledAccess} from "../domain-runtime/scheduled-access.ts";
import { canSpeak, isFamilyChat } from "../family-routing.ts";
import { googleMessageReadInput } from "../domains/google/message-read.ts";
import { householdCalendarConnectionId, memberAgendaConnectionId } from "../domains/google/connections-port.ts";
import { DestinationCatalog } from "./destination-catalog.ts";
import { ConnectionRepository } from "./repository.ts";
import { createServer } from "node:http";
import { chmod } from "node:fs/promises";
import type { HouseholdDatabase } from "../database.ts";
import { NativeDomainAuthorization } from "../domain-runtime/native-scope.ts";
import type { NativeToolContext } from "../domain-runtime/native-scope.ts";
import type { DomainConfiguration } from "../domain-runtime/configuration.ts";
import type { ConnectionsService } from "./service.ts";
import type { PlaidService } from "./plaid-service.ts";
import { ConnectionsError, fields, object, string, googleServices, hasService, householdCalendarPreset } from "./contracts.ts";
import { sendJson } from "../http-codec.ts";
import {gogTarget} from "./gog-relay.ts";
import type {GogRequest} from "../domain-runtime/gog-runner.ts";

const reads={household_email_profile:"gmail.profile",household_email_history:"gmail.history",household_email_thread:"gmail.thread",household_email_filters:'gmail.filters.list',household_email_search:'gmail.search',household_email_read:'gmail.get',household_email_drafts:'gmail.drafts.list',household_email_draft_get:'gmail.drafts.get',household_email_labels:'gmail.labels.list',household_calendar_list:'calendar.list',household_calendar_get:'calendar.get',household_calendar_calendars:'calendar.calendars',household_calendar_find_operation:'calendar.find_operation'} as const;
const writes={household_email_filter_create:'gmail.filter.create',household_email_filter_delete:'gmail.filter.delete',household_email_draft_save:'gmail.draft.save',household_email_draft_delete:'gmail.draft.delete',household_email_label_save:'gmail.label.save',household_email_label_delete:'gmail.label.delete',household_email_modify:'gmail.modify',household_email_trash:'gmail.trash',household_calendar_create:'calendar.create',household_calendar_update:'calendar.update',household_calendar_delete:'calendar.delete'} as const;
const operations={...reads,...writes};
const householdReads={
  household_calendar_list:'calendar.list',household_calendar_get:'calendar.get',
  household_calendar_calendars:'calendar.calendars',household_calendar_find_operation:'calendar.find_operation',
} as const;
const householdWrites={
  household_calendar_create:'calendar.create',household_calendar_update:'calendar.update',
} as const;

export function createNativeCredentialConsumer(options: {
  database: HouseholdDatabase; service: ConnectionsService; plaid?: PlaidService; configuration: DomainConfiguration;
}) {
  const policy=options.configuration;
  const access=new ScheduledAccess(options.database,policy.execution.nativeEntries,{schedulingEnabled:policy.execution.schedulingEnabled,
    profileGrants:policy.profiles,notificationTargets:policy.execution.notificationTargets});
  const authorization = new NativeDomainAuthorization(options.database,policy.profiles,(packet,id)=>access.externalCurrent(packet,id),
    false,Boolean(policy.google?.householdCalendarOwnerProfileId),policy.requesterStorePolicy);
  const catalog = options.configuration.requesterStorePolicy ? new DestinationCatalog(options.database.domainConnection(), options.configuration.google) : undefined;
  return createServer({ requestTimeout: 0, headersTimeout: 5000 }, async (request, response) => {
    const cancellation = new AbortController();
    response.on("close", () => { if (!response.writableFinished) cancellation.abort(); });
    let writing=false;
    try {
      if (request.method !== "POST" || (request.url !== "/google" && request.url !== "/plaid" && request.url !== "/website")) throw new ConnectionsError("connection_operation_not_allowed", 403);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        if (request.url === "/plaid" && (size += chunk.length) > 40 * 1024)
          throw new ConnectionsError("invalid_connection_request", 400);
        chunks.push(chunk);
      }
      const input = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      fields(input, ["action", "service", "connectionId", "tool", "args", "context"]);
      const wire = object(input.context);
      fields(wire, ["agentId","sessionKey","sessionId","runId","nativeRunId","nativeGoalId","nativeGoalStatus","nativeSessionId"]);
      for (const value of Object.values(wire)) if (value != null && typeof value !== "string") throw new ConnectionsError("invalid_connection_request", 400);
      const context: NativeToolContext = { ...wire, assertInvocationCurrent() {
        if (cancellation.signal.aborted) throw new ConnectionsError("connection_request_cancelled", 409);
      } };
      const sharedCalendar=request.url==="/google"&&
        ["list_household_calendar","read_household_calendar","write_household_calendar"].includes(String(input.action));
      const scope = authorization.resolve(context, cancellation.signal, sharedCalendar);
      const scheduledCalendar=scope.packet?.origin?.kind==="scheduled";
      const capability=scope.packet?.scheduledCapability;
      const mailbox=capability && (capability.service==="gmail" || capability.service==="google")?capability.connectionId:undefined;
      const assertCapability=()=>{
        if(!scheduledCalendar || !scope.packet?.scheduledMemberGrant)return;
        const signed=new ScheduleCapabilities(options.database).view(scope.packet.scheduledMemberGrant);
        if(!signed || !capability)throw new ConnectionsError("schedule_grant_approval_required",403);
        if(signed.status!=="active")throw new ConnectionsError("schedule_grant_"+signed.status,403);
        if(signed.owner!==scope.principal.profileId || signed.jobId!==scope.packet.origin?.jobId ||
           signed.connectionId!==capability.connectionId || signed.service!==capability.service ||
           JSON.stringify(signed.permissions)!==JSON.stringify(capability.permissions))
          throw new ConnectionsError("schedule_grant_scope_required",403);
      };
      assertCapability();
      if(request.url==="/google" && (input.action==="fitbit_stats" || input.action==="fitbit_entry")){
        writing=input.action==="fitbit_entry";
        fields(input,["action","args","context"]);
        if(scheduledCalendar || !scope.principal.requesterStores || !scope.principal.originDeviceId)
          throw new ConnectionsError("signed_member_required",403);
        const current=()=>{scope.principal.assertCurrent();options.service.assertSecure();};
        current();
        const {memberId,...args}=object(input.args);
        const owner=fitbitMember(memberId,scope.principal.profileId);
        const result=await options.service[writing?"fitbitEntry":"fitbitStats"](owner,args,current);
        current();sendJson(response,200,result);return;
      }
      if(scheduledCalendar && capability && scope.packet?.scheduledMemberGrant){
        let tool:unknown;
        if(request.url==="/website")tool=input.action==="write"?"household_website_publish":"household_website_read";
        else if(request.url==="/plaid"){
          if(object(input.args).action==="connect")throw new ConnectionsError("signed_bank_enrollment_required",403);
          tool="household_bank";
        }else if(input.action==="catalog_list" || input.action==="catalog_view" || input.action==="gog_read" || input.action==="gog_write"){
          const domain=input.service==="gmail"?"email":input.service==="calendar"?"calendar":null;
          if(!domain)throw new ConnectionsError("invalid_connection_request",400);
          tool="household_"+domain+((input.action==="catalog_list"||input.action==="catalog_view")?"_connections":input.action==="gog_read"?"_gog":"_gog_write");
        }else{
          if(!["catalog_read","catalog_write","read_default_email","write_default_email"].includes(String(input.action)))
            throw new ConnectionsError("connection_operation_not_allowed",403);
          tool=input.tool;
        }
        if(request.url!=="/google" || typeof tool!=="string" || !permits(capability,tool) ||
           input.connectionId!==undefined && input.connectionId!==capability.connectionId)
          throw new ConnectionsError("schedule_grant_scope_required",403);
        if(capability.service==="gmail"){
          if(tool==="household_email_modify"){
            const args=object(input.args);
            for(const field of ["addLabelIds","removeLabelIds"]){
              const ids=args[field]??[];
              if(!Array.isArray(ids) || ids.includes("TRASH") && !capability.permissions.includes("delete"))
                throw new ConnectionsError("scheduled_filing_label_not_allowed",403);
            }
          }
        }
        if(typeof tool!=="string" || !scope.packet.scheduledTools?.includes(tool))throw new ConnectionsError("scheduled_tool_not_authorized",403);
      }else if(scheduledCalendar){
        const tool=typeof input.tool==="string"?input.tool:"household_calendar_connections";
        const listing=["list","catalog_list","catalog_view","list_household_calendar"].includes(String(input.action));
        if (request.url === "/google" && (input.service === "gmail" || tool.startsWith("household_email_") ||
            ["read_default_email","write_default_email"].includes(String(input.action)))) {
          throw new ConnectionsError("scheduled_mail_connection_access_required",403);
        }
        if(request.url!=="/google"||!tool.startsWith("household_calendar_")||(!input.tool&&!listing)||
          input.service!==undefined&&input.service!=="calendar"||!scope.packet?.scheduledTools?.includes(tool)||
          !scope.grant.domains.includes("calendar")||scope.principal.audience==="household"&&!scope.grant.sharedDomains.includes("calendar"))
          throw new ConnectionsError("scheduled_calendar_authority_required",403);
      }
      if (request.url === "/website") {
        if (!scope.principal.requesterStores || (!scope.principal.originDeviceId && !scope.packet?.scheduledMemberGrant))
          throw new ConnectionsError("signed_website_source_required",403);
        fields(input,["action","args","context"]);
        if(input.action!=="read" && input.action!=="write") throw new ConnectionsError("invalid_website_request",400);
        writing=input.action==="write";
        const result=await options.service.website(scope.principal.profileId,input.args,writing,scope.principal.assertCurrent,cancellation.signal);
        sendJson(response,200,result); return;
      }
      if (catalog && (scope.principal.requesterStores || scheduledCalendar && scope.packet?.scheduledFamilyWorkshop)) {
        const actor = scope.principal.profileId;
        const current = () => { scope.principal.assertCurrent(); assertCapability(); options.service.assertSecure(); };
        current();
        if (request.url === "/plaid") {
          const args = object(input.args);
          if (args.action === "accounts") {
            sendJson(response, 200, {source:"connected_plaid", untrusted:true, result:{accounts:catalog.list(actor,"bank")}});
            return;
          }
          if (args.action !== "connect") {
            if (args.action !== "transactions" && args.action !== "balances") throw new ConnectionsError("connection_operation_not_allowed",403);
            if (!options.plaid) throw new ConnectionsError("plaid_not_configured",503);
            const resolve = () => catalog.resolve(actor,"bank",args.connectionId,args.accountId,false);
            const destination = resolve();
            const recheck = () => { current(); resolve(); };
            const result = await options.plaid.invoke(destination.ownerProfileId,{...args,connectionId:destination.sourceId,accountId:destination.target},recheck,cancellation.signal);
            recheck(); sendJson(response,200,{source:"connected_plaid",untrusted:true,result}); return;
          }
          // Chat can prepare a label. Only a signed personal device receives the Link URL.
          if (!scope.principal.originDeviceId || scope.packet?.origin?.kind === "scheduled")
            throw new ConnectionsError("signed_bank_enrollment_required",403);
          if (!options.plaid) throw new ConnectionsError("plaid_not_configured",503);
          const result = await options.plaid.invoke(actor,args,current,cancellation.signal);
          current();
          sendJson(response,200,{source:"connected_plaid",untrusted:true,result}); return;
        } else {
          if(input.action==="gog_read"||input.action==="gog_write"){
            const service=input.service;
            if(service!=="gmail"&&service!=="calendar")throw new ConnectionsError("invalid_connection_request",400);
            const args=object(input.args);
            fields(args,["host","path","method","body","contentType","etag","noneMatch"]);
            if(["host","path","method","body","contentType"].some(k=>typeof args[k]!=="string"))throw new ConnectionsError("invalid_connection_request",400);
            const wire=args as unknown as GogRequest;
            writing=!["GET","HEAD"].includes(wire.method);
            if(writing&&input.action!=="gog_write")throw new ConnectionsError("connection_operation_not_allowed",403);
            const resolve=(refreshing=false)=>catalog.resolve(actor,service,input.connectionId,undefined,writing,refreshing);
            const row=resolve(true);
            const recheck=()=>{current();const live=resolve(true);if(live.sourceId!==row.sourceId||live.target!==row.target)throw new ConnectionsError("connection_identity_mismatch",403);};
            if(householdCalendarPreset(row.preset)&&row.status==="unknown")
              await options.service.householdCalendarConnection({ownerProfileId:row.ownerProfileId,account:row.account!,calendarId:row.target},recheck);
            if((row.preset!=="google_account" || row.ownerProfileId!==actor || row.connectionId!==row.sourceId) && service==="calendar" && wire.method==="GET" && ["www.googleapis.com","calendar.googleapis.com"].includes(wire.host) &&
                wire.path.split("?")[0]==="/calendar/v3/users/me/calendarList"){
              await options.service.verifyGoogleConnection(row.ownerProfileId,row.sourceId,recheck);
              const entry={id:row.target,summary:row.label,accessRole:catalog.list(actor,service).find(item=>item.connectionId===row.connectionId)?.access==="write"?"writer":"reader"};
              const body=Buffer.from(JSON.stringify({kind:"calendar#calendarList",items:[entry]})).toString("base64");
              current();sendJson(response,200,{status:200,contentType:"application/json",body});return;
            }
            const url=gogTarget(wire,row,actor,scope.grant.allowedAttendees);
            const reply=await options.service.gogRequest(row.ownerProfileId,row.sourceId,wire,url,service,recheck,cancellation.signal);
            try{recheck();resolve();}catch(error){
              if(writing)throw new ConnectionsError("google_write_outcome_unknown",503,"unknown");
              throw error;
            }
            sendJson(response,200,reply);return;
          }
          if (input.action === "catalog_list" || input.action === "catalog_view") {
            if (input.service !== "gmail" && input.service !== "calendar") throw new ConnectionsError("connection_operation_not_allowed",403);
            const rows=input.action==="catalog_view" && !scheduledCalendar ? catalog.view(actor,input.service) : catalog.list(actor,input.service);
            sendJson(response,200,{connections:rows.filter(row=>!capability || row.connectionId===capability.connectionId)}); return;
          }
          if (typeof input.tool !== "string" || !Object.hasOwn(operations,input.tool)) throw new ConnectionsError("connection_operation_not_allowed",403);
          const tool = input.tool as keyof typeof operations;
          const service = tool.startsWith("household_email_") ? "gmail" : "calendar";
          writing = Object.hasOwn(writes,tool);
          const implicitMailbox = service === "gmail" && input.action === (writing ? "write_default_email" : "read_default_email");
          if (!implicitMailbox && input.action !== (writing ? "catalog_write" : "catalog_read"))
            throw new ConnectionsError("connection_operation_not_allowed",403);
          fields(input,implicitMailbox ? ["action","tool","args","context"] : ["action","connectionId","tool","args","context"]);
          let id = input.connectionId;
          if (implicitMailbox) {
            const matches = catalog.list(actor,"gmail").filter(row=>row.status !== "disconnected" && (!mailbox || row.connectionId===mailbox));
            if (matches.length !== 1) throw new ConnectionsError("google_default_mailbox_requires_selection",409);
            id = matches[0].connectionId;
          }
          const args = object(tool === "household_email_read" ? googleMessageReadInput(input.args) : input.args);
          const resolve = (inFlight=false) => catalog.resolve(actor,service,id,args.calendarId,writing,inFlight);
          const row = resolve(true);
          if(capability && row.connectionId!==capability.connectionId)throw new ConnectionsError("schedule_grant_scope_required",403);
          const recheck = () => { current(); resolve(true); };
          if (householdCalendarPreset(row.preset) && row.status === "unknown")
            await options.service.householdCalendarConnection({ownerProfileId:row.ownerProfileId,account:row.account!,calendarId:row.target},recheck);
          if (tool === "household_calendar_calendars" && (row.preset!=="google_account" || row.ownerProfileId!==actor || row.connectionId!==row.sourceId)) {
            await options.service.verifyGoogleConnection(row.ownerProfileId,row.sourceId,recheck);
            sendJson(response,200,{source:"connected_google",untrusted:true,result:{items:[{id:row.target,summary:row.label}]}}); return;
          }
          const body = service === "calendar" && tool!=="household_calendar_calendars" ? {...args,calendarId:row.target} : args;
          const result = writing ? await options.service.writeGoogle(row.ownerProfileId,row.sourceId,writes[tool as keyof typeof writes],body,recheck,cancellation.signal,
              actor===row.ownerProfileId ? undefined : scope.grant.allowedAttendees)
            : await options.service.readGoogle(row.ownerProfileId,row.sourceId,reads[tool as keyof typeof reads],body,recheck,cancellation.signal);
          current(); resolve(); sendJson(response,200,{source:"connected_google",untrusted:true,result}); return;
        }
      }
      if(sharedCalendar){
        const google=options.configuration.google,ownerId=google.householdCalendarOwnerProfileId;
        const speaker = scope.principal.profileId;
        const repository = new ConnectionRepository(options.database.domainConnection());
        const configuredId = google.sharedAgendaConnections?.[speaker];
        const configured = configuredId && repository.get(speaker,configuredId);
        const personal = repository.list(speaker).filter(row => row.preset === "google_account" &&
          row.status !== "disconnected" && row.account?.toLowerCase() !== google.account.toLowerCase());
        const agendaId = configured && configured.status !== "disconnected" ? configured.id : personal.length === 1 ? personal[0].id : undefined;
        if (input.action === "read_household_calendar" && input.connectionId === memberAgendaConnectionId) {
          const assertAgendaCurrent = () => {
            scope.principal.assertCurrent();
            options.service.assertSecure();
            const actor = options.database.getProfile(speaker);
            const grant = options.configuration.profiles[speaker];
            if (!agendaId || !scope.principal.originDeviceId || scope.mode !== "normal" || !actor ||
                !canSpeak(actor,scope.conversation) || !grant?.enabled || !grant.domains.includes("calendar") ||
                !grant.scopes.includes("personal") || scope.packet?.origin?.kind === "scheduled" ||
                scope.packet?.mode === "brain_dump" || scope.packet?.mode === "diagnostic")
              throw new ConnectionsError("member_agenda_not_available",403);
          };
          assertAgendaCurrent();
          if (input.tool !== "household_calendar_list") throw new ConnectionsError("member_agenda_read_only",403);
          const args = object(input.args);
          fields(args,["calendarId","from","to","query","limit","pageToken"]);
          if (args.calendarId !== undefined && args.calendarId !== "primary" && args.calendarId !== memberAgendaConnectionId)
            throw new ConnectionsError("member_agenda_target_mismatch",403);
          const row = new ConnectionRepository(options.database.domainConnection()).get(speaker,agendaId!);
          if (row?.kind !== "google" || (row.preset!=="google_account" && (!hasService(row,"calendar") || householdCalendarPreset(row.preset))) || !["connected","unknown"].includes(row.status))
            throw new ConnectionsError("member_agenda_not_connected",409);
          const result = await options.service.readGoogle(speaker,agendaId!,"calendar.list",{...args,calendarId:"primary"},assertAgendaCurrent,cancellation.signal);
          assertAgendaCurrent();
          const localDate = new Intl.DateTimeFormat("en-US",{timeZone:google.timezone,dateStyle:"full"});
          sendJson(response,200,{source:"connected_google",untrusted:true,
            window:{start:localDate.format(new Date(String(args.from))),endExclusive:localDate.format(new Date(String(args.to))),timeZone:google.timezone},
            result:result.result});
          return;
        }
        const current=()=>{
          scope.principal.assertCurrent();
          options.service.assertSecure();
          const actor=options.database.getProfile(scope.principal.profileId),owner=ownerId&&options.database.getProfile(ownerId);
          const family = actor && isFamilyChat(scope.conversation) && canSpeak(actor,scope.conversation);
          if(!scope.principal.originDeviceId||scope.mode!=="normal"||
            scope.packet?.mode==="brain_dump"||scope.packet?.mode==="diagnostic"||(!family && (scope.principal.audience!=="household" || scope.conversation.ownerProfileId!==scope.principal.profileId || (actor?.role!=="adult" && actor?.role!=="admin"))) ||
            !scope.grant.scopes.includes("household")||!scope.grant.domains.includes("calendar")||!scope.grant.sharedDomains.includes("calendar"))
            throw new ConnectionsError("household_calendar_context_required",403);
          if(!owner||owner.role!=="admin"||!owner.capabilities.includes("manageAccess"))
            throw new ConnectionsError("household_calendar_binding_invalid",503);
        };
        current();
        const binding={ownerProfileId:ownerId!,account:google.account,calendarId:google.calendarId};
        if(input.action==="list_household_calendar"){
          fields(input,["action","context"]);
          const connections = [];
          if (agendaId && options.configuration.profiles[speaker]?.enabled &&
              options.configuration.profiles[speaker].scopes.includes("personal") && options.configuration.profiles[speaker].domains.includes("calendar")) {
            const row = new ConnectionRepository(options.database.domainConnection()).get(speaker,agendaId);
            if (row?.kind === "google" && (row.preset==="google_account" || hasService(row,"calendar")) && !householdCalendarPreset(row.preset) && ["connected","unknown"].includes(row.status))
              connections.push({id:memberAgendaConnectionId,connectionId:memberAgendaConnectionId,label:"My calendar",kind:"google",service:"calendar",access:"read",status:"connected"});
          }
          try { connections.push(await options.service.householdCalendarConnection(binding,current)); }
          catch (error) { if (!connections.length || !(error instanceof ConnectionsError) || !["household_calendar_not_connected","google_refresh_grant_rejected","google_refresh_client_rejected","google_refresh_access_denied","google_refresh_unavailable","google_refresh_failed"].includes(error.code)) throw error; }
          sendJson(response,200,{connections});
          return;
        }
        if(input.connectionId!==householdCalendarConnectionId||typeof input.tool!=="string")
          throw new ConnectionsError("household_calendar_target_mismatch",403);
        if(input.action==="write_household_calendar"&&Object.hasOwn(householdWrites,input.tool)){
          writing=true;
          const result=await options.service.writeHouseholdCalendar(binding,householdWrites[input.tool as keyof typeof householdWrites],
            input.args,current,scope.grant.allowedAttendees,cancellation.signal);
          current();sendJson(response,200,{source:"connected_google",untrusted:true,state:result.state,eventId:result.eventId,result});
          return;
        }
        if(input.action!=="read_household_calendar"||!Object.hasOwn(householdReads,input.tool))
          throw new ConnectionsError("connection_operation_not_allowed",403);
        const result=await options.service.readHouseholdCalendar(binding,householdReads[input.tool as keyof typeof householdReads],input.args,current,cancellation.signal);
        current();sendJson(response,200,{source:"connected_google",untrusted:true,result});
        return;
      }
      const current = () => {
        scope.principal.assertCurrent();
        options.service.assertSecure();
        if (scope.mode !== "normal" || scope.principal.audience !== "private" ||
            !scope.grant.scopes.includes("personal")) throw new ConnectionsError("private_connection_context_required", 403);
      };
      current();
      if (request.url === "/plaid") {
        fields(input, ["args", "context"]);
        const profile = options.database.getProfile(scope.principal.profileId);
        if (profile?.role !== "admin" || !profile.capabilities.includes("manageAccess") ||
            scope.conversation.ownerProfileId !== profile.id || !scope.grant.domains.includes("receipts"))
          throw new ConnectionsError("private_connection_context_required", 403);
        if (!options.plaid) throw new ConnectionsError("plaid_not_configured", 503);
        const result = await options.plaid.invoke(profile.id, input.args, current, cancellation.signal);
        current();
        sendJson(response, 200, { source: "connected_plaid", untrusted: true, result });
        return;
      }
      if (input.action === "list") {
        const snapshot = await options.service.snapshot(scope.principal.profileId);
        current();
        const connections = snapshot.connections.filter(item => item.kind === "google" && ["connected","unknown"].includes(item.status))
          .flatMap(item => googleServices.filter(service => (item.preset==="google_account" || hasService(item,service)) &&
            scope.grant.domains.includes(service === "gmail" ? "email" : "calendar"))
            .map(service => ({id:item.id,connectionId:item.id,account:item.account,label:item.label,status:item.status,service,access:item.permissions?.[service]})));
        sendJson(response, 200, { connections }); return;
      }
      if(typeof input.tool!=='string'||!Object.hasOwn(operations,input.tool))throw new ConnectionsError('connection_operation_not_allowed',403);
      const tool=input.tool as keyof typeof operations;writing=Object.hasOwn(writes,tool);
      const domain=tool.startsWith('household_email_')?'email':'calendar';
      if(!scope.grant.domains.includes(domain))throw new ConnectionsError('connection_operation_not_allowed',403);
      const action=writing?'write':'read',body=tool==='household_email_read'?googleMessageReadInput(input.args):input.args;
      let result:unknown;
      if(input.action===action+'_default_email'){
        fields(input,['action','tool','args','context']);if(domain!=='email')throw new ConnectionsError('connection_operation_not_allowed',403);
        result=writing?await options.service.writeDefaultGoogleEmail(scope.principal.profileId,options.configuration.google.account,operations[tool] as any,body,current,cancellation.signal):await options.service.readDefaultGoogleEmail(scope.principal.profileId,options.configuration.google.account,operations[tool] as any,body,current,cancellation.signal);
      }else{
        if(input.action!==action)throw new ConnectionsError('connection_operation_not_allowed',403);
        const id=string(input.connectionId,128);
        result=writing?await options.service.writeGoogle(scope.principal.profileId,id,operations[tool] as any,body,current,cancellation.signal):await options.service.readGoogle(scope.principal.profileId,id,operations[tool] as any,body,current,cancellation.signal);
      }
      current();sendJson(response,200,{source:'connected_google',untrusted:true,result});
    } catch (error) {
      const raw = error as {code?: string; statusCode?: number; httpStatus?: number;outcome?:string;deliveryOutcome?:string};
      const code = typeof raw.code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(raw.code) ? raw.code : request.url === "/website" ? "website_provider_unavailable" : request.url === "/plaid" ? "plaid_provider_unavailable" : "connected_google_unavailable";
      const status = raw.statusCode ?? raw.httpStatus ?? 503;
      sendJson(response, [400,403,404,409,503].includes(status) ? status : 503, { error: code,...(writing?{outcome:raw.outcome??raw.deliveryOutcome??"unknown"}:{}) });
    }
  });
}

export async function listenNativeCredentialConsumer(server: ReturnType<typeof createNativeCredentialConsumer>, socketPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  await chmod(socketPath, 0o660);
}
