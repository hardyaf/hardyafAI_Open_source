import { isIP } from "node:net";
export type GooglePreset = "google_account" | "gmail_read" | "gmail_manage" | "gmail_organize" | "calendar_read" | "calendar_manage" | "household_calendar_manage" | "household_calendar_read";
export type ConnectionStatus = "connected" | "disconnected" | "needs_reauthorization" | "unknown";
export type ConnectionRecord = {
  id: string; ownerProfileId: string; label: string; kind: "password" | "google" | "google_client";
  account?: string; accountId?: string; origin?: string; preset?: GooglePreset; scopes: string[];
  pendingCredentialDigest?: string; secretId: string; status: ConnectionStatus; createdAt: string; updatedAt: string;
  clientId?: string; redirectUri?: string;
};
/** The existing household database owns non-secret connection metadata. */
export interface ConnectionsStore {
  healthLink?(owner: string): {id:string; identityDigest:string; healthOnly:boolean} | undefined;
  healthConflict?(owner:string,id:string,digest:string):boolean;
  bindHealth?(owner:string, id:string, identityDigest:string, healthOnly:boolean): void;
  list(ownerProfileId: string): ConnectionRecord[];
  get(ownerProfileId: string, id: string): ConnectionRecord | undefined;
  save(record: ConnectionRecord): void;
  sharedWebsiteConnections?(): ConnectionRecord[];
  removeDisconnected(ownerProfileId: string, id: string): boolean;
}
export type VaultReceipt = { secretId: string; revision: string };
export interface ConnectionVault {
  configured(): Promise<boolean>;
  bootstrap(input: { accessToken: string; organizationId: string; projectId: string }): Promise<void>;
  put(key: string, value: string, allowCreate: boolean): Promise<VaultReceipt>;
  read(secretId: string): Promise<string>;
  replace(secretId: string, previous: string, value: string): Promise<VaultReceipt>;
}
export type GoogleAuthorization = {
  clientId: string; clientSecret: string; redirectUri: string;
  existingOfflineGrant?: boolean; state: string; verifier: string; nonce: string; scopes: string[]; expectedEmail: string;
};
export type GoogleGrant = { accessToken?: string; refreshToken?: string; email: string; accountId: string; scopes: string[] };
export type GoogleReadOperation = "gmail.search" | "gmail.get" | "gmail.drafts.list" | "gmail.drafts.get" | "gmail.profile" | "gmail.history" | "gmail.thread" | "gmail.filters.list" | "gmail.labels.list" | "calendar.list" | "calendar.get" | "calendar.calendars" | "calendar.find_operation";
import type {GoogleWriteOperation} from '../domains/google/write-input.ts';
export type {GoogleWriteOperation} from '../domains/google/write-input.ts';
export type GoogleWriteContext = {from:string;operationKey:string;signal?:AbortSignal;calendarAttendeeAllowlist?:readonly string[]};
/** Trusted credential-service context; never accepted from tool or IPC input. */
export type GoogleReadContext = { messageScope: string; operationKey?:string; signal?:AbortSignal };
export interface GoogleProvider {
  gog?(token:string,input:import("../domain-runtime/gog-runner.ts").GogRequest,url:URL,signal?:AbortSignal):Promise<import("../domain-runtime/gog-runner.ts").GogResponse>;
  authorizationUrl(input: GoogleAuthorization): Promise<string>;
  exchange(input: GoogleAuthorization, code: string): Promise<GoogleGrant>;
  write?(accessToken:string,operation:GoogleWriteOperation,input:unknown,context:GoogleWriteContext):Promise<unknown>;
  revoke(refreshToken: string): Promise<void>;
  refresh(client: {clientId: string;clientSecret: string;redirectUri: string}, refreshToken: string): Promise<{accessToken: string;refreshToken?: string}>;
  read(accessToken: string, operation: GoogleReadOperation, input: unknown, context?: GoogleReadContext): Promise<unknown>;
}
export class ConnectionsError extends Error {
  readonly code: string; readonly statusCode: number; readonly outcome: string;
  constructor(code: string, statusCode = 503, outcome = "not_sent") {
    super(code); this.code = code; this.statusCode = statusCode; this.outcome = outcome;
  }
}
export const presets: Record<GooglePreset, string[]> = {
  google_account: [],
  gmail_read: ["https://www.googleapis.com/auth/gmail.readonly"],
  gmail_organize: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.settings.basic"],
  gmail_manage: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.modify"],
  calendar_manage: ["https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.events"],
  calendar_read: ["https://www.googleapis.com/auth/calendar.readonly"],
  household_calendar_read: ["https://www.googleapis.com/auth/calendar.readonly"],
  household_calendar_manage: ["https://www.googleapis.com/auth/calendar.events"],
};
export function householdCalendarPreset(preset:unknown){return preset==="household_calendar_manage" || preset==="household_calendar_read";}
export function googleService(preset:unknown):"gmail"|"calendar"|undefined {
  return typeof preset==='string'&&preset.startsWith('gmail_')?'gmail':typeof preset==='string'&&(preset.startsWith('calendar_')||householdCalendarPreset(preset))?'calendar':undefined;
}
export type GoogleService = "gmail" | "calendar";
export const googleServices: GoogleService[] = ["gmail","calendar"];
type AccountScopes = Pick<ConnectionRecord,"scopes"|"preset">;

export function coversScope(granted: readonly string[], scope: string) {
  return granted.includes(scope) ||
    (scope === presets.gmail_read[0] && granted.includes(presets.gmail_organize[0]));
}

export function hasService(row: AccountScopes, service: string) {
  if (row.preset !== "google_account") return googleService(row.preset) === service;
  if (service === "gmail") return coversScope(row.scopes, presets.gmail_read[0]);
  return service === "calendar" && presets.calendar_manage.some(scope => row.scopes.includes(scope));
}

const basicHealthScopes = [
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  "https://www.googleapis.com/auth/googlehealth.settings.readonly",
];
const trackerScopes = [...basicHealthScopes, ...[
  "health_metrics_and_measurements", "sleep", "ecg", "irn", "location", "mindfulness",
].map(name => "https://www.googleapis.com/auth/googlehealth." + name + ".readonly")];
const manualScopes = ["activity_and_fitness","sleep","health_metrics_and_measurements"]
  .map(name => "https://www.googleapis.com/auth/googlehealth." + name + ".writeonly");
export const healthScopes = [...trackerScopes, ...manualScopes];

// Report provider metadata for the editor. Google decides each request.
export function healthAccess(scopes: string[]) {
  if (manualScopes.some(scope => scopes.includes(scope))) return "write";
  return trackerScopes.slice(basicHealthScopes.length).some(scope => scopes.includes(scope)) ? "tracker" : "read";
}
export function chosenScopes(value: unknown): string[] {
  const input = object(value);
  fields(input, [...googleServices,"health"]);
  const scopes: string[] = [];
  switch (input.health) {
    case undefined: case "off": break;
    case "read": scopes.push(...basicHealthScopes); break;
    case "tracker": scopes.push(...trackerScopes); break;
    case "write": scopes.push(...healthScopes); break;
    default: throw new ConnectionsError("invalid_google_permissions",400);
  }
  for (const service of googleServices) {
    const level = input[service];
    if (level === "off") continue;
    if (level !== "read" && level !== "write") throw new ConnectionsError("invalid_google_permissions", 400);
    const preset = service === "gmail" ? (level === "read" ? "gmail_read" : "gmail_organize")
      : (level === "read" ? "calendar_read" : "calendar_manage");
    scopes.push(...presets[preset]);
  }
  return scopes;
}

export function googleAccess(record: AccountScopes, service = googleService(record.preset)):'read'|'write' {
  if (record.preset === "google_account") {
    const write = service === "gmail" ? presets.gmail_organize[0] : service === "calendar" ? presets.household_calendar_manage[0] : undefined;
    return write && record.scopes.includes(write) ? "write" : "read";
  }
  if (record.preset === 'gmail_organize' && presets.gmail_organize.every(scope => record.scopes.includes(scope))) return 'write';
  if ((record.preset === 'calendar_manage' || record.preset === 'household_calendar_manage') &&
      record.scopes.includes(presets.household_calendar_manage[0])) return 'write';
  return 'read';
}
// This adapter implements these operations. Google checks the access token for each call.
export const googleWrites = new Set<GoogleWriteOperation>([
  "gmail.filter.create","gmail.filter.delete","gmail.draft.save","gmail.draft.delete",
  "gmail.label.save","gmail.label.delete","gmail.modify","gmail.trash",
  "calendar.create","calendar.update","calendar.delete",
]);
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConnectionsError("invalid_connection_request", 400);
  return value as Record<string, unknown>;
}
export function fields(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new ConnectionsError("invalid_connection_request", 400);
}
export function string(value: unknown, maximum = 256): string {
  if (typeof value !== "string" || !value.length || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value))
    throw new ConnectionsError("invalid_connection_request", 400);
  return value;
}
export function operation(value: unknown): string {
  const result = string(value, 96);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,95}$/.test(result)) throw new ConnectionsError("invalid_connection_request", 400);
  return result;
}
export function origin(value: unknown): string {
  let url: URL;
  try { url = new URL(string(value, 512)); } catch { throw new ConnectionsError("invalid_connection_origin", 400); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname))
    throw new ConnectionsError("invalid_connection_origin", 400);
  return url.origin;
}
export function redirect(value: unknown): string {
  let url: URL;
  try { url = new URL(string(value, 1024)); } catch { throw new ConnectionsError("invalid_google_redirect", 400); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || (!loopback && isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) || url.username || url.password || url.search || url.hash)
    throw new ConnectionsError("invalid_google_redirect", 400);
  return url.href;
}
