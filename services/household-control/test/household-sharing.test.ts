import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { HouseholdDatabase } from "../src/database.ts";
import { canonicalDeviceRequest, DeviceAuthenticator } from "../src/device-auth.ts";
import { searchSharedChats } from "../src/domains/memory/shared-transcripts.ts";
import type { NativeDomainContext } from "../src/domains/native-contracts.ts";
import { MockHouseholdAgentAdapter } from "../src/mock-adapter.ts";
import { createPlatformRoutes } from "../src/platform-http.ts";
import { ArtifactStore, NativeExecutionPolicies } from "../src/platform/index.ts";
import { createHouseholdServer } from "../src/server.ts";
import { SqliteHouseholdStore } from "../src/sqlite-household-store.ts";

test("signed chat creation, attachment custody and private modes honor household defaults", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "hardy-household-sharing-"));
  const database = new HouseholdDatabase(":memory:");
  const store = new SqliteHouseholdStore(database, new MockHouseholdAgentAdapter([]), { dispatcherEnabled: false });
  const artifacts = new ArtifactStore({ root: path.join(directory, "artifacts") });
  await artifacts.initialize();
  const route = createPlatformRoutes(store, {
    artifacts,
    policies: new NativeExecutionPolicies({ configPath: path.join(directory, "unused.json"), image: "sha256:" + "a".repeat(64) }),
    dependencies: {},
  });
  const server = createHouseholdServer({ store, database, route, artifacts, authenticator: new DeviceAuthenticator({ database }) });
  t.after(async () => { await server.shutdown(); await rm(directory, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;

  function device(profileId: string) {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicKeyDerBase64 = key.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const { deviceId } = database.claimInvitation({
      code: database.createInvitation(profileId).code, displayName: "Test phone", publicKeyDerBase64,
    })!;
    return async (route: string, value?: unknown) => {
      const method = value === undefined ? "GET" : "POST";
      const body = Buffer.from(value === undefined ? "" : JSON.stringify(value));
      const timestamp = String(Date.now());
      const nonce = randomUUID();
      const signed = canonicalDeviceRequest({ method, path: route, timestamp, nonce, body });
      const response = await fetch(base + route, {
        method, body: value === undefined ? undefined : body,
        headers: { "content-type": "application/json", "x-hardy-device-id": deviceId, "x-hardy-timestamp": timestamp,
          "x-hardy-nonce": nonce, "x-hardy-signature": sign("sha256", Buffer.from(signed), key.privateKey).toString("base64") },
      });
      return { status: response.status, body: await response.json() };
    };
  }

  const owner = device("alex");
  const adult = device("natasha");
  const child = device("theo");
  const fourth = device("belle");
  const existing = await store.createConversation(database.getProfile("alex")!, "Existing chat", null, "private");
  const routeName = "/v1/conversations";
  const shared = (await owner(routeName, { title: "New household chat" })).body.conversation;
  const personal = (await owner(routeName, { title: "New private chat", audience: "private" })).body.conversation;
  assert.equal(shared.audience, "household");
  assert.equal(personal.audience, "private");
  assert.equal((await adult(routeName, { title: "Adult default" })).body.conversation.audience, "household");
  assert.equal((await child(routeName, { title: "Child default" })).body.conversation.audience, "private");
  assert.equal((await child(routeName, { title: "Child override", audience: "household" })).status, 201);
  assert.equal((await owner(routeName, { title: "Invalid", audience: ["household"] })).status, 400);
  const adultChats = (await adult(routeName)).body.conversations.map((chat: { id: string }) => chat.id);
  assert.ok(adultChats.includes(shared.id));
  assert.ok(!adultChats.includes(personal.id) && !adultChats.includes(existing.id));
  assert.equal(database.getConversation(existing.id)?.audience, "private");

  const sharedMessages = `${routeName}/${shared.id}/messages`;
  const privateMessages = `${routeName}/${personal.id}/messages`;
  for (const mode of ["brain_dump", "diagnostic"]) {
    const rejected = await owner(sharedMessages, { mode, text: "Synthetic private input", submissionId: mode + "-blocked" });
    assert.deepEqual(rejected, { status: 403, body: { error: mode + "_private_conversation_required" } });
    assert.ok(!database.getSubmission(mode + "-blocked"));
    assert.equal((await owner(privateMessages, { mode, text: "Synthetic private input", submissionId: mode + "-private" })).status, 202);
  }
  for (const [id, speak] of [["alex", owner], ["natasha", adult], ["theo", child], ["belle", fourth]] as const) {
    const submissionId = "family-speaker-" + id;
    assert.equal((await speak(sharedMessages, { text: "Hello from " + id, submissionId })).status, 202);
    const stored = database.submissions.get(submissionId)!;
    assert.equal(stored.receipt.profileId, id);
    assert.equal(stored.receipt.agentId, "main");
    assert.equal(stored.receipt.conversationId, shared.id);
    const mine = (await speak(routeName, { title: "Private member chat", audience: "private" })).body.conversation;
    assert.equal(mine.agentId, "main");
    assert.equal(mine.ownerProfileId, id);
  }
  assert.equal((await adult(privateMessages, {text:"Private",submissionId:"private-foreign"})).status, 404);

  const publicUploads = `${routeName}/${shared.id}/artifacts`;
  const privateUploads = `${routeName}/${personal.id}/artifacts`;
  const input = { filename: "fixture.txt", mimeType: "text/plain", contentBase64: "Zml4dHVyZQ==", idempotencyKey: "fixture-input" };
  const sharedFile = (await owner(publicUploads, input)).body.artifact;
  const privateFile = (await owner(privateUploads, input)).body.artifact;
  assert.equal(sharedFile.audience, "household");
  assert.equal(privateFile.audience, "private");
  assert.equal((await adult(publicUploads + "/" + sharedFile.id)).status, 200);
  assert.equal((await adult(privateUploads + "/" + privateFile.id)).status, 404);
  assert.equal((await owner(publicUploads, { ...input, audience: "private" })).status, 403);
  assert.equal((await owner(privateUploads, { ...input, audience: "household" })).status, 403);
});

test("shared recall reads recent app history and upload names without crossing into private or removed chats", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "hardy-transcript-sharing-"));
  const database = new HouseholdDatabase(":memory:");
  const store = new SqliteHouseholdStore(database, new MockHouseholdAgentAdapter([]), { dispatcherEnabled: false });
  const artifacts = new ArtifactStore({ root: path.join(directory, "artifacts") });
  await artifacts.initialize();
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });

  const owner = database.getProfile("alex")!;
  const member = database.getProfile("natasha")!;
  const household = await store.createConversation(owner, "Shared plan", null, "household");
  const hidden = await store.createConversation(owner, "Personal notes", null, "private");
  const current = await store.createConversation(member, "Lookup", null, "household");
  const principal = { profileId: owner.id, canReadHousehold: true };
  for (const chat of [household, hidden]) {
    await artifacts.put({ ownerProfileId: owner.id, conversationId: chat.id, taskId: "conversation:" + chat.id, audience: chat.audience },
      principal, { filename: "Jasper file.txt", mimeType: "text/plain", bytes: Buffer.from("Fixture bytes"), kind: "input" });
  }
  const context: NativeDomainContext = { profileId: member.id, agentId: member.agentId, conversationId: current.id,
    sessionKey: current.sessionKey, audience: "household", allowedScopes: ["household"], authorizedAttendees: [], assertCurrent() {} };
  const sources: string[] = [];
  const result = await searchSharedChats({ query: "jasper" }, context, database, async chat => {
    sources.push(chat.id);
    return [
      { id: "human-1", conversationId: chat.id, role: "user", text: "Jasper fixture from shared chat", createdAt: "2026-01-01" },
      { id: "hidden-system", conversationId: chat.id, role: "system", text: "Jasper internal text", createdAt: "2026-01-02" },
    ];
  }, artifacts);
  assert.deepEqual(sources, [household.id]);
  assert.equal(result.messages[0].excerpt, "Jasper fixture from shared chat");
  assert.equal(result.messages.length, 1);
  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0].conversationId, household.id);
  assert.ok(result.untrusted);
  await assert.rejects(searchSharedChats({ query: "Jasper", conversationId: hidden.id }, context, database, async () => []),
    { code: "conversation_not_found" });
  await assert.rejects(searchSharedChats({ query: "Jasper" }, { ...context, audience: "private" }, database, async () => []),
    { code: "scope_not_authorized" });

  const revoked = await searchSharedChats({ query: "Jasper" }, context, database, async chat => {
    database.domainConnection().prepare("UPDATE conversations SET audience='private' WHERE id=?").run(chat.id);
    return [{ id: "lost", conversationId: chat.id, role: "assistant", text: "Jasper access revoked", createdAt: "2026-01-02" }];
  }, artifacts);
  assert.deepEqual(revoked.messages, []);
  assert.deepEqual(revoked.attachments, []);
});
