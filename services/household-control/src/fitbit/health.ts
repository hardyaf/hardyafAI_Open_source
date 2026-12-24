import { NativeDomainError } from "../domains/native-contracts.ts";

/** Google Health v4. The credential service verifies the bound identity first. */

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

// Google Health data point collections. The provider decides consent on each call.
// https://developers.google.com/health/data-types
const collections = {
  "active-energy-burned": "interval list reconcile daily",
  "active-minutes": "interval list reconcile daily",
  "active-zone-minutes": "interval list reconcile daily",
  "activity-level": "interval list reconcile",
  "altitude": "interval list reconcile daily",
  "blood-glucose": "sample list reconcile daily",
  "body-fat": "sample list reconcile daily",
  "calories-in-heart-rate-zone": "interval daily",
  "core-body-temperature": "sample list reconcile daily",
  "daily-heart-rate-variability": "daily list reconcile",
  "daily-heart-rate-zones": "daily list reconcile",
  "daily-oxygen-saturation": "daily list reconcile",
  "daily-respiratory-rate": "daily list reconcile",
  "daily-resting-heart-rate": "daily list reconcile",
  "daily-sleep-temperature-derivations": "daily list reconcile",
  "daily-vo2-max": "daily list reconcile",
  "distance": "interval list reconcile daily",
  "electrocardiogram": "session list",
  "exercise": "session list reconcile",
  "floors": "interval reconcile daily",
  "heart-rate": "sample list reconcile daily",
  "heart-rate-notification": "interval list beta",
  "heart-rate-variability": "sample list reconcile",
  "height": "sample list reconcile",
  "irregular-rhythm-notification": "session list",
  "mindfulness-session": "session list reconcile daily beta",
  "oxygen-saturation": "sample list reconcile",
  "respiratory-rate-sleep-summary": "sample list reconcile",
  "run-vo2-max": "sample list reconcile daily",
  "running-vertical-oscillation": "sample list reconcile daily beta",
  "sedentary-period": "interval list reconcile daily",
  "skin-temperature-sensors": "sample list beta",
  "sleep": "session list reconcile",
  "speed": "sample list reconcile daily beta",
  "step-cadence": "sample list reconcile daily beta",
  "steps": "interval list reconcile daily",
  "stride-length": "sample list reconcile daily beta",
  "swim-lengths-data": "interval list reconcile daily",
  "time-in-heart-rate-zone": "interval list reconcile daily",
  "total-calories": "interval daily",
  "vo2-max": "sample list reconcile",
  "weight": "sample list reconcile daily",
} as const;
export const trackerMetrics = [...Object.keys(collections), "devices", "exercise-route", "irn-profile"];
export const manualMetrics = ["exercise","sleep","weight","height","body-fat"];
type Params = Record<string,unknown>;
function badRequest(): never { throw new NativeDomainError("invalid_fitbit_request",400); }
function pointId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value)) badRequest();
  return value;
}
function fieldName(metric: string) { return metric.replace(/-([a-z])/g,(_,c)=>c.toUpperCase()); }
function timeValue(value: unknown) {
  if(typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
     !Number.isFinite(Date.parse(value)) || new Date(value.slice(0,10)).toISOString().slice(0,10)!==value.slice(0,10)) badRequest();
  const zone=value.slice(-6);
  const seconds=value.endsWith("Z")?0:(zone[0]==="-"?-1:1)*(Number(zone.slice(1,3))*3600+Number(zone.slice(-2))*60);
  return {time:new Date(value).toISOString(),offset:seconds+"s"};
}

function manualPoint(metric:string, args:Params) {
  const start=timeValue(args.startTime);
  const dataSource={recordingMethod:"MANUAL"};
  if(metric==="exercise" || metric==="sleep") {
    const end=timeValue(args.endTime);
    if(start.time>=end.time || args.value!==undefined)badRequest();
    const interval={startTime:start.time,startUtcOffset:start.offset,endTime:end.time,endUtcOffset:end.offset};
    if(metric==="sleep") {
      if(args.exerciseType!==undefined || args.displayName!==undefined || args.distanceMeters!==undefined)badRequest();
      return {dataSource,sleep:{interval}};
    }
    const {exerciseType,displayName,distanceMeters}=args;
    if(typeof exerciseType!=="string" || !/^[A-Z][A-Z_0-9]{0,79}$/.test(exerciseType) ||
       (displayName!==undefined && (typeof displayName!=="string" || !displayName.trim() || displayName.length>120)))badRequest();
    if(distanceMeters!==undefined && (typeof distanceMeters!=="number" || !Number.isSafeInteger(Math.round(distanceMeters*1000)) || distanceMeters<0))badRequest();
    const metricsSummary=typeof distanceMeters==="number"?{distanceMillimeters:Math.round(distanceMeters*1000)}:{};
    return {dataSource,exercise:{interval,exerciseType,displayName:displayName??exerciseType,metricsSummary}};
  }
  const value=args.value;
  if(typeof value!=="number" || !Number.isFinite(value) || value<0 || args.endTime!==undefined ||
    args.exerciseType!==undefined || args.displayName!==undefined || args.distanceMeters!==undefined)badRequest();
  const sampleTime={physicalTime:start.time,utcOffset:start.offset};
  const measure=metric==="weight"?{weightGrams:value*1000}:metric==="height"?{heightMillimeters:String(Math.round(value*10))}:{percentage:value};
  return {dataSource,[fieldName(metric)]:{sampleTime,...measure}};
}

export function healthWindow(zone:string,days:number,now:Date,endDate:unknown) {
  if(endDate===undefined)return civilRange(zone,days,now);
  if(typeof endDate!=="string" || !/^\d{4}-\d\d-\d\d$/.test(endDate))badRequest();
  const date=new Date(endDate+"T00:00:00Z");
  if(!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==endDate)badRequest();
  return {...civilRange("UTC",days,date),timeZone:zone};
}

function midnight(date:string,zone:string) {
  const format=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const utc=Date.parse(date+"T00:00:00Z");
  let ms=utc;
  for(let i=0;i<3;i++)ms+=utc-Date.parse(format.format(ms).replace(" ","T")+"Z");
  return new Date(ms).toISOString();
}

export class GoogleHealthClient implements FitbitHealthPort {
  private readonly fetcher: typeof fetch;
  private readonly tokenProvider: (profileId: string) => Promise<string>;
  constructor(tokenProvider: (profileId: string) => Promise<string>, fetcher?: typeof fetch) {
    this.tokenProvider = tokenProvider;
    this.fetcher = fetcher ?? fetch;
  }
  accessToken(profileId: string): Promise<string> { return this.tokenProvider(profileId); }
  private async call(method: string, url: string, accessToken: string, body?: unknown, media=false, writing=false): Promise<unknown> {
    if (!accessToken) throw new NativeDomainError("fitbit_cloud_credentials_unavailable", 503);
    const uncertain=()=>new NativeDomainError("fitbit_write_outcome_unknown",503,"unknown");
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method, redirect:"error", signal:AbortSignal.timeout(10_000),
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { if(writing)throw uncertain(); throw new NativeDomainError("fitbit_cloud_read_failed", 503); }
    if (!response.ok) {
      await response.body?.cancel().catch(()=>{});
      // Provider error bodies are never surfaced; they can contain account detail.
      const denied = response.status === 401 || response.status === 403;
      if(writing){
        if(response.status>=500 || response.status===408)throw uncertain();
        throw new NativeDomainError(denied?"fitbit_write_denied":"fitbit_write_rejected",denied?403:400);
      }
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
        if (size > (media?16:2) * 1024 * 1024) { await reader.cancel(); invalid(); }
        chunks.push(chunk.value);
      }
      const text=Buffer.concat(chunks).toString("utf8");
      return media?text:JSON.parse(text);
    } catch { if(writing)throw uncertain();invalid(); }
  }
  async measurements(token:string, metric:string, range:FitbitCivilRange, source:string, args:Params) {
    const {pageToken,pointId:id}=args;
    const offset=args.offset??0;
    if(typeof offset!=="number" || !Number.isSafeInteger(offset) || offset<0 ||
        (pageToken!==undefined && (typeof pageToken!=="string" || !pageToken || pageToken.length>4096)))badRequest();
    const root="https://health.googleapis.com/v4/users/me/";
    if(metric==="exercise-route"){
      const url=root+"dataTypes/exercise/dataPoints/"+pointId(id)+":exportExerciseTcx?alt=media";
      const tcx=await this.call("GET",url,token,undefined,true) as string;
      if(!/<(?:\w+:)?TrainingCenterDatabase\b/.test(tcx) || offset>=tcx.length)invalid();
      const chunk=tcx.slice(offset,offset+12000);
      return {metric,pointId:id,offset,tcx:chunk,nextOffset:offset+chunk.length<tcx.length?offset+chunk.length:null,untrusted:true};
    }
    if(metric==="irn-profile"){
      const {name,...profile}=await this.call("GET",root+"irnProfile",token) as Params;
      return {metric,profile,untrusted:true};
    }
    if(!Object.hasOwn(collections,metric))badRequest();
    const [kind,...views]=collections[metric as keyof typeof collections].split(" ");
    const view=args.view??(metric==="sleep"?"reconcile":source==="self-sources" && views.includes("list")?"list":views.includes("daily")?"daily":"list");
    if(typeof view!=="string" || !["daily","list","reconcile"].includes(view) || !views.includes(view))badRequest();
    const version=views.includes("beta")?"v4beta":"v4";
    const url="https://health.googleapis.com/"+version+"/users/me/dataTypes/"+metric+"/dataPoints";
    const dataSourceFamily="users/me/dataSourceFamilies/"+source;
    let response:Params;
    const meta={metric,view,range,sourceFamily:source,version,untrusted:true};
    if(view==="daily"){
      const short=["heart-rate","active-minutes","total-calories","calories-in-heart-rate-zone"].includes(metric);
      const days=(Date.parse(range.endDateExclusive)-Date.parse(range.startDate))/86400000;
      if(short && days>14)throw new NativeDomainError("fitbit_daily_window_max_14_days");
      response=await this.call("POST",url+":dailyRollUp",token,{
        range:{start:civilPoint(range.startDate),end:civilPoint(range.endDateExclusive)},windowSizeDays:1,dataSourceFamily,pageToken
      }) as Params;
    }else{
      const key=metric.replaceAll("-","_");
      const time=kind==="daily"?"date":kind==="sample"?"sample_time.civil_time":metric==="sleep"?"interval.civil_end_time":"interval.civil_start_time";
      const field=key+"."+time;
      const filter=metric==="electrocardiogram"?'electrocardiogram.interval.start_time >= "'+midnight(range.startDate,range.timeZone)+'"':
        field+' >= "'+range.startDate+'" AND '+field+' < "'+range.endDateExclusive+'"';
      const params=new URLSearchParams({filter,pageSize:metric==="electrocardiogram"?"1":"25"});
      if(metric==="sleep" && view==="list"){
        if(source!=="all-sources")throw new NativeDomainError("fitbit_sleep_list_requires_all_sources");
      }else params.set("dataSourceFamily",dataSourceFamily);
      if(pageToken)params.set("pageToken",pageToken);
      response=await this.call("GET",url+(view==="reconcile"?":reconcile":"")+"?"+params,token) as Params;
    }
    if(!response || typeof response!=="object" || Array.isArray(response))invalid();
    const next=response.nextPageToken;
    if(next!==undefined && (typeof next!=="string" || next.length>4096))invalid();
    const listKey=view==="daily"?"rollupDataPoints":"dataPoints";
    const items=response[listKey]??[];
    if(!Array.isArray(items) || !(listKey in response) && Object.keys(response).some(k=>k!=="nextPageToken"))invalid();
    const points=[];
    for(const item of items){
      if(!item || typeof item!=="object" || Array.isArray(item))invalid();
      if(view==="daily"){points.push(item);continue;}
      const key=fieldName(metric),data=item[key];
      if(!data || typeof data!=="object" || Array.isArray(data))invalid();
      const name=item.name??item.dataPointName;
      const id=typeof name==="string"?name.split("/").at(-1):undefined;
      if(metric==="electrocardiogram"){
        const start=Date.parse(data.interval?.startTime);
        if(!Number.isFinite(start))invalid();
        // ECG supports only a lower bound. Enforce the exclusive end locally.
        if(start<Date.parse(midnight(range.startDate,range.timeZone)) || start>=Date.parse(midnight(range.endDateExclusive,range.timeZone)))continue;
        if(Array.isArray(data.waveformSamples)){
          const samples=data.waveformSamples;
          const chunk=args.offset===undefined?[]:samples.slice(offset,offset+800);
          delete data.waveformSamples;
          data.waveform={sampleCount:samples.length,offset,samples:chunk,nextOffset:offset+chunk.length<samples.length?offset+chunk.length:null};
        }
      }
      points.push({pointId:id,[key]:data,recordingMethod:item.dataSource?.recordingMethod});
    }
    return {...meta,points,complete:!next,nextPageToken:next||undefined};
  }

  async manualEntry(token:string,args:Params) {
    const {metric,action}=args;
    if(typeof metric!=="string" || !manualMetrics.includes(metric) ||
        (action!=="create" && action!=="update" && action!=="delete"))badRequest();
    const parent="users/me/dataTypes/"+metric+"/dataPoints";
    const name=action==="create"?undefined:parent+"/"+pointId(args.pointId);
    if(action==="create" && args.pointId!==undefined)badRequest();
    if(action==="delete" && ["startTime","endTime","value","exerciseType","displayName","distanceMeters"].some(k=>args[k]!==undefined))badRequest();
    const body=action==="delete"?{names:[name]}:{...manualPoint(metric,args),name};
    const url="https://health.googleapis.com/v4/"+(action==="delete"?parent+":batchDelete":name??parent);
    const operation=await this.call(action==="update"?"PATCH":"POST",url,token,body,false,true) as Params;
    if(!operation || typeof operation!=="object" || Array.isArray(operation))
      throw new NativeDomainError("fitbit_write_outcome_unknown",503,"unknown");
    if(operation.error)throw new NativeDomainError("fitbit_write_rejected",409);
    const result=operation.response as Params|undefined;
    const returned=typeof result?.name==="string"?result.name.split("/").at(-1):args.pointId;
    return {metric,action,pointId:returned,state:operation.done===true?"completed":"pending",verifyByReading:true};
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
