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
import { ConnectionsError, fields, object, string, googleService, householdCalendarPreset } from "./contracts.ts";
import { sendJson } from "../http-codec.ts";

const reads={household_email_search:'gmail.search',household_email_read:'gmail.get',household_email_drafts:'gmail.drafts.list',household_email_draft_get:'gmail.drafts.get',household_email_labels:'gmail.labels.list',household_calendar_list:'calendar.list',household_calendar_get:'calendar.get',household_calendar_calendars:'calendar.calendars',household_calendar_find_operation:'calendar.find_operation'} as const;
const writes={household_email_send:'gmail.send',household_email_draft_save:'gmail.draft.save',household_email_draft_send:'gmail.draft.send',household_email_draft_delete:'gmail.draft.delete',household_email_label_save:'gmail.label.save',household_email_label_delete:'gmail.label.delete',household_email_modify:'gmail.modify',household_email_trash:'gmail.trash',household_calendar_create:'calendar.create',household_calendar_update:'calendar.update',household_calendar_delete:'calendar.delete'} as const;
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
  const authorization = new NativeDomainAuthorization(options.database, options.configuration.profiles, (packet, profileId) => {
    const origin = packet.origin;
    return origin?.kind === "discord" && options.configuration.execution.nativeEntries.some(rule =>
      rule.profileId === profileId && rule.externalUserId === origin.externalUserId && rule.channelId === origin.channelId &&
      rule.audience === (origin.shared ? "household" : "private"));
  }, false, Boolean(options.configuration.google?.householdCalendarOwnerProfileId), options.configuration.requesterStorePolicy);
  const catalog = options.configuration.requesterStorePolicy ? new DestinationCatalog(options.database.domainConnection(), options.configuration.google) : undefined;
  return createServer({ requestTimeout: 0, headersTimeout: 5000 }, async (request, response) => {
    const cancellation = new AbortController();
    response.on("close", () => { if (!response.writableFinished) cancellation.abort(); });
    let writing=false;
    try {
      if (request.method !== "POST" || (request.url !== "/google" && request.url !== "/plaid")) throw new ConnectionsError("connection_operation_not_allowed", 403);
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
      if (catalog && scope.principal.requesterStores) {
        const actor = scope.principal.profileId;
        const current = () => { scope.principal.assertCurrent(); options.service.assertSecure(); };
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
          // Bank enrollment retains its separate, signed administrator flow below.
        } else {
          if (input.action === "catalog_list") {
            if (input.service !== "gmail" && input.service !== "calendar") throw new ConnectionsError("connection_operation_not_allowed",403);
            sendJson(response,200,{connections:catalog.list(actor,input.service)}); return;
          }
          if (typeof input.tool !== "string" || !Object.hasOwn(operations,input.tool)) throw new ConnectionsError("connection_operation_not_allowed",403);
          const tool = input.tool as keyof typeof operations;
          const service = tool.startsWith("household_email_") ? "gmail" : "calendar";
          writing = Object.hasOwn(writes,tool);
          const implicitMailbox = service === "gmail" && !writing && input.action === "read_default_email";
          if (writing && service === "gmail" || (!implicitMailbox && input.action !== (writing ? "catalog_write" : "catalog_read")))
            throw new ConnectionsError("connection_operation_not_allowed",403);
          fields(input,implicitMailbox ? ["action","tool","args","context"] : ["action","connectionId","tool","args","context"]);
          let id = input.connectionId;
          if (implicitMailbox) {
            const matches = catalog.list(actor,"gmail").filter(row=>row.status !== "disconnected");
            if (matches.length !== 1) throw new ConnectionsError("google_default_mailbox_requires_selection",409);
            id = matches[0].connectionId;
          }
          const args = object(tool === "household_email_read" ? googleMessageReadInput(input.args) : input.args);
          const resolve = (inFlight=false) => catalog.resolve(actor,service,id,args.calendarId,writing,inFlight);
          const row = resolve(true);
          const recheck = () => { current(); resolve(true); };
          if (householdCalendarPreset(row.preset) && row.status === "unknown")
            await options.service.householdCalendarConnection({ownerProfileId:row.ownerProfileId,account:row.account!,calendarId:row.target},recheck);
          resolve();
          if (tool === "household_calendar_calendars") {
            sendJson(response,200,{source:"connected_google",untrusted:true,result:{items:[{id:row.target,summary:row.label}]}}); return;
          }
          const body = service === "calendar" ? {...args,calendarId:row.target} : args;
          const result = writing ? await options.service.writeGoogle(row.ownerProfileId,row.sourceId,writes[tool as keyof typeof writes],body,recheck,cancellation.signal,
              actor===row.ownerProfileId ? undefined : scope.grant.allowedAttendees)
            : await options.service.readGoogle(row.ownerProfileId,row.sourceId,reads[tool as keyof typeof reads],body,recheck,cancellation.signal);
          current(); resolve(); sendJson(response,200,{source:"connected_google",untrusted:true,result}); return;
        }
      }
      if(sharedCalendar){
        const google=options.configuration.google,ownerId=google.householdCalendarOwnerProfileId;
        const speaker = scope.principal.profileId;
        const agendaId = google.sharedAgendaConnections?.[speaker];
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
          if (row?.kind !== "google" || (row.preset !== "calendar_manage" && row.preset !== "calendar_read") || row.status !== "connected")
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
            if (row?.kind === "google" && (row.preset === "calendar_read" || row.preset === "calendar_manage") && row.status === "connected")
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
        const connections = snapshot.connections.filter(item => item.kind === "google" && item.status === "connected" &&
          scope.grant.domains.includes(googleService(item.preset) === "gmail" ? "email" : "calendar"));
        sendJson(response, 200, { connections: connections.map(item => ({ ...item, connectionId: item.id })) }); return;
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
      const code = typeof raw.code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(raw.code) ? raw.code : request.url === "/plaid" ? "plaid_provider_unavailable" : "connected_google_unavailable";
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
