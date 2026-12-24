import { googleMessageReadInput } from "../domains/google/message-read.ts";
import { request } from "node:http";
import {runGog,type GogResponse,type GogFiles} from "./gog-runner.ts";
import path from "node:path";
import { householdCalendarConnectionId, memberAgendaConnectionId, type ConnectedGooglePort } from "../domains/google/connections-port.ts";
import { NativeDomainError } from "../domains/native-contracts.ts";
import type { NativeDomainContext } from "../domains/native-contracts.ts";

/** Scoped results only over the protected service socket. No credential fetch operation. */
export class ConnectedGoogleClient implements ConnectedGooglePort {
  private readonly socketPath: string;
  constructor(socketPath: string) {
    if (!path.isAbsolute(socketPath)) throw new Error("credential_consumer_socket_invalid");
    this.socketPath = socketPath;
  }
  write(connectionId: string, tool: string, args: unknown, context: NativeDomainContext) {
    return this.call({ action: this.connectionAction("write", connectionId, tool, context), connectionId, tool, args }, context);
  }
  writeDefaultEmail(tool:string,args:unknown,context:NativeDomainContext){return this.call({action:'write_default_email',tool,args},context);}
  async list(context: NativeDomainContext, service?: "calendar"|"gmail", catalogView?: boolean) {
    if (context.requesterStores) return this.call({action:catalogView?"catalog_view":"catalog_list",service:service??"calendar"},context);
    if (service === "calendar" && context.audience === "private" && context.familyCalendar) {
      const family = await this.call({action:"list_household_calendar"},context) as {connections:unknown[]};
      if (!context.personalConnections) return family;
      const own = await this.call({action:"list"},context) as {connections:unknown[]};
      return {connections:[...own.connections,...family.connections]};
    }
    return this.call({ action: context.audience === "household" ? "list_household_calendar" : "list" }, context);
  }
  readDefaultEmail(tool: string, args: unknown, context: NativeDomainContext) {
    return this.call({ action: "read_default_email", tool, args: tool === "household_email_read" ? googleMessageReadInput(args) : args }, context);
  }
  read(connectionId: string, tool: string, args: unknown, context: NativeDomainContext) {
    return this.call({ action: this.connectionAction("read", connectionId, tool, context), connectionId,
      tool, args: tool === "household_email_read" ? googleMessageReadInput(args) : args }, context);
  }
  website(args:Record<string,unknown>,write:boolean,context:NativeDomainContext) {
    return this.call({args,action:write?"write":"read"},context,"/website");
  }
  fitbitEntry(args:unknown,context:NativeDomainContext) {
    return this.call({action:"fitbit_entry",args},context);
  }
  fitbitStats(args:unknown,context:NativeDomainContext) {
    return this.call({action:"fitbit_stats",args},context);
  }
  bank(args: unknown, context: NativeDomainContext) {
    return this.call({ args }, context, "/plaid");
  }
  async gog(service:"gmail"|"calendar",connectionId:string,argv:string[],writable:boolean,context:NativeDomainContext,binary?:string,files?:GogFiles){
    const catalog=await this.list(context,service) as {connections:{connectionId:string;account?:string}[]};
    const connection=catalog.connections.find(row=>row.connectionId===connectionId);
    if(!connection?.account)throw new NativeDomainError("connection_not_available",403);
    return runGog(["--account",connection.account,...argv],request=>this.call({service,connectionId,action:writable?"gog_write":"gog_read",args:request},context) as Promise<GogResponse>,context.signal,binary,files);
  }
  private connectionAction(action: "read" | "write", connectionId: string, tool: string, context: NativeDomainContext) {
    if (context.requesterStores) return "catalog_"+action;
    if (connectionId === memberAgendaConnectionId) {
      if (action === "read" && tool === "household_calendar_list") return "read_household_calendar";
      throw new NativeDomainError("member_agenda_read_only", 403);
    }
    if (context.audience === "private" && !(context.familyCalendar && connectionId === householdCalendarConnectionId)) return action;
    if (connectionId !== householdCalendarConnectionId || !tool.startsWith("household_calendar_"))
      throw new NativeDomainError("household_calendar_scope_required", 403);
    return `${action}_household_calendar`;
  }
  private call(input: Record<string, unknown>, context: NativeDomainContext, consumerPath = "/google"): Promise<unknown> {
    context.assertCurrent();
    const sharedCalendar = context.audience === "household" && context.allowedScopes.includes("household") &&
      consumerPath === "/google" && ["list_household_calendar", "read_household_calendar", "write_household_calendar"].includes(String(input.action));
    if (!context.credentialAuthority || (context.audience !== "private" && !context.requesterStores && !sharedCalendar))
      throw new NativeDomainError("private_connection_context_required", 403);
    const unavailable = consumerPath === "/website" ? "website_provider_unavailable" : consumerPath === "/plaid" ? "plaid_provider_unavailable" : "connected_google_unavailable";
    const body = JSON.stringify({ ...input, context: context.credentialAuthority });
    return new Promise((resolve, reject) => {
      const writing=String(input.action).startsWith('write') || input.action==='fitbit_entry' || input.action==='catalog_write' ||
        (input.action==='gog_write' && !['GET','HEAD'].includes((input.args as {method:string}).method));
      const transportError=()=>new NativeDomainError(writing?(consumerPath==='/website'?'website_write_outcome_unknown':'connected_google_write_outcome_unknown'):unavailable,503,writing?'unknown':'not_sent');
      const outbound = request({ socketPath: this.socketPath, method: "POST", path: consumerPath,
        signal: context.signal,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      }, response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => {
          chunks.push(chunk);
        });
        response.on("error", () => reject(transportError()));
        response.on("aborted", () => reject(transportError()));
        response.on("end", () => {
          try {
            context.assertCurrent();
            const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (response.statusCode !== 200) {
              const code = typeof value.error === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(value.error)
                ? value.error : unavailable;
              throw new NativeDomainError(code, [400,403,404,409,503].includes(response.statusCode ?? 0) ? response.statusCode : 503, value.outcome==="unknown"?"unknown":"not_sent");
            }
            resolve(value);
          } catch (error) { reject(error instanceof NativeDomainError ? error : transportError()); }
        });
      });
      outbound.on("error", () => reject(transportError()));
      outbound.end(body);
    });
  }
}
