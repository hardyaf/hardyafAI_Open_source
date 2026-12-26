import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fitbitTools, FitbitDomain } from "../src/fitbit/domain.ts";
import { domainCatalog } from "../src/domain-runtime/catalog.ts";
import { NativeDomainError } from "../src/domains/native-contracts.ts";
import { civilRange, civilToday, identityMatches, projectDevices, projectSteps, GoogleHealthClient } from "../src/fitbit/health.ts";

const ctx = (profileId: string, audience: "private" | "household" = "private") => ({
  profileId, agentId: "belle", sessionKey: "agent:belle:hardy-home:conv-1", conversationId: "conv-1",
  audience, allowedScopes: audience === "household" ? ["personal", "household"] as const : ["personal"] as const,
  authorizedAttendees: [] as string[], assertCurrent() {},
});

const snap = (phase = "running") => ({ version: 1, ok: true, phase, sessionId: "a".repeat(32),
  startedAt: "2026-12-20T20:00:00Z", endsAt: "2026-12-20T20:20:00Z",
  account: "must-not-leak@example.invalid", path: "/private/host/path", steps: 12345 });

type RunnerCall = { binary: string; args: readonly string[]; env?: Record<string, string>; effect?: boolean };
function fakeRunner(result: unknown | ((action: string) => unknown)) {
  const calls: RunnerCall[] = [];
  return { calls, async runJson(binary: string, args: readonly string[], options: Record<string, unknown>) {
    calls.push({ binary, args, env: options.env as Record<string, string> | undefined, effect: options.effect as boolean | undefined });
    const value = typeof result === "function" ? (result as (action: string) => unknown)(String(args[0])) : result;
    if (value instanceof Error) throw value;
    return value;
  } };
}

const config = { controller: "/fixture/controller", locationLabel: "the home server",
  profiles: { belle: { guestId: "guest1" as const } } };

test("fitbit tool descriptors match the conversational surface", () => {
  assert.deepEqual(fitbitTools.map(tool => tool.name), ["household_fitbit_status", "household_fitbit_sync", "household_fitbit_stats"]);
  assert.equal(fitbitTools[0].effect, "read");
  assert.equal(fitbitTools[0].capability, "fitbit.read");
  assert.equal(fitbitTools[1].effect, "write");
  assert.equal(fitbitTools[1].capability, "fitbit.control");
  assert.equal(fitbitTools[2].effect, "read");
  assert.deepEqual((fitbitTools[1].inputSchema as Record<string, unknown>).required, ["action", "operationId"]);
});

test("catalog registers the fitbit domain tools", () => {
  const registered = domainCatalog.filter(tool => tool.domain === "fitbit");
  assert.deepEqual(registered.map(tool => tool.nativeName).sort(),
    ["household_fitbit_stats", "household_fitbit_status", "household_fitbit_sync"]);
});

test("plugin manifest advertises the fitbit tools", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../plugins/household-domains/openclaw.plugin.json", import.meta.url), "utf8")) as
    { contracts: { tools: string[] }; toolMetadata: Record<string, unknown> };
  for (const name of ["household_fitbit_status", "household_fitbit_sync", "household_fitbit_stats"]) {
    assert.ok(manifest.contracts.tools.includes(name), name + " missing from contracts.tools");
    assert.ok(name in manifest.toolMetadata, name + " missing from toolMetadata");
  }
});

test("status returns the sanitized snapshot for the bound profile", async () => {
  const runner = fakeRunner(snap("idle"));
  const domain = new FitbitDomain(config, runner);
  const result = await domain.execute("household_fitbit_status", {}, ctx("belle")) as { fitbit: Record<string, unknown> };
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].binary, "/fixture/controller");
  assert.deepEqual(runner.calls[0].args, ["status", "guest1"]);
  assert.equal(runner.calls[0].env?.XDG_RUNTIME_DIR, "/run/user/" + process.getuid?.());
  assert.equal(result.fitbit.phase, "idle");
  assert.equal("account" in result.fitbit, false);
  assert.equal("path" in result.fitbit, false);
  assert.equal("steps" in result.fitbit, false);
});

test("unbound profiles and disabled configuration are rejected", async () => {
  const domain = new FitbitDomain(config, fakeRunner(snap()));
  await assert.rejects(() => domain.execute("household_fitbit_status", {}, ctx("theo")), /fitbit_not_bound/);
  await assert.rejects(() => domain.execute("household_fitbit_sync", { action: "start" }, ctx("theo")), /fitbit_not_bound/);
  const disabled = new FitbitDomain(undefined, fakeRunner(snap()));
  await assert.rejects(() => disabled.execute("household_fitbit_status", {}, ctx("belle")), /fitbit_not_bound/);
});

test("start and stop map to controller actions and projections", async () => {
  const runner = fakeRunner((action: string) => snap(action === "stop" ? "stopping" : "running"));
  const domain = new FitbitDomain(config, runner);
  const start = await domain.execute("household_fitbit_sync", { action: "start" }, ctx("belle")) as { accepted: boolean; fitbit: { phase: string } };
  assert.deepEqual(runner.calls[0].args, ["start", "guest1"]);
  assert.equal(runner.calls[0].effect, true);
  assert.equal(start.accepted, true);
  assert.equal(start.fitbit.phase, "running");
  const stop = await domain.execute("household_fitbit_sync", { action: "stop" }, ctx("belle")) as { fitbit: { phase: string } };
  assert.deepEqual(runner.calls[1].args, ["stop", "guest1"]);
  assert.equal(stop.fitbit.phase, "stopping");
  await assert.rejects(() => domain.execute("household_fitbit_sync", { action: "sideways" }, ctx("belle")), /invalid_choice/);
});

test("controller error envelopes map to native errors", async () => {
  const runner = fakeRunner({ version: 1, ok: false, error: { code: "fitbit_radio_busy", status: 409, outcome: "not_sent" } });
  const domain = new FitbitDomain(config, runner);
  await assert.rejects(() => domain.execute("household_fitbit_sync", { action: "start" }, ctx("belle")),
    (error: unknown) => error instanceof NativeDomainError && error.code === "fitbit_radio_busy" && error.statusCode === 409 && error.deliveryOutcome === "not_sent");
  const bad = new FitbitDomain(config, fakeRunner({ version: 1, ok: false, error: { code: "not a code", status: 500 } }));
  await assert.rejects(() => bad.execute("household_fitbit_status", {}, ctx("belle")), /fitbit_controller_unavailable/);
});

function fakeHealth(identity?: { healthUserId?: string }) {
  const calls: string[] = [];
  return { calls,
    async accessToken(profileId: string) { calls.push("token:" + profileId); return "access-token"; },
    async getIdentity() { calls.push("identity"); return identity ?? { healthUserId:"Person-1" }; },
    async listPairedDevices() { calls.push("devices"); return { pairedDevices: [{ deviceVersion: "Fitbit Charge 6", lastSyncTime: "2026-12-20T19:58:00Z" }] }; },
    async stepsDailyRollUp(_token: string, range: { startDate: string }, family: string) {
      calls.push("steps:" + range.startDate + ":" + family);
      const [year,month,day]=range.startDate.split("-").map(Number);
      return { rollupDataPoints: [{ civilStartTime: {date:{year,month,day}}, steps: { countSum: "4321" } }] };
    } };
}

const cloudConfig = (family?: "all-sources" | "google-wearables") => ({ ...config,
  cloud: { profiles: { belle: { expectedIdentity: "Person-1", credentialSecretId: "secret-1" } },
    ...(family ? { defaultSourceFamily: family } : {}) } });

test("HH-FITBIT-002 member selection uses the chosen guest and Health token without switching the actor",async()=>{
  const runner=fakeRunner(snap("idle")),health=fakeHealth();
  const domain=new FitbitDomain({...cloudConfig(),profiles:{...config.profiles,theo:{guestId:"guest2"}}},runner,health);
  const actor=ctx("alex","household");
  await domain.execute("household_fitbit_status",{memberId:"theo"},actor);
  await domain.execute("household_fitbit_sync",{memberId:"belle",action:"start"},actor);
  await domain.execute("household_fitbit_sync",{memberId:"belle",action:"stop"},actor);
  await domain.execute("household_fitbit_stats",{memberId:"belle",metric:"devices"},actor);
  assert.deepEqual(runner.calls.map(c=>c.args),[["status","guest2"],["start","guest1"],["stop","guest1"]]);
  assert.deepEqual(health.calls,["token:belle","identity","devices"]);
  assert.equal(actor.profileId,"alex");
  await assert.rejects(domain.execute("household_fitbit_sync",{action:"start",memberId:"missing"},ctx("belle")),/fitbit_not_bound/);
  await assert.rejects(domain.execute("household_fitbit_sync",{action:"start",memberId:""},ctx("belle")),/invalid_fitbit_member/);
  assert.equal(runner.calls.length,3);
});

test("stats gates on the cloud configuration", async () => {
  const domain = new FitbitDomain(config, fakeRunner(snap()));
  await assert.rejects(() => domain.execute("household_fitbit_stats", {}, ctx("belle")), /fitbit_cloud_not_configured/);
  const withCloud = new FitbitDomain(cloudConfig(), fakeRunner(snap()));
  await assert.rejects(() => withCloud.execute("household_fitbit_stats", {}, ctx("belle")), /fitbit_cloud_unavailable/);
});

test("stats pins the Health identity before presenting data", async () => {
  const health = fakeHealth({ healthUserId:"Person-2" });
  const domain = new FitbitDomain(cloudConfig(), fakeRunner(snap()), health);
  await assert.rejects(() => domain.execute("household_fitbit_stats", { metric: "steps" }, ctx("belle")), /fitbit_identity_mismatch/);
  assert.deepEqual(health.calls, ["token:belle","identity"]);
});

test("stats returns steps and devices for the pinned identity", async () => {
  const health = fakeHealth();
  const domain = new FitbitDomain(cloudConfig(), fakeRunner(snap()), health);
  const steps = await domain.execute("household_fitbit_stats", { metric: "steps", days: 7 }, ctx("belle")) as
    { metric: string; sourceFamily: string; countSum: number; days: Array<{ date: string; count?: number }>; range: { startDate: string; endDateExclusive: string } };
  assert.equal(steps.metric, "steps");
  assert.equal(steps.sourceFamily, "google-wearables");
  assert.equal(steps.countSum, 4321);
  assert.equal(steps.days.length, 1);
  const devices = await domain.execute("household_fitbit_stats", { metric: "devices" }, ctx("belle")) as
    { metric: string; devices: Array<{ model?: string; lastSyncTime?: string }> };
  assert.equal(devices.metric, "devices");
  assert.equal(devices.devices[0]?.model, "Fitbit Charge 6");
  await assert.rejects(() => domain.execute("household_fitbit_stats", { metric: "steps", days: 45 }, ctx("belle")), /invalid_integer/);
  const labeled = new FitbitDomain(cloudConfig("all-sources"), fakeRunner(snap()), fakeHealth());
  const all = await labeled.execute("household_fitbit_stats", { metric: "steps" }, ctx("belle")) as { sourceFamily: string };
  assert.equal(all.sourceFamily, "all-sources");
});

test("civil ranges follow closed-open civil calendar semantics", () => {
  const now = new Date("2026-12-21T04:00:00Z"); // 2026-12-20 23:00 in New York
  assert.equal(civilToday("America/New_York", now), "2026-12-20");
  const one = civilRange("America/New_York", 1, now);
  assert.equal(one.startDate, "2026-12-20");
  assert.equal(one.endDateExclusive, "2026-12-21");
  const week = civilRange("America/New_York", 7, now);
  assert.equal(week.startDate, "2026-12-14");
  assert.equal(week.endDateExclusive, "2026-12-21");
  assert.throws(() => civilRange("America/New_York", 0, now), /invalid_integer/);
  assert.throws(() => civilRange("America/New_York", 31, now), /invalid_integer/);
});

test("Health identity uses the exact Health user ID", () => {
  const identity = { healthUserId: "Person-1" };
  assert.equal(identityMatches(identity, "Person-1"), true);
  assert.equal(identityMatches(identity, "person-1"), false);
  assert.equal(identityMatches(null, "Person-1"), false);
  assert.equal(identityMatches(identity, "  "), false);
});

test("step and device projections distinguish no observations from measured zero", () => {
  const point=(day:number,countSum:string)=>({civilStartTime:{date:{year:2026,month:12,day}},steps:{countSum}});
  const steps=projectSteps({rollupDataPoints:[point(20,"20"),point(19,"10")]});
  assert.equal(steps.countSum,30);
  assert.deepEqual(steps.days,[{date:"2026-12-19",count:10},{date:"2026-12-20",count:20}]);
  assert.equal(projectSteps({}).countSum,null);
  const gap={civilStartTime:point(18,"1").civilStartTime};
  assert.deepEqual(projectSteps({rollupDataPoints:[gap]}),{days:[],countSum:null});
  assert.deepEqual(projectSteps({rollupDataPoints:[gap,point(20,"0")]}),{days:[{date:"2026-12-20",count:0}],countSum:0});
  assert.equal(projectSteps({rollupDataPoints:[point(20,"0")]}).countSum,0);
  for (const bad of [{rollupDataPoints:[point(20,"-2")]},{rollupDataPoints:[point(32,"2")]},
      {rollupDataPoints:[point(19,"1"),point(19,"2")]},{nextPageToken:"more"},{bucket:[]}]){
    assert.throws(()=>projectSteps(bad),/fitbit_cloud_read_failed/);
  }
  assert.deepEqual(projectDevices({pairedDevices:[{deviceVersion:"Charge 6",macAddress:"private",lastSyncTime:"2026-12-20T19:58:00Z"}]}),
    [{model:"Charge 6",lastSyncTime:"2026-12-20T19:58:00Z"}]);
  assert.deepEqual(projectDevices({}),[]);
});

test("GoogleHealthClient enforces auth, denies provider bodies and maps errors", async () => {
  const seen: Array<{ url: string; method: string; auth?: string; body?: string }> = [];
  const fetcher = async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), method: String(init.method), auth: (init.headers as Record<string, string>)?.Authorization, body: init.body as string | undefined });
    if (String(url).includes("denied")) return new Response("secret account detail", { status: 401 });
    if (String(url).includes("garbage")) return new Response("not json", { status: 200 });
    return new Response(JSON.stringify({ healthUserId: "Person-1" }), { status: 200 });
  };
  const client = new GoogleHealthClient(async () => "access-token", fetcher as unknown as typeof fetch);
  const identity = await client.getIdentity("access-token");
  assert.equal(identity.healthUserId, "Person-1");
  assert.equal(seen[0]?.auth, "Bearer access-token");
  assert.equal(seen[0]?.url, "https://health.googleapis.com/v4/users/me/identity");
  await assert.rejects(client.getIdentity(""), /fitbit_cloud_credentials_unavailable/);
  const deniedClient = new GoogleHealthClient(async () => "t", (async (url: string) => new Response("secret", { status: 401 })) as unknown as typeof fetch);
  await assert.rejects(deniedClient.getIdentity("t"),
    (error: unknown) => error instanceof NativeDomainError && error.code === "fitbit_cloud_read_denied" && error.statusCode === 403);
  const garbageClient = new GoogleHealthClient(async () => "t", (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch);
  await assert.rejects(garbageClient.getIdentity("t"), /fitbit_cloud_read_failed/);
  const stepsClient = new GoogleHealthClient(async () => "t", fetcher as unknown as typeof fetch);
  await stepsClient.stepsDailyRollUp("t", { startDate: "2026-12-14", endDateExclusive: "2026-12-21", timeZone: "America/New_York" }, "google-wearables");
  const last = seen[seen.length - 1];
  assert.equal(last?.method, "POST");
  assert.ok(last?.url.includes("dataPoints:dailyRollUp"));
  assert.deepEqual(JSON.parse(last?.body ?? "{}"),{
    range:{start:{date:{year:2026,month:12,day:14}},end:{date:{year:2026,month:12,day:21}}},
    dataSourceFamily:"users/me/dataSourceFamilies/google-wearables",windowSizeDays:1});
});

test("Google Health client rejects oversized responses while reading", async()=>{
  const client=new GoogleHealthClient(async()=>"test",async(_url,options)=>{
    assert.equal(options?.redirect,"error");
    assert.ok(options?.signal);
    return new Response(" ".repeat(2*1024*1024)+"{}");
  });
  await assert.rejects(client.getIdentity("test"),/fitbit_cloud_read_failed/);
});


test("a configured second guest remains bound to its own signed speaker", async()=>{
  const runner=fakeRunner(snap());
  const domain=new FitbitDomain({...config,profiles:{...config.profiles,theo:{guestId:"guest2"}}},runner);
  await domain.execute("household_fitbit_sync",{action:"start",guestId:"guest1"},ctx("theo","household"));
  await domain.execute("household_fitbit_sync",{action:"stop",profileId:"theo"},ctx("belle","household"));
  assert.deepEqual(runner.calls.map(c=>c.args),[["start","guest2"],["stop","guest1"]]);
});

test("a revoked request cannot proceed from identity to health data",async()=>{
  const health=fakeHealth();
  let valid=true;
  const client={...health,async getIdentity(){valid=false;return health.getIdentity();}};
  const domain=new FitbitDomain(cloudConfig(),fakeRunner(snap()),client);
  await assert.rejects(domain.execute("household_fitbit_stats",{metric:"devices"},{...ctx("belle"),assertCurrent(){
    if(!valid)throw new Error("revoked");
  }}),/revoked/);
  assert.deepEqual(health.calls,["token:belle","identity"]);
});

test("HH-FITBIT-001 queries typed tracker streams and preserves missing days, provenance and page boundaries",async()=>{
  const range=civilRange("America/New_York",3,new Date("2026-12-24T20:00:00Z"));
  const seen:URL[]=[];
  const client=new GoogleHealthClient(async()=>"token",async(input,options)=>{
    const url=new URL(String(input));seen.push(url);
    assert.equal(url.origin,"https://health.googleapis.com");
    assert.equal(options?.redirect,"error");
    if(url.pathname.endsWith("dailyRollUp")){
      assert.equal(JSON.parse(String(options?.body)).range.end.date.day,25);
      return Response.json({rollupDataPoints:[{civilStartTime:{date:{day:22}}},{heartRate:{beatsPerMinuteAvg:64}}]});
    }
    const type=url.pathname.split("/")[5];
    const key=type.replace(/-([a-z])/g,(_,v)=>v.toUpperCase());
    if(url.searchParams.has("pageToken"))return Response.json({});
    return Response.json({dataPoints:[{[key]:{fixture:1},dataSource:{recordingMethod:"DERIVED",application:{id:"private"}}}],nextPageToken:"page+2=="});
  });
  for(const metric of ["daily-heart-rate-variability","daily-oxygen-saturation","daily-vo2-max","daily-respiratory-rate","daily-resting-heart-rate","daily-sleep-temperature-derivations","heart-rate-variability","irregular-rhythm-notification","skin-temperature-sensors","heart-rate-notification","exercise"]){
    const row=await client.measurements("token",metric,range,"google-wearables",{}) as any;
    assert.equal(row.complete,false);
    assert.equal(row.points[0].recordingMethod,"DERIVED");
    assert.doesNotMatch(JSON.stringify(row),/private/);
    const url=seen.at(-1)!;
    if(metric.startsWith("daily-"))assert.match(url.searchParams.get("filter")!,/\.date >= "2026-12-22"/);
    if(metric==="skin-temperature-sensors")assert.match(url.pathname,/^\/v4beta\//);
    const next=await client.measurements("token",metric,range,"google-wearables",{pageToken:row.nextPageToken}) as any;
    assert.equal(seen.at(-1)!.searchParams.get("pageToken"),"page+2==");
    assert.equal(next.complete,true);assert.deepEqual(next.points,[]);
  }
  const summary=await client.measurements("token","heart-rate",range,"google-wearables",{}) as any;
  assert.equal(summary.points[0].heartRate,undefined);
  assert.equal(summary.points[1].heartRate.beatsPerMinuteAvg,64);
  await client.measurements("token","heart-rate",range,"google-wearables",{view:"list"});
  assert.match(seen.at(-1)!.searchParams.get("filter")!,/heart_rate.sample_time.civil_time/);
  await assert.rejects(client.measurements("token","../identity",range,"google-wearables",{}),/invalid_fitbit_request/);
});

test("HH-FITBIT-001 bounds ECG to local dates and pages waveform samples and exercise TCX",async()=>{
  const range=civilRange("America/New_York",1,new Date("2026-03-08T18:00:00Z"));
  const client=new GoogleHealthClient(async()=>"token",async(input)=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith(":exportExerciseTcx")){
      assert.equal(url.search,"?alt=media");
      return new Response("<TrainingCenterDatabase>"+"x".repeat(15000)+"</TrainingCenterDatabase>");
    }
    assert.match(url.searchParams.get("filter")!,/2026-03-08T05:00:00\.000Z/);
    return Response.json({dataPoints:["2026-03-09T04:00:00Z","2026-03-09T03:59:00Z"].map(startTime=>({
      electrocardiogram:{interval:{startTime},waveformSamples:Array.from({length:900},(_,i)=>i)}
    }))});
  });
  const ecg=await client.measurements("token","electrocardiogram",range,"google-wearables",{offset:800}) as any;
  assert.equal(ecg.points.length,1);
  assert.equal(ecg.points[0].electrocardiogram.waveform.samples.length,100);
  const route=await client.measurements("token","exercise-route",range,"google-wearables",{pointId:"run-1"}) as any;
  assert.equal(route.nextOffset,12000);
  await assert.rejects(client.measurements("token","exercise-route",range,"google-wearables",{pointId:"../profile"}),/invalid_fitbit_request/);
});

test("HH-FITBIT-001 manual sleep and measurements stay separate from original readings and handle ambiguous results",async()=>{
  const sent:any[]=[];
  let status=200;
  const client=new GoogleHealthClient(async()=>"token",async(_,opts)=>{
    sent.push(JSON.parse(String(opts?.body)));
    return status===200?Response.json({done:false}):new Response("sensitive provider result",{status});
  });
  const entry={action:"create",metric:"sleep",startTime:"2026-03-07T22:00:00-05:00",endTime:"2026-03-08T08:00:00-04:00"};
  assert.equal((await client.manualEntry("token",entry)).state,"pending");
  assert.equal(sent[0].sleep.interval.endUtcOffset,"-14400s");
  for(const metric of ["weight","height","body-fat"])await client.manualEntry("token",{action:"create",metric,startTime:entry.startTime,value:20});
  assert.equal(sent[1].weight.weightGrams,20000);
  assert.equal(sent[2].height.heightMillimeters,"200");
  assert.equal(sent[3].bodyFat.percentage,20);
  await assert.rejects(client.manualEntry("token",{...entry,metric:"heart-rate"}),/invalid_fitbit_request/);
  status=403;await assert.rejects(client.manualEntry("token",entry),/fitbit_write_denied/);
  status=503;await assert.rejects(client.manualEntry("token",entry),(e:any)=>e.deliveryOutcome==="unknown" && !e.message.includes("sensitive"));
  assert.equal(sent.length,6);
});
