import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ConnectionsError } from "../src/connections/contracts.ts";
import type { ConnectionVault } from "../src/connections/contracts.ts";
import { createConnectionsRoutes } from "../src/connections/routes.ts";
import { HttpPlaidProvider } from "../src/connections/plaid-provider.ts";
import type { PlaidProvider, PlaidPath } from "../src/connections/plaid-provider.ts";
import { PlaidService } from "../src/connections/plaid-service.ts";
import { PlaidStore } from "../src/connections/plaid-store.ts";

const current = () => {};
const device = "owner-device";
const config = { clientId: "test-client-id", secret: "test-private-api-secret" };
const account = { account_id: "test-checking", mask: "4920", name: "Checking", subtype: "checking", balances: { current: 412.50, available: 401, iso_currency_code: "USD" } };
const row = { transaction_id: "txn-001", account_id: account.account_id, date: "2026-11-27",
  amount: 129.71, iso_currency_code: "USD", pending: true, name: "Utility Co" };

function fixture(t: NodeJS.TestContext, providerOwner?: string) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE profiles (id TEXT PRIMARY KEY); INSERT INTO profiles VALUES ('owner'),('other');");
  t.after(() => db.close());
  const values = new Map<string, string>();
  const calls: Array<{ path: PlaidPath; body: Record<string, unknown> }> = [];
  let now = Date.parse("2026-11-29T23:00:00Z");
  let completed = false, pendingVaultFailure = false, providerLoginRequired = false;
  let pages: any[] = [];
  const vault: ConnectionVault = {
    configured: async () => true, bootstrap: async () => {},
    async put(id, value, allowCreate) {
      assert.ok((values.has(id) && values.get(id) === value) || (!values.has(id) && allowCreate));
      values.set(id, value);
      if (pendingVaultFailure) { pendingVaultFailure = false; throw new ConnectionsError("credential_vault_outcome_unknown", 503, "unknown"); }
      return { secretId: id, revision: "test-revision" };
    },
    async read(id) { assert.ok(values.has(id)); return values.get(id)!; },
    async replace(id, previous, value) {
      assert.equal(values.get(id), previous);
      values.set(id, value);
      return { secretId: id, revision: "test-revision" };
    },
  };
  const provider: PlaidProvider = { async call(client, path, body) {
    assert.equal(client.clientId, config.clientId);
    calls.push({ path, body });
    switch (path) {
      case "/institutions/get": return { institutions: [] };
      case "/link/token/create":
        return { link_token: "test-hosted-link-token", hosted_link_url: "https://secure.plaid.com/hl/test", expiration: new Date(now + 1_800_000).toISOString() };
      case "/link/token/get":
        if (!completed) return { link_sessions: [] };
        return { link_sessions: [{ finished_at: new Date(now).toISOString(), events: [{ event_name: "HANDOFF" }],
          results: { item_add_results: [{ public_token: "test-public-token", institution: { name: "Flagstar Bank" } }] } }] };
      case "/item/public_token/exchange": return { item_id: "test-item", access_token: "test-private-item-token" };
      case "/accounts/get":
      case "/accounts/balance/get":
        if (providerLoginRequired) throw new ConnectionsError("plaid_reconnect_required", 409);
        return { item: { item_id: "test-item" }, accounts: [account] };
      case "/transactions/sync": {
        const page = pages.shift();
        assert.ok(page, "unexpected sync page request");
        if (page instanceof Error) throw page;
        return page;
      }
      case "/item/remove": return {};
    }
  } };
  const service = new PlaidService({ providerOwner, store: new PlaidStore(db), vault, provider, now: () => now });
  return { db, service, values, calls,
    complete: () => { completed = true; },
    vaultError: () => { pendingVaultFailure = true; },
    loginRequired: (value: boolean) => { providerLoginRequired = value; },
    advance: (ms: number) => { now += ms; },
    pages: (...list: any[]) => { pages = list; },
  };
}

test("members link their own accounts using household Plaid setup without sharing tokens",async t=>{
  const f=fixture(t,"owner");
  await f.service.configure("owner",config,current);
  const snap=f.service.snapshot("other","other-device");
  assert.equal(snap.production.configured,true);
  assert.equal(snap.sandbox.configured,false);
  assert.deepEqual(snap.production.connections,[]);
  const flow=await f.service.start("other","other-device",{operationId:"start-operation-002"},current);
  assert.equal(f.service.snapshot("owner",device).production.flowId,undefined);
  f.complete();
  await f.service.complete("other","other-device",{flowId:flow.flowId},current);
  assert.equal(f.service.snapshot("other","other-device").production.connections.length,1);
  assert.equal(f.service.snapshot("owner",device).production.connections.length,0);
  await assert.rejects(f.service.configure("owner",{...config,clientId:"replacement"},current),/plaid_client_in_use/);
  assert.doesNotMatch(JSON.stringify(f.service.snapshot("other","other-device")),/test-private/);
});

async function begin(f: ReturnType<typeof fixture>) {
  await f.service.configure("owner", config, current);
  assert.deepEqual(await f.service.invoke("owner", { action: "connect", label: "Flagstar" }, current),
    { status: "ready_for_owner", label: "Flagstar", open: "Connections → Connect bank" });
  return f.service.start("owner", device, { operationId: "start-operation-001" }, current);
}
async function connect(f: ReturnType<typeof fixture>) {
  const { flowId } = await begin(f);
  f.complete();
  const result = await f.service.complete("owner", device, { flowId }, current);
  assert.equal(result.status, "connected");
  assert.ok(result.connection);
  return result.connection;
}
function syncPage(cursor: string, changes: Partial<{added: unknown[]; modified: unknown[]; removed: unknown[]; has_more: boolean}> = {}) {
  return { added: [], modified: [], removed: [], next_cursor: cursor, has_more: false, transactions_update_status: "HISTORICAL_UPDATE_COMPLETE", ...changes };
}

test("Hosted Link stays on the initiating device; duplicate finish and uncertain vault saves exchange only once", async t => {
  const f = fixture(t);
  const { flowId, authorizationUrl } = await begin(f);
  assert.equal(authorizationUrl, "https://secure.plaid.com/hl/test");
  assert.equal(f.service.snapshot("owner", device).production.flowId, flowId);
  assert.equal(f.service.snapshot("owner", "other-device").production.flowId, undefined);
  assert.equal(f.service.snapshot("owner", device).sandbox.configured, false);
  await assert.rejects(f.service.complete("other", device, { flowId }, current), /plaid_link_expired/);
  await assert.rejects(f.service.complete("owner", "other-device", { flowId }, current), /plaid_link_expired/);
  assert.deepEqual(await f.service.complete("owner", device, { flowId }, current), { status: "waiting" });
  f.complete();
  f.vaultError();
  await assert.rejects(f.service.complete("owner", device, { flowId }, current), /vault_outcome_unknown/);
  const result = await f.service.complete("owner", device, { flowId }, current);
  assert.equal(result.connection?.label, "Flagstar Bank");
  assert.deepEqual(result, await f.service.complete("owner", device, { flowId }, current));
  assert.equal(f.calls.filter(call => call.path === "/item/public_token/exchange").length, 1);
  const persisted = JSON.stringify(f.db.prepare("SELECT * FROM plaid_links").all());
  assert.doesNotMatch(JSON.stringify([persisted, result, f.service.snapshot("owner", device)]),
    /test-private|test-client-id|test-public-token|hosted-link-token|secure\.plaid\.com/);
  assert.equal(f.values.size, 2);
});

test("Sync applies cursor pages, removed pending rows and corrections atomically; account and owner isolation hold", async t => {
  const f = fixture(t);
  const link = await connect(f);
  f.pages(syncPage("intermediate", { added: [row], has_more: true }), syncPage("cursor-1"));
  const input = { action: "transactions", connectionId: link.id, accountId: account.account_id, from: "2026-11-26", to: "2026-11-29" };
  assert.equal((await f.service.invoke("owner", input, current)).rows?.[0].pending, true);
  f.pages(syncPage("partial", { modified: [{ ...row, amount: 500 }], has_more: true }),
    new ConnectionsError("plaid_sync_changed", 409),
    syncPage("cursor-2", { added: [{ ...row, pending: false, transaction_id: "txn-posted" }], removed: [{ transaction_id: row.transaction_id }] }));
  const posted = await f.service.invoke("owner", input, current);
  assert.deepEqual(posted.rows?.map(txn => [txn.transactionId, txn.amount, txn.pending]), [["txn-posted", 129.71, false]]);
  assert.deepEqual(f.calls.filter(call => call.path === "/transactions/sync").map(call => call.body.cursor),
    ["", "intermediate", "cursor-1", "partial", "cursor-1"]);
  await assert.rejects(f.service.invoke("other", input, current), /connection_not_found/);
  await assert.rejects(f.service.invoke("owner", { ...input, accountId: "another-account" }, current), /account_not_found/);
});

test("Reconnect uses the existing Item token, and disconnect revokes it at Plaid", async t => {
  const f = fixture(t);
  const link = await connect(f);
  const balance = { action: "balances", connectionId: link.id };
  f.loginRequired(true);
  await assert.rejects(f.service.invoke("owner", balance, current), /reconnect_required/);
  const start = await f.service.start("owner", device, { connectionId: link.id, operationId: "start-operation-002" }, current);
  assert.equal(f.calls.at(-1)?.body.access_token, "test-private-item-token");
  assert.equal(f.calls.at(-1)?.body.products, undefined);
  f.loginRequired(false);
  const finished = await f.service.complete("owner", device, { flowId: start.flowId }, current);
  assert.equal(finished.connection?.id, link.id);
  assert.equal((await f.service.invoke("owner", balance, current)).accounts?.[0].available, 401);
  await f.service.disconnect("owner", { connectionId: link.id }, current);
  await f.service.disconnect("owner", { connectionId: link.id }, current);
  assert.equal(f.calls.filter(call => call.path === "/item/remove").length, 1);
  await assert.rejects(f.service.invoke("owner", balance, current), /connection_not_found/);
});

test("Plaid HTTPS routes authorize before parsing and return safe committed setup status", async t => {
  const f = fixture(t);
  const service = { assertSecure: current, close: current } as any;
  const routes = createConnectionsRoutes({ service, plaid: f.service, assertCurrent: current });
  const request = { method: "POST", socket: { encrypted: true } } as any;
  const context = { device: { kind: "signed", deviceKind: "personal", deviceId: device },
    profile: { id: "owner", role: "admin", capabilities: ["manageAccess"] } } as any;
  let responseBody = "";
  const response = { writeHead() {}, end(body: string) { responseBody = body; } } as any;
  const url = new URL("https://private.example/v1/connections/plaid/config");
  request.socket.encrypted = false;
  await assert.rejects(routes.route(request, response, url, Buffer.from("invalid JSON"), context), /https_required/);
  request.socket.encrypted = true;
  context.profile.role = "adult";
  await assert.rejects(routes.route(request, response, url, Buffer.from("invalid JSON"), context), /not_allowed/);
  context.profile.role = "admin";
  await routes.route(request, response, url, Buffer.from(JSON.stringify(config)), context);
  assert.deepEqual(JSON.parse(responseBody), { configured: true, environment: "production" });
});

test("HTTP provider is environment-bound and never echoes Plaid error bodies", async () => {
  const provider = new HttpPlaidProvider(async (url, request) => {
    assert.equal(url, "https://sandbox.plaid.com/institutions/get");
    assert.equal(request?.redirect, "error");
    return Response.json({ error_code: "INVALID_API_KEYS", error_message: "test-private-api-secret" }, { status: 400 });
  });
  await assert.rejects(provider.call({ ...config, environment: "sandbox" }, "/institutions/get", {}), error => {
    assert.equal((error as Error).message, "plaid_credentials_rejected");
    return true;
  });
});
