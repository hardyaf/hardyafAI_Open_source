import { NativeDomainError } from "../domains/native-contracts.ts";

/**
 * Google Health v4 read-only client for Fitbit cloud data.
 * See docs/fitbit-health-data.md for the provider contract.
 * Read-only scopes only. The identity returned by users/me/identity is
 * pinned against the protected binding before any data is presented.
 * Request and response shapes follow the v4 dailyRollUp contract.
 * Account-specific acceptance still requires consent and live data.
 */

export type FitbitHealthSourceFamily = "all-sources" | "google-wearables";

export type FitbitHealthIdentity = { healthUserId?: string };

export type FitbitCivilRange = { startDate: string; endDateExclusive: string; timeZone: string };

export interface FitbitHealthPort {
  /** Fresh access token for the profile's bound account from the trusted credential store. Never logged. */
  accessToken(profileId: string): Promise<string>;
  getIdentity(accessToken: string): Promise<FitbitHealthIdentity>;
  listPairedDevices(accessToken: string): Promise<unknown>;
  stepsDailyRollUp(accessToken: string, range: FitbitCivilRange, sourceFamily: FitbitHealthSourceFamily): Promise<unknown>;
}

/** Current civil date (YYYY-MM-DD) in the given IANA time zone. */
export function civilToday(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(parts)) throw new NativeDomainError("fitbit_cloud_range_invalid", 503);
  return parts;
}

/**
 * Closed-open civil calendar range: midnight on the first date through
 * midnight after the final date (docs semantics). At most 30 days for the
 * initial views; the API itself allows up to 90 for steps.
 */
export function civilRange(timeZone: string, days: number, now = new Date()): FitbitCivilRange {
  if (!Number.isSafeInteger(days) || days < 1 || days > 30) throw new NativeDomainError("invalid_integer");
  const finalDate = civilToday(timeZone, now);
  const finalEpoch = Date.parse(finalDate + "T00:00:00Z");
  if (!Number.isFinite(finalEpoch)) throw new NativeDomainError("fitbit_cloud_range_invalid", 503);
  const startDate = new Date(finalEpoch - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const endDateExclusive = new Date(finalEpoch + 86_400_000).toISOString().slice(0, 10);
  return { startDate, endDateExclusive, timeZone };
}

/** Google Health identifiers are opaque and case-sensitive. */
export function identityMatches(identity: FitbitHealthIdentity | null | undefined, expected: string): boolean {
  return /^[A-Za-z0-9-]{1,63}$/.test(expected) && identity?.healthUserId === expected;
}

function invalid(): never { throw new NativeDomainError("fitbit_cloud_read_failed", 503); }

function rows(value: unknown, key: string): Record<string,unknown>[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const root = value as Record<string,unknown>;
  // A partial page must never appear to be a complete total.
  if (root.nextPageToken) invalid();
  const list = root[key];
  if (list === undefined && !Object.keys(root).length) return [];
  if (!Array.isArray(list) || list.some(r => !r || typeof r !== "object" || Array.isArray(r))) invalid();
  return list;
}

export function projectDevices(value: unknown) {
  return rows(value,"pairedDevices").map(item => ({
    model: typeof item.deviceVersion === "string" ? item.deviceVersion.slice(0,100) : undefined,
    lastSyncTime: typeof item.lastSyncTime === "string" && Number.isFinite(Date.parse(item.lastSyncTime))
      ? item.lastSyncTime : undefined,
  }));
}

function civilPoint(text: string) {
  const [year,month,day]=text.split("-").map(Number);
  return {date:{year,month,day}};
}

export function projectSteps(value: unknown, range?: FitbitCivilRange) {
  const seen = new Set<string>();
  let total = 0;
  const days = rows(value,"rollupDataPoints").flatMap(row => {
    const point = row.civilStartTime as ReturnType<typeof civilPoint> | undefined;
    const {year,month,day} = point?.date ?? {};
    if (![year,month,day].every(Number.isInteger)) invalid();
    const date = [year,String(month).padStart(2,"0"),String(day).padStart(2,"0")].join("-");
    const parsed = Date.parse(date+"T00:00:00Z");
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0,10)!==date ||
        seen.has(date) || range && (date<range.startDate || date>=range.endDateExclusive)) invalid();
    seen.add(date);
    // Google can return the civil interval without a rollup value for an unworn day.
    if (row.steps === undefined) return [];
    const raw = (row.steps as {countSum?:unknown})?.countSum;
    if (typeof raw!=="string" || !/^[0-9]{1,16}$/.test(raw)) invalid();
    const count = Number(raw);
    total += count;
    if (!Number.isSafeInteger(total)) invalid();
    return [{date,count}];
  });
  days.sort((left,right)=>left.date.localeCompare(right.date));
  return {countSum:days.length ? total : null, days};
}

export class GoogleHealthClient implements FitbitHealthPort {
  private readonly fetcher: typeof fetch;
  private readonly tokenProvider: (profileId: string) => Promise<string>;
  constructor(tokenProvider: (profileId: string) => Promise<string>, fetcher?: typeof fetch) {
    this.tokenProvider = tokenProvider;
    this.fetcher = fetcher ?? fetch;
  }
  accessToken(profileId: string): Promise<string> { return this.tokenProvider(profileId); }
  private async call(method: string, url: string, accessToken: string, body?: unknown): Promise<unknown> {
    if (!accessToken) throw new NativeDomainError("fitbit_cloud_credentials_unavailable", 503);
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method, redirect:"error", signal:AbortSignal.timeout(10_000),
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new NativeDomainError("fitbit_cloud_read_failed", 503); }
    if (!response.ok) {
      await response.body?.cancel().catch(()=>{});
      // Provider error bodies are never surfaced; they can contain account detail.
      const denied = response.status === 401 || response.status === 403;
      throw new NativeDomainError(denied ? "fitbit_cloud_read_denied" : "fitbit_cloud_read_failed", denied ? 403 : 503);
    }
    try {
      const reader = response.body?.getReader();
      if (!reader) invalid();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 2 * 1024 * 1024) { await reader.cancel(); invalid(); }
        chunks.push(chunk.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { invalid(); }
  }
  async getIdentity(accessToken: string): Promise<FitbitHealthIdentity> {
    const value = await this.call("GET", "https://health.googleapis.com/v4/users/me/identity", accessToken) as Record<string, unknown> | null;
    return { healthUserId: typeof value?.healthUserId === "string" ? value.healthUserId : undefined };
  }
  async listPairedDevices(accessToken: string): Promise<unknown> {
    return this.call("GET", "https://health.googleapis.com/v4/users/me/pairedDevices", accessToken);
  }
  async stepsDailyRollUp(accessToken: string, range: FitbitCivilRange, sourceFamily: FitbitHealthSourceFamily): Promise<unknown> {
    // Closed-open civil range with the chosen source family labeled explicitly (docs semantics).
    return this.call("POST", "https://health.googleapis.com/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp", accessToken, {
      range: {start:civilPoint(range.startDate), end:civilPoint(range.endDateExclusive)},
      windowSizeDays: 1,
      dataSourceFamily: "users/me/dataSourceFamilies/" + sourceFamily,
    });
  }
}
