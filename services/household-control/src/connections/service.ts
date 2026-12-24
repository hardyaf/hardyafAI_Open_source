import {GoogleHealthClient, healthWindow, trackerMetrics, identityMatches, projectDevices, projectSteps} from "../fitbit/health.ts";
import {NativeDomainError} from "../domains/native-contracts.ts";
import {healthScopes,healthAccess} from "./contracts.ts";
import {calendarId,googleWriteInput,providerId} from "../domains/google/write-input.ts";
import {householdCalendarConnectionId} from "../domains/google/connections-port.ts";
import { googleMessageReadInput } from "../domains/google/message-read.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ConnectionsError, fields, object, operation, origin, presets, redirect, string, googleService, householdCalendarPreset, googleAccess, hasService, googleServices, chosenScopes, googleWrites } from "./contracts.ts";
import type { ConnectionRecord, ConnectionsStore, ConnectionVault, GoogleAuthorization, GoogleGrant, GooglePreset, GoogleProvider, GoogleReadOperation, GoogleWriteOperation } from "./contracts.ts";

export type HouseholdCalendarBinding={ownerProfileId:string;account:string;calendarId:string};
type HouseholdCalendarRead=Extract<GoogleReadOperation,"calendar.list"|"calendar.get"|"calendar.find_operation"|"calendar.calendars">;
type HouseholdCalendarWrite=Extract<GoogleWriteOperation,"calendar.create"|"calendar.update">;

const sharedCalendarReads={
  "calendar.list":["calendarId","from","to","query","limit","pageToken"],
  "calendar.get":["calendarId","eventId"],
  "calendar.find_operation":["calendarId","operationId","from","to"],
  "calendar.calendars":["limit"],
} satisfies Record<HouseholdCalendarRead,string[]>;
const sharedCalendarWrites=new Set<HouseholdCalendarWrite>(["calendar.create","calendar.update"]);

const healthDigest=(id:string)=>createHash("sha256").update(id).digest("hex");
function healthError(error:unknown):never {
  if(error instanceof NativeDomainError && error.code.startsWith("fitbit_"))throw new ConnectionsError(error.code,error.statusCode,error.deliveryOutcome);
  throw error;
}
type Flow = {
  healthPin?:string;
  operationId:string; targetFingerprint?:string; targetCredentialDigest?:string; previousCredential?:string; priorSecretId?:string; id: string; owner: string; connectionId: string; label: string; preset: GooglePreset; createdAt: string;
  authorization: GoogleAuthorization; authorizationUrl: string; expiresAt: number; clientSecretId: string; assertCurrent: () => void;
  state: "ready" | "exchanging" | "saving" | "failed" | "complete"; grant?: GoogleGrant;
};
import { callWebsiteProvider, websiteOrigins, websiteReads, websiteWrites, type WebsiteProvider } from "./website-publisher.ts";

const publicRecord = ({ secretId, ownerProfileId, pendingCredentialDigest, ...value }: ConnectionRecord) => { void secretId; void ownerProfileId; void pendingCredentialDigest; return {...value,...(value.kind==="google"?{service:googleService(value.preset),access:googleAccess(value),permissions:Object.fromEntries(googleServices.map(service=>[service,hasService(value,service)?googleAccess(value,service):"off"]))}:{})}; };
const equal = (left: string, right: string) => { const a = Buffer.from(left), b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); };
const connectionId = (owner: string, id: string) => "connection-" + createHash("sha256").update(owner + "\0" + id).digest("hex").slice(0, 32);
const authorityFingerprint=(record:ConnectionRecord)=>createHash('sha256').update(JSON.stringify([record.ownerProfileId,record.account,record.accountId,record.label,record.secretId,record.status])).digest('hex');

/** Runs only inside the isolated credential service. Secret values never enter native tool results. */
export class ConnectionsService {
  #store: ConnectionsStore; #vault: ConnectionVault; #google: GoogleProvider; #securityReady: () => boolean;
  #now: () => number; #flows = new Map<string, Flow>(); #busy = new Map<string,Promise<void>>();
  readonly #providerOwner?: string;
  readonly #timeZone:string;
  constructor(options: { timeZone?:string; providerOwner?: string; store: ConnectionsStore; vault: ConnectionVault; google: GoogleProvider; securityReady: () => boolean; now?: () => number }) {
    this.#timeZone=options.timeZone??"America/New_York";
    this.#providerOwner = options.providerOwner;
    this.#store = options.store; this.#vault = options.vault; this.#google = options.google;
    this.#securityReady = options.securityReady; this.#now = options.now ?? Date.now;
  }
  assertSecure() {
    if (!this.#securityReady()) throw new ConnectionsError("credential_isolation_unavailable");
  }
  async gogRequest(owner:string,id:string,input:import("../domain-runtime/gog-runner.ts").GogRequest,url:URL,service:string,current:()=>void,signal?:AbortSignal){
    return this.#owned(owner,id,current,async()=>{
      const row=this.#store.get(owner,id);
      if(!row||!["connected","unknown"].includes(row.status)||row.kind!=="google"||!this.#google.gog)throw new ConnectionsError("connection_not_available",409);
      const writing=!["HEAD","GET"].includes(input.method);
      const before=authorityFingerprint({...row,status:"connected"});
      const token=await this.#refreshGoogle(row,current);
      current();
      const fresh=this.#store.get(owner,id);
      if(!fresh||authorityFingerprint(fresh)!==before)throw new ConnectionsError("connection_identity_mismatch",403);
      try{
        const response=await this.#google.gog(token,input,url,signal);
        current();
        return response;
      }catch(error){
        if(error instanceof ConnectionsError && !writing)throw error;
        throw new ConnectionsError(writing?"google_write_outcome_unknown":"google_read_unavailable",503,writing?"unknown":"not_sent");
      }
    });
  }
  #clients(owner: string) {
    const sources = this.#providerOwner && this.#providerOwner !== owner ? [this.#providerOwner, owner] : [owner];
    return sources.flatMap(id => this.#store.list(id).filter(item => item.kind === "google_client"));
  }
  async fitbitStats(owner:string,input:unknown,current:()=>void) {
    const args=object(input);
    fields(args,["metric","days","endDate","sourceFamily","pageToken","view","pointId","offset"]);
    return this.#healthRequest(owner,args,current,false);
  }
  async fitbitEntry(owner:string,input:unknown,current:()=>void) {
    const args=object(input);
    fields(args,["action","metric","startTime","endTime","pointId","exerciseType","displayName","distanceMeters","value","operationId","outcomeId"]);
    return this.#healthRequest(owner,args,current,true);
  }
  async #healthRequest(owner:string,args:Record<string,unknown>,current:()=>void,writing:boolean) {
    const metric=args.metric??"steps",days=args.days??7,source=args.sourceFamily??"google-wearables";
    if(typeof metric!=="string" || (!trackerMetrics.includes(metric) && metric!=="overview") ||
       typeof days!=="number" || !Number.isInteger(days) || days<1 || days>30 ||
       (source!=="google-wearables" && source!=="all-sources" && source!=="self-sources"))throw new ConnectionsError("invalid_fitbit_request",400);
    const link=this.#store.healthLink?.(owner);
    if(!link)throw new ConnectionsError("fitbit_cloud_not_configured",409);
    return this.#owned(owner,link.id,current,async()=>{
      const row=this.#store.get(owner,link.id);
      if(!row || row.kind!=="google" || !["connected","unknown"].includes(row.status))
        throw new ConnectionsError("connection_not_available",409);
      const check=()=>{
        current();
        const actual=this.#store.healthLink?.(owner);
        if(actual?.id!==link.id || actual.identityDigest!==link.identityDigest)throw new ConnectionsError("fitbit_identity_mismatch",403);
      };
      check();
      const token=await this.#refreshGoogle(row,check,{owner,digest:link.identityDigest});
      const client=new GoogleHealthClient(async()=>token);
      try {
        const identity=await client.getIdentity(token);
        check();
        if(!identity.healthUserId || healthDigest(identity.healthUserId)!==link.identityDigest)
          throw new ConnectionsError("fitbit_identity_mismatch",403);
        if(writing){
          const result=await client.manualEntry(token,args);
          try{check();}catch{throw new ConnectionsError("fitbit_write_outcome_unknown",503,"unknown");}
          return result;
        }
        const range=healthWindow(this.#timeZone,days,new Date(this.#now()),args.endDate);
        if(metric!=="overview" && metric!=="devices" && (metric!=="steps" || args.view || args.pageToken || source==="self-sources")){
          const result=await client.measurements(token,metric,range,source,args);
          check();
          return result;
        }
        if(source==="self-sources")throw new ConnectionsError("invalid_fitbit_request",400);
        const result:Record<string,unknown>={metric};
        if(metric!=="devices"){
          try {
            const steps=projectSteps(await client.stepsDailyRollUp(token,range,source),range);
            Object.assign(result,{range,sourceFamily:source,...steps});
          }catch(error){
            if(metric!=="overview" || !(error instanceof NativeDomainError))throw error;
            result.stepsError=error.code;
          }
          check();
        }
        if(metric!=="steps"){
          try { result.devices=projectDevices(await client.listPairedDevices(token)); }
          catch(error){
            if(metric!=="overview" || !(error instanceof NativeDomainError) || result.stepsError)throw error;
            result.devicesError=error.code;
          }
          check();
        }
        return result;
      }catch(error){healthError(error);}
    });
  }
  async snapshot(owner: string) {
    const health=this.#store.healthLink?.(owner);
    const client = this.#clients(owner).filter(item => item.status === "connected").at(-1);
    return {
      security: { ready: this.#securityReady(), ...(!this.#securityReady() ? { reason: "credential_isolation_unavailable" } : {}) },
      vault: { configured: this.#securityReady() && await this.#vault.configured() },
      google: { configured: !!client, ...(client ? { clientId: client.clientId, redirectUri: client.redirectUri } : {}) },
      connections: this.#store.list(owner).filter(item => item.kind !== "google_client").map(item=>{
        const row=publicRecord(item);
        if(health?.id===item.id) return {...row,permissions:{...row.permissions,health:healthAccess(item.scopes)}};
        return row;
      }),
      providerPresets: Object.keys(presets),
    };
  }
  async #owned<T>(owner: string, id: string, current: () => void, action: () => Promise<T>): Promise<T> {
    this.assertSecure(); current(); const key = owner + "\0" + id;
    const previous=this.#busy.get(key);
    let release!:()=>void;
    const slot=new Promise<void>(resolve=>{release=resolve;});
    this.#busy.set(key,slot);
    try {
      await previous;
      current();
      const result=await action();
      current();
      return result;
    } finally {
      if (this.#busy.get(key)===slot) this.#busy.delete(key);
      release();
    }
  }
  async bootstrap(owner: string, input: unknown, current: () => void) {
    const body = object(input); fields(body, ["operationId", "accessToken", "organizationId", "projectId"]);
    return this.#owned(owner, operation(body.operationId), current, async () => {
      current(); await this.#vault.bootstrap({ accessToken: string(body.accessToken, 8192), organizationId: string(body.organizationId), projectId: string(body.projectId) });
      return { configured: true };
    });
  }
  private websiteRows(actor: string) {
    const own = this.#store.list(actor);
    const shared = (this.#store.sharedWebsiteConnections?.() ?? []).filter(row=>row.ownerProfileId!==actor);
    return [...own,...shared].filter(row=>row.kind==="password" && row.scopes.includes("website:publish") &&
      Object.values(websiteOrigins).some(origin=>origin===row.origin));
  }
  async websiteSnapshot(actor:string) {
    const rows=this.websiteRows(actor).filter(row=>row.ownerProfileId===actor);
    return { security:{ready:this.#securityReady()}, vault:{configured:this.#securityReady() && await this.#vault.configured()},
      connections:rows.map(publicRecord) };
  }
  async saveWebsite(actor:string, value:unknown, current:()=>void) {
    const body=object(value);
    fields(body,["provider","label","account","token","operationId","shareWithFamily"]);
    if(typeof body.provider!=="string" || !Object.hasOwn(websiteOrigins,body.provider) ||
      typeof body.shareWithFamily!=="boolean") throw new ConnectionsError("invalid_website_request",400);
    const provider=body.provider as WebsiteProvider;
    const account=string(body.account,128), token=string(body.token,16384), label=string(body.label,120);
    if(provider==="cloudflare" && !/^[a-f0-9]{32}$/i.test(account)) throw new ConnectionsError("invalid_website_account_id",400);
    const id=connectionId(actor,operation(body.operationId)), origin=websiteOrigins[provider];
    return this.#owned(actor,id,current,async()=>{
      const prior=this.#store.get(actor,id), now=new Date(this.#now()).toISOString();
      const scopes=body.shareWithFamily ? ["website:publish","website:family"] : ["website:publish"];
      if(prior && (prior.origin!==origin || prior.account!==account || prior.label!==label ||
        JSON.stringify(prior.scopes)!==JSON.stringify(scopes))) throw new ConnectionsError("connection_operation_conflict",409);
      const row:ConnectionRecord={id,ownerProfileId:actor,kind:"password",label,account,origin,scopes,
        secretId:prior?.secretId??"",status:"connected",createdAt:prior?.createdAt??now,updatedAt:now};
      return {connection:publicRecord(await this.#commit(row,JSON.stringify({token}),current))};
    });
  }
  async website(actor:string, args:unknown, write:boolean, current:()=>void, signal?:AbortSignal) {
    const data=object(args), action=string(data.action,64);
    this.assertSecure(); current();
    if(!(write ? websiteWrites : websiteReads).includes(action)) throw new ConnectionsError("invalid_website_request",400);
    if(action==="connections") return {connections:this.websiteRows(actor).filter(row=>row.status==="connected").map(row=>({
      connectionId:row.id,label:row.label,owner:row.ownerProfileId,account:row.account,
      provider:row.origin===websiteOrigins.github?"github":"cloudflare",shared:row.scopes.includes("website:family")}))};
    const id=string(data.connectionId,128);
    const resolve=()=>{
      current();
      const row=this.websiteRows(actor).find(row=>row.id===id && row.status==="connected");
      if(!row) throw new ConnectionsError("website_connection_not_available",403);
      return row;
    };
    const row=resolve();
    const secret=object(JSON.parse(await this.#vault.read(row.secretId)));
    const check=()=>{const live=resolve(); if(live.secretId!==row.secretId || live.origin!==row.origin || live.account!==row.account)
      throw new ConnectionsError("website_connection_changed",409);};
    check();
    return callWebsiteProvider(row.origin===websiteOrigins.github?"github":"cloudflare",row.account!,string(secret.token,16384),data,{current:check,signal});
  }
  disconnectWebsite(actor:string,id:string,input:unknown,current:()=>void) {
    const row=this.#store.get(actor,id);
    if(!row?.scopes.includes("website:publish")) throw new ConnectionsError("connection_not_found",404);
    return this.disconnect(actor,id,input,current);
  }
  async savePassword(owner: string, input: unknown, current: () => void) {
    const body = object(input); fields(body, ["operationId", "label", "username", "password", "origin"]);
    const id = connectionId(owner, operation(body.operationId));
    const label = string(body.label, 120), username = string(body.username, 512), password = string(body.password, 16384), target = origin(body.origin);
    return this.#owned(owner, id, current, async () => {
      const prior = this.#store.get(owner, id);
      if (prior && (prior.kind !== "password" || prior.label !== label || prior.account !== username || prior.origin !== target))
        throw new ConnectionsError("connection_operation_conflict", 409);
      current(); const now = new Date(this.#now()).toISOString();
      const record: ConnectionRecord = { id, ownerProfileId: owner, kind: "password", label, account: username, origin: target, scopes: [], secretId: prior?.secretId ?? "",
        status: "connected", createdAt: prior?.createdAt ?? now, updatedAt: now };
      return { connection: publicRecord(await this.#commit(record, JSON.stringify({ username, password }), current)) };
    });
  }
  async editConnection(owner:string, id:string, input:unknown, current:()=>void, websiteOnly=false) {
    return this.#owned(owner,id,current,async()=>{
      const row=this.#store.get(owner,id);
      if (!row || row.kind!=="password" || row.status!=="connected") throw new ConnectionsError("connection_not_available",409);
      const website=row.scopes.includes("website:publish");
      if (websiteOnly && !website) throw new ConnectionsError("connection_not_found",404);
      const body=object(input);
      fields(body,website?["label","shareWithFamily","token"]:["label","username","password"]);
      const label=string(body.label,120);
      if (website && typeof body.shareWithFamily!=="boolean") throw new ConnectionsError("invalid_connection_request",400);
      const account=website?row.account:string(body.username,512);
      const scopes=website?(body.shareWithFamily?["website:publish","website:family"]:["website:publish"]):row.scopes;
      const next={...row,account,scopes,label,updatedAt:new Date(this.#now()).toISOString()};
      if (body.password!==undefined || body.token!==undefined || account!==row.account) {
        const previous=await this.#vault.read(row.secretId); current();
        const old=object(JSON.parse(previous));
        const value=website?{token:string(body.token,16384)}:{username:account,password:string(body.password??old.password,8192)};
        await this.#commit(next,JSON.stringify(value),current,{secretId:row.secretId,previous});
      } else this.#store.save(next);
      return {updated:true};
    });
  }
  async configureGoogle(owner: string, input: unknown, current: () => void) {
    const body = object(input); fields(body, ["operationId", "clientId", "clientSecret", "redirectUri"]);
    const normalizedSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
    if (!normalizedSecret) throw new ConnectionsError("invalid_google_client", 400);
    const id = connectionId(owner, operation(body.operationId)), clientId = string(body.clientId, 512), clientSecret = string(normalizedSecret, 4096), redirectUri = redirect(body.redirectUri);
    if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new ConnectionsError("invalid_google_client", 400);
    return this.#owned(owner, id, current, async () => {
      current(); const now = new Date(this.#now()).toISOString();
      const prior = this.#store.get(owner, id);
      if (prior && (prior.kind !== "google_client" || prior.clientId !== clientId || prior.redirectUri !== redirectUri)) throw new ConnectionsError("connection_operation_conflict", 409);
      const record: ConnectionRecord = { id, ownerProfileId: owner, label: "Google OAuth application", kind: "google_client", scopes: [], secretId: prior?.secretId ?? "",
        clientId, redirectUri, status: "connected", createdAt: prior?.createdAt ?? now, updatedAt: now };
      await this.#commit(record, JSON.stringify({ clientId, clientSecret, redirectUri }), current);
      for (const old of this.#store.list(owner).filter(item => item.kind === "google_client" && item.id !== id && item.status === "connected")) {
        current(); this.#store.save({ ...old, status: "disconnected", updatedAt: now });
      }
      return { configured: true, clientId, redirectUri };
    });
  }
  async startGoogle(owner: string, input: unknown, current: () => void) {
    const body = object(input); fields(body, ["operationId", "label", "expectedEmail", "preset", "permissions", "connectionId"]);
    const requestOperation=operation(body.operationId), label = string(body.label, 120), expectedEmail = string(body.expectedEmail, 320).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expectedEmail)) throw new ConnectionsError("invalid_google_request",400);
    const preset = "google_account";
    const legacy = body.preset;
    if (body.permissions === undefined && (typeof legacy !== "string" || !googleService(legacy) || !Object.hasOwn(presets, legacy)))
      throw new ConnectionsError("invalid_google_permissions",400);
    const requested = body.permissions === undefined ? presets[(legacy === "gmail_manage" ? "gmail_organize" : legacy) as GooglePreset] : chosenScopes(body.permissions);
    const matches = this.#store.list(owner).filter(row => row.kind === "google" && row.preset === preset &&
      row.status !== "disconnected" && row.account?.toLowerCase() === expectedEmail);
    const target = body.connectionId === undefined ? matches[0] : this.#store.get(owner,string(body.connectionId,128));
    if (body.connectionId !== undefined && (!target || target.kind !== "google" || target.preset !== preset || target.status === "disconnected" || target.account?.toLowerCase() !== expectedEmail))
      throw new ConnectionsError("connection_identity_mismatch",403);
    const health=this.#store.healthLink?.(owner);
    if(requested.includes(healthScopes[0]) && health && health.id!==target?.id)
      throw new ConnectionsError("fitbit_account_already_linked",409);
    if (matches.length > 1) throw new ConnectionsError("google_connection_ambiguous",409);
    if (this.#store.list(owner).some(row => row.kind === "google" && row.preset !== preset && row.status !== "disconnected" && row.account?.toLowerCase() === expectedEmail))
      throw new ConnectionsError("google_remove_old_connections",409);
    const id = target?.id ?? connectionId(owner,requestOperation);
    return this.#owned(owner, id, current, async () => {
      for (const [key, flow] of this.#flows) if (flow.expiresAt < this.#now() && flow.state !== "saving") this.#flows.delete(key);
      const existing = [...this.#flows.values()].find(flow => flow.owner === owner && flow.operationId === requestOperation);
      if (existing) {
        if (existing.connectionId!==id || existing.label !== label || JSON.stringify(existing.authorization.scopes) !== JSON.stringify(requested) || existing.preset !== preset || existing.authorization.expectedEmail !== expectedEmail)
          throw new ConnectionsError("connection_operation_conflict", 409);
        if (existing.state === "failed") throw new ConnectionsError("google_authorization_restart_required", 409);
        return { flowId: existing.id, authorizationUrl: existing.authorizationUrl, expiresAt: new Date(existing.expiresAt).toISOString() };
      }
      const client = this.#clients(owner).filter(item => item.status === "connected").at(-1);
      if (!client) throw new ConnectionsError("google_client_not_configured", 409);
      current(); const credentials = object(JSON.parse(await this.#vault.read(client.secretId))); current();
      let targetCredentialDigest:string|undefined;
      if (target?.secretId) {
        const stored=await this.#vault.read(target.secretId); current();
        targetCredentialDigest=createHash("sha256").update(stored).digest("hex");
        const saved = object(JSON.parse(stored));
        if (saved.type !== "google_oauth_v1" || saved.accountId !== target.accountId || saved.email !== target.account)
          throw new ConnectionsError("connection_identity_mismatch",403);
        if (requested.length === 0 && body.connectionId !== undefined && target.status === "connected") {
          this.#store.save({...target,label,updatedAt:new Date(this.#now()).toISOString()});
          return {updated:true};
        }
      }
      if (!requested.length && !target) throw new ConnectionsError("invalid_google_permissions",400);
      const authorization: GoogleAuthorization = { clientId: string(credentials.clientId, 512), clientSecret: string(credentials.clientSecret, 4096), redirectUri: redirect(credentials.redirectUri),
        state: randomBytes(32).toString("base64url"), verifier: randomBytes(48).toString("base64url"), nonce: randomBytes(32).toString("base64url"),
        existingOfflineGrant: target?.status==="connected", scopes: [...requested], expectedEmail };
      const authorizationUrl = await this.#google.authorizationUrl(authorization), flowId = randomBytes(24).toString("base64url"), expiresAt = this.#now() + 10 * 60_000;
      this.#flows.set(flowId, { operationId:requestOperation,...(target?{targetFingerprint:authorityFingerprint(target),targetCredentialDigest}:{}),id: flowId, owner, connectionId: id, label, preset, authorization, authorizationUrl, expiresAt, clientSecretId: client.secretId, assertCurrent: current, createdAt: target?.createdAt??new Date(this.#now()).toISOString(), state: "ready" });
      return { flowId, authorizationUrl, expiresAt: new Date(expiresAt).toISOString() };
    });
  }
  async completeGoogle(owner: string, input: unknown, current: () => void) {
    const body = object(input); fields(body, ["flowId", "callbackUrl"]);
    const flowId = string(body.flowId, 96), callback = string(body.callbackUrl, 8192);
    return this.#owned(owner, flowId, current, async () => {
      const flow = this.#flows.get(flowId);
      if (!flow || flow.owner !== owner || flow.expiresAt < this.#now() && flow.state !== "saving" && flow.state !== "complete")
        throw new ConnectionsError("google_authorization_expired", 409);
      return this.#owned(owner,"google-account:"+flow.authorization.expectedEmail,current,()=>this.#owned(owner,flow.connectionId,current,async()=>{
      if (flow.state === "complete") return { connection: publicRecord(this.#store.get(owner, flow.connectionId)!) };
      if (flow.state === "failed") throw new ConnectionsError("google_authorization_restart_required", 409);
      if (flow.state === "exchanging") throw new ConnectionsError("google_authorization_outcome_unknown", 409, "unknown");
      if (flow.state === "ready") {
        const prior=this.#store.get(owner,flow.connectionId);
        const duplicate = this.#store.list(owner).some(row => row.id !== flow.connectionId && row.kind === "google" && row.status !== "disconnected" && row.account?.toLowerCase() === flow.authorization.expectedEmail);
        if (duplicate) throw new ConnectionsError("google_connection_changed",409);
        if(flow.targetFingerprint&&(!prior||authorityFingerprint(prior)!==flow.targetFingerprint))throw new ConnectionsError('google_connection_changed',409);
        if(prior?.secretId){
          current();const previous=await this.#vault.read(prior.secretId);current();
          if (flow.targetCredentialDigest && createHash("sha256").update(previous).digest("hex")!==flow.targetCredentialDigest) throw new ConnectionsError("google_connection_changed",409);
          const saved=object(JSON.parse(previous));
          if(saved.type!=='google_oauth_v1'||saved.email!==prior.account||saved.accountId!==prior.accountId)throw new ConnectionsError('connection_identity_mismatch',403);
          flow.previousCredential=previous;flow.priorSecretId=prior.secretId;
        }
        let url: URL;
        try { url = new URL(callback); } catch { throw new ConnectionsError("invalid_google_callback", 400); }
        const expected = new URL(flow.authorization.redirectUri);
        if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.hash || url.username || url.password ||
          url.searchParams.getAll("state").length !== 1 || !equal(url.searchParams.get("state") ?? "", flow.authorization.state) ||
          url.searchParams.getAll("code").length !== 1 || url.searchParams.has("error")) throw new ConnectionsError("invalid_google_callback", 400);
        const code = string(url.searchParams.get("code"), 4096);
        current(); flow.assertCurrent(); flow.state = "exchanging";
        try {
          flow.grant = await this.#google.exchange(flow.authorization, code); current(); flow.assertCurrent();
          if ((prior?.accountId && flow.grant.accountId !== prior.accountId) || !equal(flow.grant.email.toLowerCase(), flow.authorization.expectedEmail)) throw new ConnectionsError("google_account_mismatch", 403);

          const linked=this.#store.healthLink?.(owner);
          const priorPin=flow.previousCredential ? object(JSON.parse(flow.previousCredential)).healthPin : undefined;
          if(linked?.id===flow.connectionId){
            if(typeof priorPin!=="string" || healthDigest(priorPin)!==linked.identityDigest || object(JSON.parse(flow.previousCredential!)).healthOwner!==owner)
              throw new ConnectionsError("fitbit_identity_mismatch",403);
            flow.healthPin=priorPin;
          }
          if(flow.authorization.scopes.includes(healthScopes[0])){
            if(linked && linked.id!==flow.connectionId)throw new ConnectionsError("fitbit_account_already_linked",409);
            const access=flow.grant.accessToken;
            if(!access || !this.#store.bindHealth)throw new ConnectionsError("fitbit_cloud_credentials_unavailable",503);
            const identity=await new GoogleHealthClient(async()=>access).getIdentity(access).catch(healthError);
            current();flow.assertCurrent();
            if(!identity.healthUserId || !identityMatches(identity,flow.healthPin??identity.healthUserId))
              throw new ConnectionsError("fitbit_identity_mismatch",403);
            flow.healthPin=identity.healthUserId;
          }
          delete flow.grant.accessToken;
          flow.state = "saving";
        } catch (error) { flow.state = "failed"; flow.grant = undefined; flow.previousCredential=undefined; throw error; }
      }
      const grant = flow.grant!;
      let refreshToken = grant.refreshToken;
      if (!refreshToken && flow.authorization.existingOfflineGrant && flow.previousCredential) {
        const existing = object(JSON.parse(flow.previousCredential));
        if (existing.clientId === flow.authorization.clientId && existing.accountId === grant.accountId)
          refreshToken = string(existing.refreshToken,16384);
      }
      if (!refreshToken) throw new ConnectionsError("google_grant_incomplete",409);
      const credential = JSON.stringify({ type: "google_oauth_v1", refreshToken, clientId: flow.authorization.clientId,
        ...(flow.healthPin?{healthPin:flow.healthPin,healthOwner:owner}:{}),
        email: grant.email, accountId: grant.accountId, scopes: grant.scopes, clientSecretId: flow.clientSecretId });
      current(); flow.assertCurrent(); const record: ConnectionRecord = { id: flow.connectionId, ownerProfileId: owner, label: flow.label, kind: "google", account: grant.email, accountId: grant.accountId,
        preset: flow.preset, scopes: grant.scopes, secretId: this.#store.get(owner, flow.connectionId)?.secretId ?? "", status: "connected", createdAt: flow.createdAt, updatedAt: new Date(this.#now()).toISOString() };
      const latest=this.#store.get(owner,flow.connectionId);
      if(flow.targetFingerprint&&(!latest||![flow.targetFingerprint,authorityFingerprint({...record,status:'unknown'})].includes(authorityFingerprint(latest))))throw new ConnectionsError('google_connection_changed',409);
      const replacement=flow.priorSecretId&&flow.previousCredential?{secretId:flow.priorSecretId,previous:flow.previousCredential}:undefined;
      const save=async()=>{
        if(flow.healthPin && this.#store.healthConflict?.(owner,record.id,healthDigest(flow.healthPin))){
          flow.state="failed";flow.grant=undefined;flow.previousCredential=undefined;
          throw new ConnectionsError("fitbit_binding_conflict",409);
        }
        const saved = await this.#commit(record, credential, current,replacement);
        if(flow.healthPin){
          const linked=this.#store.healthLink?.(owner);
          const healthOnly=(!flow.targetFingerprint || linked?.healthOnly===true) &&
            flow.authorization.scopes.every(scope=>healthScopes.includes(scope));
          try { this.#store.bindHealth!(owner,saved.id,healthDigest(flow.healthPin),healthOnly); }
          catch { flow.state="failed";flow.grant=undefined;flow.previousCredential=undefined;throw new ConnectionsError("fitbit_binding_conflict",409); }
        }
        flow.grant = undefined; flow.previousCredential=undefined; flow.authorization.clientSecret = ""; flow.authorization.verifier = ""; flow.state = "complete";
        return { connection: publicRecord(saved) };
      };
      // Serialize first-time Health links across profiles before changing a shared provider grant.
      return flow.healthPin ? this.#owned("health-bindings","enrollment",current,save) : save();
      }));
    });
  }
  async #commit(record: ConnectionRecord, value: string, current: () => void, replacement?:{secretId:string;previous:string}): Promise<ConnectionRecord> {
    const prior = this.#store.get(record.ownerProfileId, record.id);
    const sameResource = (item: ConnectionRecord) => item.kind === record.kind &&
      (record.kind === "password" ? item.account === record.account && item.origin === record.origin :
        record.kind === "google" ? item.account === record.account && item.preset === record.preset : item.clientId === record.clientId);
    if (this.#store.list(record.ownerProfileId).some(item => item.id !== record.id && item.status === "unknown" && !item.secretId && sameResource(item)))
      throw new ConnectionsError("connection_reconciliation_required", 409);
    if(replacement&&(!prior||prior.kind!==record.kind||prior.secretId!==replacement.secretId))throw new ConnectionsError('google_connection_changed',409);
    const allowCreate = !prior || !prior.secretId && prior.status === "disconnected";
    const pending = { ...record, status: "unknown" as const, ...(record.kind==="google"?{pendingCredentialDigest:createHash("sha256").update(value).digest("hex")}:{}) };
    current(); this.#store.save(pending);
    let committedToVault=false;
    try {
      const receipt = replacement?await this.#vault.replace(replacement.secretId,replacement.previous,value):await this.#vault.put(record.id, value, allowCreate); committedToVault=true; current();
      const committed = { ...record, secretId: receipt.secretId };
      this.#store.save(committed); return committed;
    } catch (error) {
      if(!committedToVault&&prior&&!allowCreate&&(error as {outcome?:string}).outcome==="not_sent"){current();this.#store.save(prior);}
      if (!committedToVault && allowCreate && (error as {outcome?: string}).outcome === "not_sent") {
        current(); this.#store.save({ ...pending, status: "disconnected" });
      }
      throw error;
    }
  }
  async disconnect(owner: string, id: string, input: unknown, current: () => void) {
    const body = object(input);
    fields(body, ["operationId", "action"]);
    operation(body.operationId);
    if (body.action !== undefined && body.action !== "removeDisconnected") throw new ConnectionsError("invalid_connection_request", 400);
    return this.#owned(owner, id, current, async () => {
      const record = this.#store.get(owner, id);
      if (body.action === "removeDisconnected") {
        if (!record) return { removed: true };
        if (record.kind === "google_client") throw new ConnectionsError("connection_not_found", 404);
        if (!this.#store.removeDisconnected(owner, id)) throw new ConnectionsError("connection_must_be_disconnected", 409);
        for (const [key, flow] of this.#flows) {
          if (flow.owner === owner && flow.connectionId === id) this.#flows.delete(key);
        }
        return { removed: true };
      }
      if (!record || record.kind === "google_client") throw new ConnectionsError("connection_not_found", 404);
      if (record.status !== "disconnected" && record.kind === "google") {
        current(); const grant = object(JSON.parse(await this.#vault.read(record.secretId))); current();
        await this.#google.revoke(string(grant.refreshToken, 16384));
      }
      const updated = { ...record, status: "disconnected" as const, updatedAt: new Date(this.#now()).toISOString() };
      current(); this.#store.save(updated); return { connection: publicRecord(updated) };
    });
  }
  async readDefaultGoogleEmail(owner:string,account:string,operation:GoogleReadOperation,input:unknown,current:()=>void,signal?:AbortSignal){
    if(!operation.startsWith('gmail.'))throw new ConnectionsError('connection_operation_not_allowed',403);
    return this.readGoogle(owner,this.#defaultGoogleEmail(owner,account,current),operation,input,current,signal);
  }
  async writeDefaultGoogleEmail(owner:string,account:string,operation:GoogleWriteOperation,input:unknown,current:()=>void,signal?:AbortSignal){
    if(!operation.startsWith('gmail.') || !googleWrites.has(operation))throw new ConnectionsError('connection_operation_not_allowed',403);
    return this.writeGoogle(owner,this.#defaultGoogleEmail(owner,account,current),operation,input,current,signal);
  }
  #defaultGoogleEmail(owner:string,configuredAccount:string,current:()=>void):string{
    this.assertSecure(); current();
    const account = typeof configuredAccount === "string" ? configuredAccount.trim().toLowerCase() : "";
    if (!account || account.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account))
      throw new ConnectionsError("google_default_mailbox_not_configured", 409);
    const matches = this.#store.list(owner).filter(item => item.ownerProfileId === owner && item.kind === "google" &&
      (item.preset==="google_account" || hasService(item,"gmail")) && typeof item.account === "string" && item.account.trim().toLowerCase() === account);
    current();
    // A refresh temporarily marks its binding unknown. It must not silently make
    // a different same-account grant become the default. Disconnected history is retained.
    const bindings = matches.filter(item => item.status !== "disconnected");
    if (bindings.length > 1) throw new ConnectionsError("google_default_mailbox_ambiguous", 409);
    const selected = bindings[0];
    if (!selected) throw new ConnectionsError(matches.length ? "google_default_mailbox_unavailable" : "google_default_mailbox_not_connected", 409);
    if (selected.status === "needs_reauthorization") throw new ConnectionsError("google_default_mailbox_needs_reauthorization", 409);
    if (selected.status !== "connected" && selected.status !== "unknown") throw new ConnectionsError("google_default_mailbox_unavailable", 409);

    current();
    return selected.id;
  }
  async verifyGoogleConnection(owner:string,id:string,current:()=>void) {
    await this.#owned(owner,id,current,async()=>{
      const row=this.#store.get(owner,id);
      if (!row || row.kind!=="google" || !["connected","unknown"].includes(row.status))
        throw new ConnectionsError("connection_not_available",409);
      if (row.status==="unknown") await this.#refreshGoogle(row,current);
    });
  }
  #householdCalendarConnection(binding:HouseholdCalendarBinding,current:()=>void):ConnectionRecord {
    this.assertSecure();current();
    const account=binding.account.trim().toLowerCase();
    if(!account||calendarId(binding.calendarId).toLowerCase()==="primary")throw new ConnectionsError("household_calendar_binding_invalid",503);
    const matches=this.#store.list(binding.ownerProfileId).filter(row=>row.ownerProfileId===binding.ownerProfileId&&
      row.kind==="google"&&(householdCalendarPreset(row.preset)||row.preset==="google_account")&&row.account?.trim().toLowerCase()===account&&row.status!=="disconnected");
    if(matches.length>1)throw new ConnectionsError("household_calendar_binding_ambiguous",409);
    const [selected]=matches;
    if (selected?.status === "needs_reauthorization") throw new ConnectionsError("google_refresh_grant_rejected",409);
    if(!selected||!selected.accountId||!selected.secretId)
      throw new ConnectionsError("household_calendar_not_connected",409);

    current();return selected;
  }
  async householdCalendarConnection(binding:HouseholdCalendarBinding,current:()=>void){
    const record = this.#householdCalendarConnection(binding,current);
    if (record.status === "unknown") {
      await this.#owned(binding.ownerProfileId,record.id,current,async()=>{
        const latest = this.#householdCalendarConnection(binding,current);
        if (latest.id !== record.id) throw new ConnectionsError("household_calendar_binding_changed",409);
        if (latest.status === "unknown") await this.#refreshGoogle(latest,current);
      });
    }
    return {id:householdCalendarConnectionId,connectionId:householdCalendarConnectionId,label:"Household Calendar",kind:"google",service:"calendar",access:googleAccess(record,"calendar"),status:"connected"};
  }
  #householdCalendarArgs(binding:HouseholdCalendarBinding,input:unknown){
    const body=object(input);
    if(body.calendarId!==undefined&&body.calendarId!==householdCalendarConnectionId)
      throw new ConnectionsError("household_calendar_target_mismatch",403);
    return {...body,calendarId:binding.calendarId};
  }
  async readHouseholdCalendar(binding:HouseholdCalendarBinding,operation:HouseholdCalendarRead,input:unknown,current:()=>void,signal?:AbortSignal){
    if(!Object.hasOwn(sharedCalendarReads,operation))throw new ConnectionsError("connection_operation_not_allowed",403);
    fields(object(input),sharedCalendarReads[operation]);
    if(operation==="calendar.calendars"){
      await this.householdCalendarConnection(binding,current);
      return {items:[{id:householdCalendarConnectionId,summary:"Household Calendar",accessRole:"writer"}]};
    }
    const body=this.#householdCalendarArgs(binding,input);
    const record=this.#householdCalendarConnection(binding,current);
    const result=await this.#executeGoogle(binding.ownerProfileId,record.id,operation,body,current,signal,false,{binding});
    return result.result;
  }
  async writeHouseholdCalendar(binding:HouseholdCalendarBinding,operation:HouseholdCalendarWrite,input:unknown,current:()=>void,
    allowedAttendees:readonly string[],signal?:AbortSignal){
    if(!sharedCalendarWrites.has(operation))throw new ConnectionsError("connection_operation_not_allowed",403);
    const body=googleWriteInput(operation,this.#householdCalendarArgs(binding,input));
    const record=this.#householdCalendarConnection(binding,current);
    const response=await this.#executeGoogle(binding.ownerProfileId,record.id,operation,body,current,signal,true,{binding});
    try{
      const envelope=object(response.result),effect=object(envelope.result),event=object(effect.event);
      if(envelope.state!=="committed"||typeof event.id!=="string"||!event.id)throw Error("missing provider receipt");
      return {...envelope,state:"committed" as const,eventId:providerId(event.id),result:{...effect,calendarId:householdCalendarConnectionId}};
    }catch{throw new ConnectionsError("google_write_outcome_unknown",503,"unknown");}
  }
  async readGoogle(owner:string,id:string,operation:GoogleReadOperation,input:unknown,current:()=>void,signal?:AbortSignal){return this.#executeGoogle(owner,id,operation,input,current,signal,false);}
  async writeGoogle(owner:string,id:string,operation:GoogleWriteOperation,input:unknown,current:()=>void,signal?:AbortSignal,attendees?:readonly string[]){return this.#executeGoogle(owner,id,operation,input,current,signal,true,undefined,attendees);}
  async #executeGoogle(owner:string,id:string,operation:GoogleReadOperation|GoogleWriteOperation,input:unknown,current:()=>void,signal:AbortSignal|undefined,write:boolean,
    household?:{binding:HouseholdCalendarBinding;attendees?:readonly string[]},attendees?:readonly string[]){
    if(write && !googleWrites.has(operation as GoogleWriteOperation))throw new ConnectionsError("connection_operation_not_allowed",403);
    return this.#owned(owner, id, current, async () => {
      const record = this.#store.get(owner, id);
      if (!record || record.kind !== "google" || !["connected","unknown"].includes(record.status))
        throw new ConnectionsError("connection_not_available",409);

      if(household&&this.#householdCalendarConnection(household.binding,current).id!==id)
        throw new ConnectionsError("household_calendar_binding_changed",409);

      if(write&&(!record.account||!record.accountId))throw new ConnectionsError('connection_identity_mismatch',403);
      if(write&&!this.#google.write)throw new ConnectionsError('connection_operation_unavailable',503);
      const readInput=write?googleWriteInput(operation as GoogleWriteOperation,input):operation==='gmail.get'?googleMessageReadInput(input):input;
      if (operation === "gmail.get" && (!record.account || !record.accountId)) throw new ConnectionsError("connection_identity_mismatch", 403);
      const accessToken = await this.#refreshGoogle(record,current);
      const context = {...(signal?{signal}:{}),messageScope: createHash("sha256").update(JSON.stringify({owner, connectionId: id, account: record.account!.trim().toLowerCase(), accountId: record.accountId})).digest("hex"),...(operation==="calendar.find_operation"?{operationKey:createHash("sha256").update(JSON.stringify([owner,id,object(readInput).operationId])).digest("hex")}: {})};
      const result = write?await this.#google.write!(accessToken,operation as GoogleWriteOperation,readInput,{from:record.account!,operationKey:createHash("sha256").update(JSON.stringify([owner,id,object(readInput).operationId])).digest("hex"),...(signal?{signal}:{}),...(record.preset!=="google_account" && attendees?{calendarAttendeeAllowlist:attendees}:{})}):await this.#google.read(accessToken, operation as GoogleReadOperation, readInput, context); current();
      return {connectionId: id, account: record.account, operation, untrusted: true, result};
    });
  }
  async #refreshGoogle(record:ConnectionRecord,current:()=>void,health?:{owner:string;digest:string}) {
    current();
    if (!record.secretId || !record.account || !record.accountId) throw new ConnectionsError("connection_reconciliation_required",409);
    const previous = await this.#vault.read(record.secretId); current();
    if(record.pendingCredentialDigest && createHash("sha256").update(previous).digest("hex")!==record.pendingCredentialDigest)
      throw new ConnectionsError("connection_reconciliation_required",409);
    const grant = object(JSON.parse(previous));
    if (grant.email !== record.account || grant.accountId !== record.accountId || grant.type !== "google_oauth_v1")
      throw new ConnectionsError("connection_identity_mismatch", 403);
    if(health && (grant.healthOwner!==health.owner || typeof grant.healthPin!=="string" || healthDigest(grant.healthPin)!==health.digest))
      throw new ConnectionsError("fitbit_identity_mismatch",403);
    const clientSecretId = string(grant.clientSecretId);
    if (!this.#clients(record.ownerProfileId).some(row => row.secretId === clientSecretId))
      throw new ConnectionsError("google_client_not_configured", 409);
    const config = object(JSON.parse(await this.#vault.read(clientSecretId))); current();
    const client = {clientId: string(config.clientId, 512), clientSecret: string(config.clientSecret, 4096), redirectUri: redirect(config.redirectUri)};
    if (client.clientId !== grant.clientId) throw new ConnectionsError("connection_identity_mismatch", 403);
    // Refresh can rotate a token. Persist uncertainty before crossing that provider boundary.
    current(); this.#store.save({...record, status: "unknown", updatedAt: new Date(this.#now()).toISOString()});
    let refreshed: Awaited<ReturnType<GoogleProvider["refresh"]>>;
    try {
      refreshed = await this.#google.refresh(client,string(grant.refreshToken,16384));
    } catch (error) {
      current();
      if (error instanceof ConnectionsError && error.code === "google_refresh_grant_rejected")
        this.#store.save({...record,status:"needs_reauthorization",updatedAt:new Date(this.#now()).toISOString()});
      throw error;
    }
    current();
    if (refreshed.refreshToken && refreshed.refreshToken !== grant.refreshToken) {
      const next=JSON.stringify({...grant,refreshToken:refreshed.refreshToken});
      this.#store.save({...record,status:"unknown",updatedAt:new Date(this.#now()).toISOString(),pendingCredentialDigest:createHash("sha256").update(next).digest("hex")});
      await this.#vault.replace(record.secretId, previous, next); current();
    }
    this.#store.save({...record, pendingCredentialDigest:undefined, status: "connected", updatedAt: new Date(this.#now()).toISOString()}); current();
    return refreshed.accessToken;
  }
  async acceptGoogleCallback(callbackUrl: string) {
    this.assertSecure();
    let url: URL;
    try { url = new URL(callbackUrl); } catch { throw new ConnectionsError("invalid_google_callback", 400); }
    const state = url.searchParams.get("state");
    if (!state || url.searchParams.getAll("state").length !== 1) throw new ConnectionsError("invalid_google_callback", 400);
    const flow = [...this.#flows.values()].find(item => equal(item.authorization.state, state));
    if (!flow) throw new ConnectionsError("google_authorization_expired", 409);
    flow.assertCurrent();
    return this.completeGoogle(flow.owner, { flowId: flow.id, callbackUrl }, flow.assertCurrent);
  }
  close() { this.#flows.clear(); }
}
