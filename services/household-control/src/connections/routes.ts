import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestContext } from "../server.ts";
import { parseJson, sendJson } from "../http-codec.ts";
import { ConnectionsError } from "./contracts.ts";
import type { ConnectionsService } from "./service.ts";
import type { PlaidService } from "./plaid-service.ts";

/** This route is mounted only in the isolated HTTPS daemon, outside chat admission. */
export function createConnectionsRoutes(options: {
  service: ConnectionsService; assertCurrent(context: RequestContext, personal?:boolean): void;
  catalog?: import("./destination-catalog.ts").DestinationCatalog;
  plaid?: PlaidService;
  isSecureTransport?: (request: IncomingMessage) => boolean;
}) {
  return {
    async route(request: IncomingMessage, response: ServerResponse, url: URL, bytes: Buffer, context: RequestContext) {
      if (!url.pathname.startsWith("/v1/connections")) return false;
      const website=/^\/v1\/connections\/website(?:\/(connection-[a-f0-9]{32}))?$/.exec(url.pathname);
      if(website){
        const current=()=>options.assertCurrent(context,true);
        current();
        const secure=options.isSecureTransport?.(request) ?? !!(request.socket as {encrypted?:boolean}).encrypted;
        if (!secure || context.device.kind!=="signed" || context.device.deviceKind!=="personal" || !context.profile.capabilities.includes("chat"))
          throw new ConnectionsError("website_personal_device_required",403);
        if(url.search || bytes.length>40*1024) throw new ConnectionsError("invalid_website_request",400);
        const owner=context.profile.id;
        let result;
        if(request.method==="GET" && !website[1] && !bytes.length) result=await options.service.websiteSnapshot(owner);
        else if(request.method==="POST" && !website[1]) result=await options.service.saveWebsite(owner,parseJson(bytes),current);
        else if(request.method==="PATCH" && website[1]) result=await options.service.editConnection(owner,website[1],parseJson(bytes),current,true);
        else if(request.method==="DELETE" && website[1]) result=await options.service.disconnectWebsite(owner,website[1],parseJson(bytes),current);
        else throw new ConnectionsError("invalid_website_request",400);
        current(); sendJson(response,200,result); return true;
      }
      const setup = ["/v1/connections/bitwarden", "/v1/connections/google/config", "/v1/connections/plaid/config"].includes(url.pathname);
      const current = () => options.assertCurrent(context, !setup);
      current();
      const administrator = context.profile.role === "admin" && context.profile.capabilities.includes("manageAccess");
      if (context.device.kind !== "signed" || context.device.deviceKind !== "personal" ||
          (!administrator && (setup || !context.profile.capabilities.includes("chat"))))
        throw new ConnectionsError("connections_not_allowed", 403);
      const secure = options.isSecureTransport?.(request) ?? !!(request.socket as { encrypted?: boolean }).encrypted;
      if (!secure) throw new ConnectionsError("credentials_https_required", 403);
      if (url.search || bytes.length > 40 * 1024) throw new ConnectionsError("invalid_connection_request", 400);
      const owner = context.profile.id;
      if (request.method === "GET" && url.pathname === "/v1/connections") {
        if (bytes.length) throw new ConnectionsError("invalid_connection_request", 400);
        const snapshot = await options.service.snapshot(owner);
        current();
        sendJson(response, 200, { ...snapshot, canConfigureProviders: administrator, ...(options.catalog && snapshot.security.ready ? {destinations:options.catalog.manage(owner)} : {}), ...(options.plaid && snapshot.security.ready ? { plaid: options.plaid.snapshot(owner, context.device.deviceId) } : {}) });
        return true;
      }
      options.service.assertSecure();
      if (request.method === "POST" && url.pathname === "/v1/connections/destination" && options.catalog) {
        sendJson(response,200,options.catalog.save(owner,parseJson(bytes))); return true;
      }
      const plaid = options.plaid;
      if (plaid && request.method === "POST" && url.pathname.startsWith("/v1/connections/plaid/")) {
        const input = parseJson(bytes);
        const check = () => { current(); options.service.assertSecure(); };
        const deviceId = context.device.deviceId;
        let result: unknown;
        switch (url.pathname) {
          case "/v1/connections/plaid/config": result = await plaid.configure(owner, input, check); break;
          case "/v1/connections/plaid/start": result = await plaid.start(owner, deviceId, input, check); break;
          case "/v1/connections/plaid/complete": result = await plaid.complete(owner, deviceId, input, check); break;
          case "/v1/connections/plaid/edit": result = await plaid.rename(owner,input,current); break;
          case "/v1/connections/plaid/disconnect": result = await plaid.disconnect(owner, input, check); break;
          default: sendJson(response, 404, { error: "connection_route_not_found" }); return true;
        }
        current();
        sendJson(response, 200, result);
        return true;
      }
      const handlers: Record<string, (owner: string, input: unknown, current: () => void) => Promise<unknown>> = {
        "/v1/connections/bitwarden": options.service.bootstrap.bind(options.service),
        "/v1/connections/password": options.service.savePassword.bind(options.service),
        "/v1/connections/google/config": options.service.configureGoogle.bind(options.service),
        "/v1/connections/google/health": options.service.fitbitStats.bind(options.service),
        "/v1/connections/google/start": options.service.startGoogle.bind(options.service),
        "/v1/connections/google/complete": options.service.completeGoogle.bind(options.service),
      };
      let result: unknown;
      if (request.method === "POST" && handlers[url.pathname]) result = await handlers[url.pathname](owner, parseJson(bytes), () => current());
      else if (request.method === "PATCH" && /^\/v1\/connections\/connection-[a-f0-9]{32}$/.test(url.pathname))
        result = await options.service.editConnection(owner,url.pathname.split("/").at(-1)!,parseJson(bytes),()=>current());
      else if (request.method === "DELETE" && /^\/v1\/connections\/connection-[a-f0-9]{32}$/.test(url.pathname))
        result = await options.service.disconnect(owner, url.pathname.split("/").at(-1)!, parseJson(bytes), () => current());
      else { sendJson(response, 405, { error: "method_not_allowed" }); return true; }
      current(); sendJson(response, 200, result); return true;
    },
    async publicRoute(request: IncomingMessage, response: ServerResponse, url: URL) {
      if (url.pathname !== "/v1/connections/google/callback") return false;
      const secure = options.isSecureTransport?.(request) ?? !!(request.socket as { encrypted?: boolean }).encrypted;
      if (!secure || request.method !== "GET") throw new ConnectionsError("credentials_https_required", 403);
      // The daemon supplies its fixed configured origin. Never construct this URL from Host headers.
      await options.service.acceptGoogleCallback(url.href);
      const body = "<!doctype html><html><head><meta charset=utf-8><title>Google connected</title></head><body><p>Google connected. Return to Hardy Home and refresh Connections.</p></body></html>";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'", "x-content-type-options": "nosniff" });
      response.end(body); return true;
    },
    close: () => { options.service.close(); options.plaid?.close(); },
  };
}
