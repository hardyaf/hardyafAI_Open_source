import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fitbitWiring, healthConnection } from "../src/fitbit/wiring.ts";
import { DatabaseSync } from "node:sqlite";
import { migrateLegacyHealthBindings, fitbitWiringDrift, healthIdentityDigest } from "../src/connections/health-migration.ts";
import { connectionMetadataMigration, ConnectionRepository } from "../src/connections/repository.ts";
import { ConnectionsService } from "../src/connections/service.ts";
import { healthScopes } from "../src/connections/contracts.ts";
import type { ConnectionRecord, ConnectionsStore, ConnectionVault, GoogleProvider } from "../src/connections/contracts.ts";

/** HH-FITBIT-002: legacy protected-config Fitbit cloud wiring must survive the
 *  move of cloud state into the Connections store, and drift must be visible. */

const FIXED_NOW = Date.parse("2026-12-25T20:00:00Z");

/** In-memory domain DB with the connection schema and FK parent profiles. */
function fixtureDatabase(profileIds: string[], file = ":memory:") {
  const database = new DatabaseSync(file);
  database.exec("CREATE TABLE profiles (id TEXT PRIMARY KEY)");
  for (const id of profileIds) database.prepare("INSERT INTO profiles(id) VALUES (?)").run(id);
  database.exec(connectionMetadataMigration);
  return database;
}
const CLIENT_ID = "fixture.apps.googleusercontent.com";
const REDIRECT = "https://credentials.example.invalid/v1/connections/google/callback";
const LEGACY = { "theo-profile": { expectedIdentity: "health-user-theo", credentialSecretId: "legacy-secret-1" } };

function fakeStore() {
  const rows = new Map<string, ConnectionRecord>();
  const links = new Map<string, { id: string; identityDigest: string; healthOnly: boolean }>();
  const store: ConnectionsStore & Pick<ConnectionRepository,"importLegacyHealth"> = {
    list: owner => [...rows.values()].filter(row => row.ownerProfileId === owner),
    get: (owner, id) => rows.get(id)?.ownerProfileId === owner ? rows.get(id) : undefined,
    save: row => { rows.set(row.id, row); },
    importLegacyHealth(row,digest) {
      if ([...links.values()].some(link => link.identityDigest===digest)) return "fitbit_binding_conflict";
      this.save(row);
      this.bindHealth!(row.ownerProfileId,row.id,digest,true);
      return "migrated";
    },
    removeDisconnected: () => false,
    healthLink: owner => links.get(owner),
    bindHealth: (owner, id, digest, healthOnly) => {
      const row = rows.get(id);
      if (!row || row.ownerProfileId !== owner || row.kind !== "google" || row.status !== "connected") throw new Error("fitbit_binding_conflict");
      if (links.has(owner) || [...links.values()].some(link => link.identityDigest === digest)) throw new Error("fitbit_binding_conflict");
      links.set(owner, { id, identityDigest: digest, healthOnly });
    },
  };
  return { store, rows, links };
}

function fakeVault(values: Record<string, string> = {}) {
  const secrets = new Map(Object.entries(values));
  let replacements = 0;
  const vault: ConnectionVault = {
    configured: async () => true,
    bootstrap: async () => {},
    put: async key => { secrets.set(key, "fixture"); return { secretId: key, revision: "r1" }; },
    read: async key => { if (!secrets.has(key)) throw new Error("secret_missing"); return secrets.get(key)!; },
    replace: async (key, expected, value) => { replacements++; if (secrets.get(key) !== expected) throw new Error("conflict"); secrets.set(key, value); return { secretId: key, revision: "r2" }; },
  };
  return { vault, secrets, replacements: () => replacements };
}

function legacySecret(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "google_oauth_v1", refreshToken: "fixture-refresh", clientId: CLIENT_ID,
    clientSecretId: "client-secret-1", email: "theo@example.invalid", accountId: "google-sub-1",
    healthPin: "health-user-theo", healthOwner: "theo-profile",
    scopes: [healthScopes[0]], ...overrides,
  });
}

function clientRow(owner = "theo-profile", overrides: Partial<ConnectionRecord> = {}): ConnectionRecord {
  return { id: "client-row-1", ownerProfileId: owner, label: "Google OAuth application", kind: "google_client",
    scopes: [], secretId: "client-secret-1", status: "connected", clientId: CLIENT_ID, redirectUri: REDIRECT,
    createdAt: "2026-12-20T00:00:00Z", updatedAt: "2026-12-20T00:00:00Z", ...overrides };
}

function readyFixture(options: { legacySecret?: string; withClient?: boolean } = {}) {
  const f = fakeStore();
  const values: Record<string, string> = {
    "client-secret-1": JSON.stringify({ clientId: CLIENT_ID, clientSecret: "fixture-client-secret", redirectUri: REDIRECT }),
  };
  if (options.legacySecret !== undefined) values["legacy-secret-1"] = options.legacySecret;
  if (options.withClient !== false) f.rows.set("client-row-1", clientRow());
  const v = fakeVault(values);
  return { ...f, ...v };
}

const migrate = (f: ReturnType<typeof readyFixture>, legacy = LEGACY) =>
  migrateLegacyHealthBindings({ store: f.store, vault: f.vault, legacy, now: () => FIXED_NOW });

test("a complete legacy binding migrates into the Connections store without touching secrets", async () => {
  const f = readyFixture({ legacySecret: legacySecret() });
  const before = f.secrets.get("legacy-secret-1");
  const reports = await migrate(f);
  assert.deepEqual(reports.map(report => report.state), ["migrated"]);
  const link = f.links.get("theo-profile");
  assert.ok(link);
  assert.equal(link.identityDigest, healthIdentityDigest("health-user-theo"));
  assert.equal(link.healthOnly, true);
  const row = f.rows.get(link.id);
  assert.ok(row);
  assert.equal(row.kind, "google");
  assert.equal(row.status, "connected");
  assert.equal(row.account, "theo@example.invalid");
  assert.equal(row.accountId, "google-sub-1");
  assert.equal(row.secretId, "legacy-secret-1");
  assert.match(row.label, /migrated from protected config/);
  // Secrets are read-only for the migration.
  assert.equal(f.secrets.get("legacy-secret-1"), before);
  assert.equal(f.replacements(), 0);
});

test("a repeated migration run is idempotent and never duplicates rows", async () => {
  const f = readyFixture({ legacySecret: legacySecret() });
  const first = await migrate(f);
  const second = await migrate(f);
  assert.deepEqual(first.map(report => report.state), ["migrated"]);
  assert.deepEqual(second.map(report => report.state), ["already_linked"]);
  const googleRows = [...f.rows.values()].filter(row => row.kind === "google");
  assert.equal(googleRows.length, 1);
  assert.equal(f.links.size, 1);
});

test("an existing health link is never overwritten", async () => {
  const f = readyFixture({ legacySecret: legacySecret() });
  f.rows.set("existing-connection", { ...clientRow(), id: "existing-connection", kind: "google",
    account: "other@example.invalid", accountId: "google-sub-2", secretId: "legacy-secret-2", scopes: healthScopes });
  f.links.set("theo-profile", { id: "existing-connection", identityDigest: healthIdentityDigest("other-identity"), healthOnly: true });
  const reports = await migrate(f);
  assert.deepEqual(reports.map(report => report.state), ["already_linked"]);
  assert.equal(f.links.get("theo-profile")?.identityDigest, healthIdentityDigest("other-identity"));
});

test("partial or inconsistent legacy wiring is skipped with stable reasons, never bound", async () => {
  const cases: Array<[string, string | undefined, Record<string, unknown>, Partial<ConnectionRecord> | undefined, string]> = [
    ["missing secret", undefined, {}, undefined, "legacy_secret_unavailable"],
    ["incomplete secret", legacySecret({ refreshToken: "" }), {}, undefined, "legacy_secret_incomplete"],
    ["missing health pin", legacySecret({ healthPin: undefined }), {}, undefined, "legacy_secret_missing_health_pin"],
    ["pinned identity mismatch", legacySecret({ healthPin: "someone-else" }), {}, undefined, "legacy_secret_identity_mismatch"],
    ["missing health owner", legacySecret({ healthOwner: undefined }), {}, undefined, "legacy_secret_missing_health_owner"],
    ["health owner mismatch", legacySecret({ healthOwner: "belle-profile" }), {}, undefined, "legacy_secret_identity_mismatch"],
    ["no oauth application", legacySecret(), {}, undefined, "google_client_not_configured"],
  ];
  for (const [name, secret, _unused, clientOverride, reason] of cases) {
    const withClient = !["no oauth application"].includes(name);
    const f = readyFixture({ legacySecret: secret, withClient });
    if (clientOverride) f.rows.set("client-row-1", clientRow("theo-profile", clientOverride));
    const reports = await migrate(f);
    assert.equal(reports.length, 1, name);
    assert.equal(reports[0].state, "skipped", name);
    assert.equal(reports[0].reason, reason, name);
    assert.equal(f.links.size, 0, name);
    assert.equal([...f.rows.values()].filter(row => row.kind === "google").length, 0, name);
  }
});

test("a binding conflict is reported, not fought", async () => {
  const f = readyFixture({ legacySecret: legacySecret() });
  // Another owner already holds the same pinned identity digest.
  f.rows.set("other-connection", { ...clientRow("other-profile"), id: "other-connection", kind: "google",
    account: "other@example.invalid", accountId: "google-sub-2", secretId: "legacy-secret-2", scopes: healthScopes });
  f.links.set("other-profile", { id: "other-connection", identityDigest: healthIdentityDigest("health-user-theo"), healthOnly: true });
  const reports = await migrate(f);
  assert.deepEqual(reports.map(report => [report.state, report.reason]), [["failed", "fitbit_binding_conflict"]]);
  assert.equal(f.links.has("theo-profile"), false);
});

test("the migrated row satisfies the real bindHealth SQL constraints", () => {
  const database = fixtureDatabase(["theo-profile", "belle-profile"]);
  const store = new ConnectionRepository(database);
  const now = new Date(FIXED_NOW).toISOString();
  store.save(clientRow());
  const id = "connection-legacy-migration-test";
  store.save({ id, ownerProfileId: "theo-profile", label: "Google Health (migrated from protected config)",
    kind: "google", account: "theo@example.invalid", accountId: "google-sub-1", scopes: healthScopes,
    secretId: "legacy-secret-1", status: "connected", createdAt: now, updatedAt: now });
  store.bindHealth("theo-profile", id, healthIdentityDigest("health-user-theo"), true);
  assert.equal(store.healthLink("theo-profile")?.id, id);
  // A non-connected row can never satisfy the binding.
  database.prepare("UPDATE credential_connections SET status='disconnected' WHERE id=?").run(id);
  assert.throws(() => store.bindHealth("belle-profile", id, healthIdentityDigest("another-identity"), true));
});

test("the wiring drift check names device-bound profiles missing a cloud link", () => {
  const drift = fitbitWiringDrift({ deviceProfiles: ["theo-profile", "belle-profile"],
    cloudLinkPresent: profileId => profileId === "theo-profile" });
  assert.deepEqual(drift.map(item => [item.profileId, item.issue]), [["belle-profile", "cloud_link_missing"]]);
  assert.match(drift[0].guidance, /fitbit_cloud_not_configured/);
  assert.match(drift[0].guidance, /CLOUD-SETUP-CHECKLIST/);
  assert.deepEqual(fitbitWiringDrift({ deviceProfiles: ["theo-profile"], cloudLinkPresent: () => true }), []);
});

test("migrated legacy wiring lets fitbitStats pass the link gate end to end", async () => {
  const database = fixtureDatabase(["theo-profile"]);
  const store = new ConnectionRepository(database);
  const values: Record<string, string> = {
    "legacy-secret-1": legacySecret(),
    "client-secret-1": JSON.stringify({ clientId: CLIENT_ID, clientSecret: "fixture-client-secret", redirectUri: REDIRECT }),
  };
  const secrets = new Map(Object.entries(values));
  const vault: ConnectionVault = {
    configured: async () => true, bootstrap: async () => {},
    put: async key => { secrets.set(key, "fixture"); return { secretId: key, revision: "r1" }; },
    read: async key => { if (!secrets.has(key)) throw new Error("secret_missing"); return secrets.get(key)!; },
    replace: async (key, expected, value) => { if (secrets.get(key) !== expected) throw new Error("conflict"); secrets.set(key, value); return { secretId: key, revision: "r2" }; },
  };
  store.save(clientRow());
  const google: GoogleProvider = {
    authorizationUrl: async () => "https://accounts.google.invalid/auth",
    exchange: async () => { throw new Error("unused"); },
    revoke: async () => {},
    refresh: async () => ({ accessToken: "fixture-access-token" }),
  };
  const service = new ConnectionsService({ store, vault, google, securityReady: () => true, now: () => FIXED_NOW });

  // Regression control: without the migration, the read reports the bare error.
  await assert.rejects(service.fitbitStats("theo-profile", { metric: "steps", days: 7 }, () => {}),
    error => (error as Error).message === "fitbit_cloud_not_configured");

  const reports = await migrateLegacyHealthBindings({ store, vault, legacy: LEGACY, now: () => FIXED_NOW });
  assert.deepEqual(reports.map(report => report.state), ["migrated"]);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const target = String(url);
    if (target.includes("/identity")) return new Response(JSON.stringify({ healthUserId: "health-user-theo" }));
    return new Response(JSON.stringify({ rollupDataPoints: [] }));
  }) as typeof fetch;
  try {
    const result = await service.fitbitStats("theo-profile", { metric: "steps", days: 7 }, () => {}) as Record<string, unknown>;
    assert.equal(result.metric, "steps");
    assert.equal(result.countSum, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HH-FITBIT-002 migration rolls back conflicts, preserves existing account rows and respects disconnect after removal",async()=>{
  const db=fixtureDatabase(["theo-profile","belle-profile","owner"]);
  const store=new ConnectionRepository(db);
  store.save(clientRow("owner"));
  const {vault}=fakeVault({"legacy-secret-1":legacySecret({scopes:undefined})});
  const run=async()=>(await migrateLegacyHealthBindings({store,vault,legacy:LEGACY,clientOwners:()=>["owner"]}))[0];
  db.exec("CREATE TRIGGER collision BEFORE INSERT ON health_account_bindings BEGIN SELECT RAISE(ABORT,'collision'); END;");
  assert.equal((await run()).state,"failed");
  assert.equal(store.list("theo-profile").length,0);
  db.exec("DROP TRIGGER collision");
  assert.equal((await run()).state,"migrated");
  const row=store.list("theo-profile")[0];
  assert.equal(row.preset,"google_account");
  assert.deepEqual(row.scopes,[]);
  assert.equal(store.healthLink("theo-profile")?.healthOnly,true);
  assert.equal((await run()).state,"already_linked");
  store.save({...row,status:"disconnected"});
  assert(store.removeDisconnected("theo-profile",row.id));
  db.exec(connectionMetadataMigration);
  assert.equal((await run()).reason,"retired");
  assert.equal(store.list("theo-profile").length,0);
  db.close();
});

test("HH-FITBIT-002 safe diagnostics distinguish idle hardware, optional cloud access and authorized account state",async()=>{
  const db=fixtureDatabase(["theo-profile","belle-profile","owner"]);
  const store=new ConnectionRepository(db);
  store.save(clientRow("owner"));
  const {vault}=fakeVault({"legacy-secret-1":legacySecret()});
  await migrateLegacyHealthBindings({store,vault,legacy:LEGACY,clientOwners:()=>["owner"]});
  const config={controller:"/test",profiles:{"theo-profile":{guestId:"guest2"},"belle-profile":{guestId:"guest1"}}} as const;
  const info=await fitbitWiring(db,config,async(name,user)=>user?"inactive":"active");
  assert.equal(info.radio,"active");
  assert.equal(info.guests[0].guidance.length,0);
  assert.equal(info.profiles[0].dataConnection,"not_connected");
  assert.match(info.profiles[0].guidance.join(" "),/Connections/);
  assert.equal(info.profiles[1].dataConnection,"connected");
  assert.doesNotMatch(JSON.stringify(info),/secret|@|connection-|health-user|fixture/);
  const lost=await fitbitWiring(db,undefined,async(name,user)=>user?"missing":"failed");
  assert(lost.radioGuidance);
  assert.equal(lost.profiles[0].deviceBound,false);
  assert.equal(lost.profiles[0].dataConnection,"connected");
  assert(lost.guests.every(row=>row.guidance.length));
  store.save({...store.list("theo-profile")[0],status:"needs_reauthorization"});
  assert.equal(healthConnection(db,"theo-profile"),"needs_reauthorization");
  db.close();
});

test("HH-FITBIT-002 migration never replaces an existing unlinked Google account with a stale vault entry",async()=>{
  const db=fixtureDatabase(["theo-profile"]);
  const store=new ConnectionRepository(db);
  store.save(clientRow());
  const row={...clientRow(),id:"new-link",kind:"google" as const,account:"theo@example.invalid",secretId:"new-secret"};
  store.save(row);
  const {vault}=fakeVault({"legacy-secret-1":legacySecret()});
  const [result]=await migrateLegacyHealthBindings({store,vault,legacy:LEGACY});
  assert.equal(result.reason,"connection_exists");
  assert.equal(store.list("theo-profile").length,2);
  assert.equal(store.get("theo-profile","new-link")?.secretId,"new-secret");
  assert.equal(store.healthLink("theo-profile"),undefined);
  db.close();
});

test("HH-FITBIT-002 link survives a file-backed restart and a later disconnect stays retired",async(t)=>{
  const dir=mkdtempSync(join(tmpdir(),"fitbit-restart-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"state.db");
  const {vault}=fakeVault({"legacy-secret-1":legacySecret()});
  for(let boot=0;boot<3;boot++){
    const db=boot===0?fixtureDatabase(["theo-profile","owner"],file):new DatabaseSync(file);
    try{
      db.exec(connectionMetadataMigration);
      const store=new ConnectionRepository(db);
      if(boot===0)store.save(clientRow("owner"));
      const [report]=await migrateLegacyHealthBindings({store,vault,legacy:LEGACY,clientOwners:()=>["owner"]});
      assert.equal(report.reason??report.state,["migrated","already_linked","retired"][boot]);
      assert.equal(healthConnection(db,"theo-profile"),boot===2?"not_connected":"connected");
      if(boot===1){
        const [row]=store.list("theo-profile");
        store.save({...row,status:"disconnected"});
        assert(store.removeDisconnected("theo-profile",row.id));
      }
    }finally{db.close();}
  }
});
