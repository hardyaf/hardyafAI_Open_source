import { createHash } from "node:crypto";
import { ConnectionsError, fields, object, operation, string } from "./contracts.ts";
import type { ConnectionVault } from "./contracts.ts";
import type { PlaidClient, PlaidEnvironment, PlaidProvider } from "./plaid-provider.ts";
import { bankLinkView, PlaidStore } from "./plaid-store.ts";
import type { BankAccount, BankLink, BankTransaction } from "./plaid-store.ts";

type Current = () => void;
type Options = { providerOwner?: string; store: PlaidStore; vault: ConnectionVault; provider: PlaidProvider; now?: () => number };
type Flow = {
  id: string; operationId?: string; owner: string; deviceId?: string; environment: PlaidEnvironment;
  label: string; linkId?: string; linkToken?: string; url?: string; expires: number;
  grant?: { itemId: string; accessToken: string; label: string }; exchanged?: boolean; finishedId?: string;
};
const idFor = (...parts: string[]) => "connection-" + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const array = (value: unknown) => {
  if (!Array.isArray(value)) throw new ConnectionsError("plaid_provider_response_invalid");
  return value;
};
const optional = (value: unknown, length: number) => typeof value === "string" ? value.slice(0, length) : null;
function environment(value: unknown): PlaidEnvironment {
  if (value == null || value === "production") return "production";
  if (value === "sandbox") return value;
  throw new ConnectionsError("invalid_connection_request", 400);
}
function bankDate(value: unknown) {
  const date = string(value, 10);
  const parsed = new Date(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    throw new ConnectionsError("invalid_bank_date", 400);
  return date;
}
function normalizeAccount(value: unknown): BankAccount {
  const record = object(value);
  return { accountId: string(record.account_id, 256), name: string(record.name, 300),
    mask: typeof record.mask === "string" && /^[0-9]{1,4}$/.test(record.mask) ? record.mask : null,
    type: string(record.subtype ?? record.type, 80) };
}
function normalizeTransaction(value: unknown): BankTransaction {
  const record = object(value);
  if (typeof record.amount !== "number" || !Number.isFinite(record.amount) || typeof record.pending !== "boolean")
    throw new ConnectionsError("plaid_provider_response_invalid");
  return { transactionId: string(record.transaction_id, 256), accountId: string(record.account_id, 256),
    date: bankDate(record.date), name: string(record.name, 400), merchant: optional(record.merchant_name, 240),
    amount: record.amount, currency: optional(record.iso_currency_code ?? record.unofficial_currency_code, 16), pending: record.pending };
}

/** All provider authentication and Link sessions stay inside the protected credential daemon. */
export class PlaidService {
  private readonly flows = new Map<string, Flow>();
  private readonly busy = new Set<string>();
  private readonly options: Options;
  constructor(options: Options) { this.options = options; }
  private get store() { return this.options.store; }
  private get vault() { return this.options.vault; }
  private get provider() { return this.options.provider; }
  private now() { return this.options.now?.() ?? Date.now(); }
  private isoNow() { return new Date(this.now()).toISOString(); }
  close() { this.flows.clear(); }

  private async exclusive<T>(owner: string, env: PlaidEnvironment, current: Current, run: () => Promise<T>) {
    current();
    const key = JSON.stringify([owner, env]);
    if (this.busy.has(key)) throw new ConnectionsError("connection_operation_in_progress", 409);
    this.busy.add(key);
    try { const result = await run(); current(); return result; }
    finally { this.busy.delete(key); }
  }
  private flow(owner: string, env: PlaidEnvironment) {
    const key = JSON.stringify([owner, env]);
    const flow = this.flows.get(key);
    if (flow && flow.expires <= this.now()) { this.flows.delete(key); return undefined; }
    return flow;
  }
  snapshot(owner: string, deviceId: string) {
    return { production: this.view(owner, "production", deviceId), sandbox: this.view(owner, "sandbox", deviceId) };
  }
  private applicationRef(owner: string, env: PlaidEnvironment) {
    const shared = this.options.providerOwner;
    return this.store.config(owner, env) ?? (shared && shared !== owner ? this.store.config(shared, env) : undefined);
  }
  private view(owner: string, env: PlaidEnvironment, deviceId?: string) {
    const flow = this.flow(owner, env);
    return { configured: !!this.applicationRef(owner, env), connections: this.store.links(owner, env).map(bankLinkView),
      ...(deviceId && flow?.deviceId === deviceId && !flow.finishedId ? { flowId: flow.id } : {}),
      ...(flow && !flow.finishedId ? { pendingLabel: flow.label } : {}) };
  }
  private async application(owner: string, env: PlaidEnvironment): Promise<PlaidClient> {
    const ref = this.applicationRef(owner, env);
    if (!ref) throw new ConnectionsError("plaid_not_configured", 409);
    const value = object(JSON.parse(await this.vault.read(ref)));
    if (value.type !== "plaid_application_v1" || value.environment !== env)
      throw new ConnectionsError("plaid_credential_mismatch", 403);
    return { environment: env, clientId: string(value.clientId, 256), secret: string(value.secret, 512) };
  }
  private async accessToken(link: BankLink) {
    const value = object(JSON.parse(await this.vault.read(link.secretId)));
    if (value.type !== "plaid_item_v1" || value.itemId !== link.itemId || value.environment !== link.environment)
      throw new ConnectionsError("plaid_credential_mismatch", 403);
    return string(value.accessToken, 1024);
  }
  private ownedLink(owner: string, id: unknown) {
    const link = this.store.link(owner, string(id, 128));
    if (!link) throw new ConnectionsError("plaid_connection_not_found", 404);
    return link;
  }
  async configure(owner: string, input: unknown, current: Current) {
    const body = object(input);
    fields(body, ["environment", "clientId", "secret"]);
    const env = environment(body.environment);
    const client = { environment: env, clientId: string(body.clientId, 256), secret: string(body.secret, 512) };
    return this.exclusive(owner, env, current, async () => {
      if (!await this.vault.configured()) throw new ConnectionsError("bitwarden_not_configured", 409);
      if ([...this.flows.values()].some(f => f.environment === env && f.expires > this.now() && !f.finishedId && f.linkToken &&
          (f.owner === owner || (owner === this.options.providerOwner && !this.store.config(f.owner, env)))))
        throw new ConnectionsError("plaid_link_in_progress", 409);
      const ref = this.store.config(owner, env);
      const previous = ref ? await this.vault.read(ref) : undefined;
      if (previous && object(JSON.parse(previous)).clientId !== client.clientId &&
          this.store.applicationInUse(owner, env, owner === this.options.providerOwner))
        throw new ConnectionsError("plaid_client_in_use", 409);
      await this.provider.call(client, "/institutions/get", { count: 1, offset: 0, country_codes: ["US"] });
      current();
      const value = JSON.stringify({ type: "plaid_application_v1", ...client });
      const receipt = ref && previous
        ? previous === value ? { secretId: ref } : await this.vault.replace(ref, previous, value)
        : await this.vault.put(idFor(owner, env, "plaid-client"), value, true);
      this.store.saveConfig(owner, env, receipt.secretId);
      return { configured: true, environment: env };
    });
  }

  /** Chat stages a label. Only an enrolled owner device can retrieve the one-time sign-in link. */
  prepare(owner: string, label: string, current: Current) {
    current();
    const env = "production";
    if (!this.applicationRef(owner, env)) return { status: "setup_required", open: "Connections → Plaid setup" };
    const key = JSON.stringify([owner, env]);
    if (!this.flow(owner, env) || this.flow(owner, env)?.finishedId)
      this.flows.set(key, { id: idFor(owner, env, crypto.randomUUID()), owner, environment: env,
        label, expires: this.now() + 30 * 60_000 });
    return { status: "ready_for_owner", label: this.flow(owner, env)?.label, open: "Connections → Connect bank" };
  }
  async start(owner: string, deviceId: string, input: unknown, current: Current) {
    const body = object(input);
    fields(body, ["environment", "operationId", "connectionId"]);
    const previous = body.connectionId == null ? undefined : this.ownedLink(owner, body.connectionId);
    const env = previous?.environment ?? environment(body.environment);
    const op = operation(body.operationId);
    return this.exclusive(owner, env, current, async () => {
      let flow = this.flow(owner, env);
      if (flow?.finishedId && flow.operationId === op)
        throw new ConnectionsError("plaid_link_completed", 409);
      if (flow?.url && !flow.finishedId) {
        if (flow.deviceId !== deviceId || flow.linkId !== previous?.id)
          throw new ConnectionsError("plaid_link_in_progress", 409);
        return { flowId: flow.id, authorizationUrl: flow.url };
      }
      if (previous?.status === "disconnected") throw new ConnectionsError("plaid_connection_not_found", 404);
      const client = await this.application(owner, env);
      const payload = { user: { client_user_id: idFor(owner, "plaid-user") }, client_name: "Hardy Home",
        country_codes: ["US"], language: "en", hosted_link: {} };
      const linkPayload = previous ? { ...payload, access_token: await this.accessToken(previous) }
        : { ...payload, products: ["transactions"], transactions: { days_requested: 90 } };
      current();
      const result = await this.provider.call(client, "/link/token/create", linkPayload);
      const url = new URL(string(result.hosted_link_url, 2048));
      const expires = Date.parse(string(result.expiration, 80));
      if (url.origin !== "https://secure.plaid.com" || url.username || url.password ||
          !url.pathname.startsWith("/hl/") || !Number.isFinite(expires) || expires <= this.now())
        throw new ConnectionsError("plaid_provider_response_invalid");
      flow = { id: flow?.finishedId ? idFor(owner, env, op) : flow?.id ?? idFor(owner, env, op),
        operationId: op, owner, environment: env, deviceId, label: previous?.label ?? flow?.label ?? "Bank account",
        linkId: previous?.id, linkToken: string(result.link_token, 1024), url: url.href,
        expires: expires + 30 * 60_000 };
      this.flows.set(JSON.stringify([owner, env]), flow);
      return { flowId: flow.id, authorizationUrl: flow.url };
    });
  }
  async complete(owner: string, deviceId: string, input: unknown, current: Current) {
    const body = object(input);
    fields(body, ["environment", "flowId"]);
    const env = environment(body.environment);
    const flowId = string(body.flowId, 128);
    return this.exclusive(owner, env, current, async () => {
      const flow = this.flow(owner, env);
      if (!flow || flow.deviceId !== deviceId || flow.id !== flowId)
        throw new ConnectionsError("plaid_link_expired", 409);
      if (flow.finishedId) return { status: "connected", connection: bankLinkView(this.ownedLink(owner, flow.finishedId)) };
      const client = await this.application(owner, env);
      if (!flow.grant) {
        const result = await this.provider.call(client, "/link/token/get", { link_token: flow.linkToken });
        const sessions = array(result.link_sessions).map(object).filter(session => session.finished_at);
        const session = sessions.at(-1);
        if (!session) return { status: "waiting" };
        const results = session.results ? object(session.results) : {};
        const adds = (Array.isArray(results.item_add_results) ? results.item_add_results : []).map(object);
        const legacy = session.on_success ? object(session.on_success) : undefined;
        if (flow.linkId) {
          const handoff = legacy || adds.length || (Array.isArray(session.events) && session.events.some(event => object(event).event_name === "HANDOFF"));
          if (!handoff) return this.unfinished(owner, env);
          const existing = this.ownedLink(owner, flow.linkId);
          if (existing.status === "disconnected") throw new ConnectionsError("plaid_connection_not_found", 404);
          const accounts = await this.readAccounts(client, await this.accessToken(existing));
          this.verifyItem(accounts.raw, existing.itemId);
          current();
          this.store.saveLink({ ...existing, status: "connected", accounts: accounts.accounts });
          return this.finish(flow, this.ownedLink(owner, existing.id));
        }
        if (adds.length > 1 || flow.exchanged) throw new ConnectionsError("plaid_exchange_needs_review", 409);
        const itemResult = adds[0] ?? legacy;
        if (!itemResult?.public_token) return this.unfinished(owner, env);
        const publicToken = string(itemResult.public_token, 1024);
        const institution = itemResult.institution ? object(itemResult.institution) : {};
        const label = optional(institution.name, 150) ?? "Linked bank";
        current();
        flow.exchanged = true;
        const grant = await this.provider.call(client, "/item/public_token/exchange", { public_token: publicToken });
        flow.grant = { itemId: string(grant.item_id, 256), accessToken: string(grant.access_token, 1024), label };
      }
      const grant = flow.grant;
      const id = idFor(owner, env, grant.itemId);
      // Commit the provider token before attempting optional account discovery.
      const value = JSON.stringify({ type: "plaid_item_v1", environment: env, itemId: grant.itemId, accessToken: grant.accessToken });
      const previous = this.store.link(owner, id);
      current();
      const receipt = await this.vault.put(id, value, !previous);
      const row: BankLink = { id, owner, environment: env, itemId: grant.itemId, secretId: receipt.secretId, label: grant.label,
        status: "needs_reauthorization", accounts: previous?.accounts ?? [], cursor: previous?.cursor ?? "",
        syncedAt: previous?.syncedAt ?? null, syncStatus: previous?.syncStatus ?? null };
      this.store.saveLink(row);
      current();
      const accounts = await this.readAccounts(client, grant.accessToken);
      this.verifyItem(accounts.raw, grant.itemId);
      current();
      const saved: BankLink = { ...row, accounts: accounts.accounts, status: "connected" };
      this.store.saveLink(saved);
      return this.finish(flow, saved);
    });
  }
  private unfinished(owner: string, env: PlaidEnvironment) {
    this.flows.delete(JSON.stringify([owner, env]));
    return { status: "closed" };
  }
  private finish(flow: Flow, link: BankLink) {
    flow.finishedId = link.id;
    delete flow.grant;
    delete flow.linkToken;
    delete flow.url;
    return { status: "connected", connection: bankLinkView(link) };
  }
  private verifyItem(raw: Record<string, unknown>, expected: string) {
    if (object(raw.item).item_id !== expected) throw new ConnectionsError("plaid_credential_mismatch", 403);
  }
  private async readAccounts(client: PlaidClient, accessToken: string, live = false, signal?: AbortSignal) {
    const raw = await this.provider.call(client, live ? "/accounts/balance/get" : "/accounts/get", { access_token: accessToken }, signal);
    const accounts = array(raw.accounts).map(normalizeAccount);
    return { raw, accounts };
  }

  async rename(owner:string, input:unknown, current:Current) {
    const body=object(input);
    fields(body,["connectionId","label"]);
    const first=this.ownedLink(owner,body.connectionId);
    return this.exclusive(owner,first.environment,current,async()=>{
      const link=this.ownedLink(owner,first.id);
      if (link.status==="disconnected") throw new ConnectionsError("connection_not_available",409);
      this.store.saveLink({...link,label:string(body.label,120)});
      return {updated:true};
    });
  }

  async disconnect(owner: string, input: unknown, current: Current) {
    const body = object(input);
    fields(body, ["connectionId"]);
    const first = this.ownedLink(owner, body.connectionId);
    return this.exclusive(owner, first.environment, current, async () => {
      const link = this.ownedLink(owner, first.id);
      if (link.status !== "disconnected") {
        const client = await this.application(owner, link.environment);
        const token = await this.accessToken(link);
        current();
        try { await this.provider.call(client, "/item/remove", { access_token: token }); }
        catch (error) { if (!(error instanceof ConnectionsError) || error.code !== "plaid_item_missing") throw error; }
        this.store.saveLink({ ...link, status: "disconnected" });
        if (this.flow(owner, link.environment)?.linkId === link.id)
          this.flows.delete(JSON.stringify([owner, link.environment]));
      }
      return { status: "disconnected" };
    });
  }

  async invoke(owner: string, input: unknown, current: Current, signal?: AbortSignal) {
    current();
    const body = object(input);
    fields(body, ["action", "label", "connectionId", "accountId", "from", "to", "limit", "offset", "refresh"]);
    if (body.action === "connect") return this.prepare(owner, string(body.label ?? "Bank account", 120), current);
    if (body.action === "accounts") return this.view(owner, "production");
    if (body.action !== "balances" && body.action !== "transactions")
      throw new ConnectionsError("connection_operation_not_allowed", 403);
    const first = this.ownedLink(owner, body.connectionId);
    return this.exclusive(owner, first.environment, current, async () => {
      let link = this.ownedLink(owner, first.id);
      if (link.status === "disconnected") throw new ConnectionsError("plaid_connection_not_found", 404);
      if (link.status === "needs_reauthorization") throw new ConnectionsError("plaid_reconnect_required", 409);
      const client = await this.application(owner, link.environment);
      const token = await this.accessToken(link);
      current();
      try {
        if (body.action === "balances") {
          const result = await this.readAccounts(client, token, true, signal);
          this.verifyItem(result.raw, link.itemId);
          const accounts = array(result.raw.accounts).map((a, i) => {
            const balances = object(object(a).balances);
            return { ...result.accounts[i], current: typeof balances.current === "number" ? balances.current : null,
              available: typeof balances.available === "number" ? balances.available : null,
              currency: optional(balances.iso_currency_code ?? balances.unofficial_currency_code, 16) };
          });
          current();
          this.store.saveLink({ ...link, accounts: result.accounts });
          return { connection: link.label, observedAt: this.isoNow(), accounts: body.accountId === undefined ? accounts : accounts.filter(account=>account.accountId===body.accountId) };
        }
        const accountId = string(body.accountId, 256);
        const from = bankDate(body.from);
        const to = bankDate(body.to);
        const limit = body.limit == null ? 30 : Number(body.limit);
        const offset = body.offset == null ? 0 : Number(body.offset);
        if (from > to || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
            !Number.isSafeInteger(offset) || offset < 0)
          throw new ConnectionsError("invalid_connection_request", 400);
        const verified = await this.readAccounts(client, token, false, signal);
        this.verifyItem(verified.raw, link.itemId);
        link = { ...link, accounts: verified.accounts };
        current();
        this.store.saveLink(link);
        const account = link.accounts.find(value => value.accountId === accountId);
        if (!account) throw new ConnectionsError("plaid_account_not_found", 404);
        if (body.refresh !== false || !link.syncedAt) link = await this.sync(client, token, link, current, signal);
        const rows = this.store.transactions(link, accountId, from, to, offset, limit + 1);
        return { account, connection: link.label, syncedAt: link.syncedAt, syncStatus: link.syncStatus,
          rows: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
      } catch (error) {
        if (error instanceof ConnectionsError && ["plaid_reconnect_required", "plaid_item_missing"].includes(error.code)) {
          current();
          this.store.saveLink({ ...link, status: "needs_reauthorization" });
        }
        throw error;
      }
    });
  }
  private async sync(client: PlaidClient, token: string, link: BankLink, current: Current, signal?: AbortSignal) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let cursor = link.cursor;
      const changes = new Map<string, BankTransaction | null>();
      try {
        for (;;) {
          current();
          const page = await this.provider.call(client, "/transactions/sync", { access_token: token, cursor, count: 500 }, signal);
          for (const row of [...array(page.added), ...array(page.modified)]) {
            const transaction = normalizeTransaction(row);
            changes.set(transaction.transactionId, transaction);
          }
          for (const row of array(page.removed)) changes.set(string(object(row).transaction_id, 256), null);
          const next = typeof page.next_cursor === "string" ? page.next_cursor : "";
          if (page.has_more === false) {
            const updated = { ...link, cursor: next || cursor, syncedAt: this.isoNow(),
              syncStatus: optional(page.transactions_update_status, 80) };
            current();
            this.store.applyChanges(updated, changes);
            return updated;
          }
          if (page.has_more !== true || !next || cursor === next)
            throw new ConnectionsError("plaid_provider_response_invalid");
          cursor = next;
        }
      } catch (error) {
        if (attempt !== 0 || !(error instanceof ConnectionsError) || error.code !== "plaid_sync_changed") throw error;
      }
    }
    throw new ConnectionsError("plaid_sync_changed", 409);
  }
}
