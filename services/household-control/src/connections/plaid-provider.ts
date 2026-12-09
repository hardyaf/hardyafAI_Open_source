import { ConnectionsError, object } from "./contracts.ts";

export type PlaidEnvironment = "sandbox" | "production";
export type PlaidClient = { environment: PlaidEnvironment; clientId: string; secret: string };
const endpoints = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
};
const paths = [
  "/institutions/get", "/link/token/create", "/link/token/get",
  "/item/public_token/exchange", "/item/remove", "/accounts/get",
  "/accounts/balance/get", "/transactions/sync",
] as const;
export type PlaidPath = typeof paths[number];
export interface PlaidProvider {
  call(client: PlaidClient, path: PlaidPath, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
}

const providerErrors: Record<string, [string, number]> = {
  INVALID_API_KEYS: ["plaid_credentials_rejected", 400],
  INVALID_LINK_TOKEN: ["plaid_link_expired", 409],
  ITEM_LOGIN_REQUIRED: ["plaid_reconnect_required", 409],
  ACCESS_NOT_GRANTED: ["plaid_reconnect_required", 409],
  USER_PERMISSION_REVOKED: ["plaid_reconnect_required", 409],
  ITEM_NOT_FOUND: ["plaid_item_missing", 404],
  PRODUCT_NOT_READY: ["plaid_transactions_loading", 409],
  TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION: ["plaid_sync_changed", 409],
  INSTITUTION_DOWN: ["plaid_institution_unavailable", 503],
  INSTITUTION_NOT_RESPONDING: ["plaid_institution_unavailable", 503],
  INVALID_PRODUCT: ["plaid_product_unavailable", 409],
  ADDITIONAL_CONSENT_REQUIRED: ["plaid_additional_consent_required", 409],
};

/** Only fixed Plaid endpoints are reachable with the application secret. */
export class HttpPlaidProvider implements PlaidProvider {
  private readonly request: typeof fetch;
  constructor(request: typeof fetch = fetch) { this.request = request; }
  async call(client: PlaidClient, path: PlaidPath, body: Record<string, unknown>, signal?: AbortSignal) {
    if (!paths.includes(path) || !Object.hasOwn(endpoints, client.environment))
      throw new ConnectionsError("connection_operation_not_allowed", 403);
    const timeout = AbortSignal.timeout(20_000);
    let response: Response;
    try {
      response = await this.request(endpoints[client.environment] + path, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", "Plaid-Version": "2020-09-14",
          "PLAID-CLIENT-ID": client.clientId, "PLAID-SECRET": client.secret },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new ConnectionsError("plaid_provider_unavailable", 503, "unknown");
    }
    let result: Record<string, unknown>;
    try { result = object(await response.json()); }
    catch { throw new ConnectionsError("plaid_provider_response_invalid", 503, "unknown"); }
    if (!response.ok || result.error_code) {
      const error = typeof result.error_code === "string" && Object.hasOwn(providerErrors, result.error_code)
        ? providerErrors[result.error_code] : undefined;
      throw new ConnectionsError(error?.[0] ?? "plaid_provider_unavailable", error?.[1] ?? 503,
        response.status >= 500 ? "unknown" : "not_sent");
    }
    return result;
  }
}
