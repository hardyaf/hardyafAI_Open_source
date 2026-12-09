import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { artifactResponseHeaders } from "../platform/index.ts";
import { pipeline } from "node:stream/promises";
import type { ArtifactStore } from "../platform/artifacts.ts";
import { isAbsolute } from "node:path";
import { BoundedProcessRunner } from "../domain-runtime/bounded-process.ts";
import { requireCapability, sendJson } from "../http-codec.ts";
import type { RequestContext } from "../server.ts";

export const dictationPath = "/v1/dictation";
export const maximumDictationBytes = 12 * 1024 * 1024;

export function createDictationRoute(options: {
  artifacts: ArtifactStore;
  python?: string;
  model?: string;
  script: string;
  assertCurrent: (context: RequestContext) => void;
}) {
  const runner = new BoundedProcessRunner();
  const { python, model, script } = options;

  async function route(request: IncomingMessage, response: ServerResponse, url: URL, bytes: Buffer, context: RequestContext) {
    const download = request.method === "GET" && /^\/v1\/dictation\/(artifact-[a-f0-9]{64})\/content$/.exec(url.pathname);
    if (!download && (request.method !== "POST" || url.pathname !== dictationPath)) return false;
    if (context.device.kind !== "signed" || context.device.deviceKind !== "personal") {
      sendJson(response, 403, { error: "dictation_device_required" });
      return true;
    }
    if (!requireCapability(response, context, "chat") || !requireCapability(response, context, "voiceInput")) return true;
    options.assertCurrent(context);
    if (download) {
      const principal = { profileId: context.profile.id, canReadHousehold: false };
      const metadata = await options.artifacts.get(download[1],principal);
      if (url.search || metadata.conversationId !== "dictation-" + principal.profileId) {
        sendJson(response,404,{error:"artifact_not_found"}); return true;
      }
      const file = await options.artifacts.openDownload(metadata.id,principal,() => options.assertCurrent(context));
      try {
        options.assertCurrent(context);
        response.writeHead(200,artifactResponseHeaders(file.metadata));
        await pipeline(file.stream,response);
      } finally { file.stream.destroy(); }
      return true;
    }
    const mimeType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    const mp4 = mimeType === "audio/mp4" && bytes.toString("ascii", 4, 8) === "ftyp";
    const webm = mimeType === "audio/webm" && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    if (url.search || (!mp4 && !webm) || bytes.length < 12 || bytes.length > maximumDictationBytes) {
      sendJson(response, 400, { error: "invalid_dictation_audio" });
      return true;
    }
    const principal = { profileId: context.profile.id, canReadHousehold: false };
    // A recording can arrive before its draft is attached to a conversation.
    const scope = { ownerProfileId: principal.profileId, conversationId: "dictation-" + principal.profileId,
      taskId: context.device.deviceId, audience: "private" as const };
    const sourceKey = createHash("sha256").update(bytes).digest("hex");
    const original = await options.artifacts.put(scope, principal, { bytes, mimeType, kind: "input",
      filename: mp4 ? "dictation.mp4" : "dictation.webm", idempotencyKey: "dictation:" + sourceKey });
    options.assertCurrent(context);
    if (!python || !model || !isAbsolute(python) || !isAbsolute(model)) {
      sendJson(response, 503, { error: "dictation_unavailable", originalArtifactId: original.id });
      return true;
    }
    const abort = new AbortController();
    const disconnect = () => abort.abort();
    response.once("close", disconnect);
    try {
      const result = await runner.runJson(python, [script, model], {
        input: bytes, timeoutMs: 300_000, maxBytes: 512 * 1024, signal: abort.signal,
        assertCurrent: () => options.assertCurrent(context),
        env: { HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", OMP_NUM_THREADS: "4" },
      }) as { text?: unknown; error?: unknown };
      options.assertCurrent(context);
      if (result.error === "invalid_dictation_audio" || result.error === "dictation_too_long") {
        sendJson(response, 400, { error: result.error, originalArtifactId: original.id });
      } else if (typeof result.text === "string") {
        const textBytes = Buffer.from(result.text, "utf8");
        const version = createHash("sha256").update(textBytes).digest("hex");
        const transcript = await options.artifacts.put(scope, principal, { bytes: textBytes, mimeType: "text/plain",
          filename: "dictation.txt", kind: "evidence", parentArtifactId: original.id,
          idempotencyKey: "transcript:" + sourceKey + ":" + version });
        options.assertCurrent(context);
        sendJson(response, 200, { text: result.text, originalArtifactId: original.id, transcriptArtifactId: transcript.id });
      } else {
        sendJson(response, 503, { error: "dictation_unavailable", originalArtifactId: original.id });
      }
    } finally {
      response.off("close", disconnect);
    }
    return true;
  }

  return { route, close: () => runner.close() };
}
