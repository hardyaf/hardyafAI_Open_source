import test from "node:test";
import assert from "node:assert/strict";
import { GatewayClientRequestError } from "@openclaw/gateway-client";
import { validateSessionsPatchParams } from "@openclaw/gateway-protocol";
import { OpenClawAgentAdapter } from "../src/openclaw-adapter.ts";
import { profiles } from "../src/mock-data.ts";
import type { Conversation } from "../src/domain.ts";
import type { NativeGoalMutation } from "../src/native-session-state.ts";
import { createHash } from "node:crypto";
import { HouseholdDatabase } from "../src/database.ts";
import { SqliteHouseholdStore } from "../src/sqlite-household-store.ts";
import { HOUSEHOLD_VERSION } from "../src/version.ts";

// Exercise the actual adapter against a correlated native RPC transport fixture.
// No network/model/provider is called; native goal/session wire semantics remain real.
function fixture(rejection?: Error, goalResponse?: unknown, rowPatch: Record<string, unknown> = {}, waitResult: unknown = { status: "pending" }, history: unknown = { messages: [] }) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const conversation: Conversation = { id: "protocol-conversation", ownerProfileId: "alex", agentId: "main", sessionKey: "hardy-home:protocol-fixture",
    title: "Protocol fixture", presetId: null, audience: "private", updatedAt: new Date().toISOString() };
  const adapter = new OpenClawAgentAdapter({ url: "ws://127.0.0.1:1", token: "fixture-unused-token" });
  const session = { key: conversation.sessionKey, agentId: "main", sessionId: "native-protocol-session", goal: null, ...rowPatch };
  const client = { async request(method: string, params: Record<string, unknown>) {
    calls.push({ method, params });
    if (method === "sessions.describe") return { session: { ...session } };
    if (method === "sessions.patch") return { ok: true };
    if (method === "hardy_household.status") return { initialized: true, taskBoundaryRegistered: true, version: HOUSEHOLD_VERSION };
    if (method === "sessions.messages.subscribe") return { subscribed: true, key: params.key, agentId: params.agentId };
    if (method === "sessions.messages.unsubscribe") return { unsubscribed: true };
    if (method === "agent.wait") return waitResult;
    if (method === "chat.history") {
      if(params.sessionId!==undefined&&params.messageId===undefined)throw new GatewayClientRequestError({code:"INVALID_REQUEST",message:"sessionId requires messageId"});
      if(params.offset!==undefined&&params.messageId!==undefined)throw new GatewayClientRequestError({code:"INVALID_REQUEST",message:"offset and messageId cannot be used together"});
      return typeof history==='function'?history(params):history;
    }
    if (["sessions.goal.update", "sessions.goal.clear"].includes(method)) return goalResponse;
    assert.equal(method, "chat.send");
    if (rejection) throw rejection;
    // Installed native normalizeChatSendRequest rejects this before admission.
    if (params.intent && params.workContext) throw new GatewayClientRequestError({ code: "INVALID_REQUEST", message: "Working context is only supported for ordinary chat messages." });
    return { runId: "native-protocol-run", ...(params.intent ? { goalId: "native-protocol-goal" } : {}) };
  }, async stopAndWait() {} };
  // Test transport seam only; avoid adding a production client-injection API.
  Object.defineProperties(adapter, { client: { value: client }, ready: { value: true, writable: true }, started: { value: true, writable: true } });
  const args = { conversation, profile: profiles[0], text: "Create this exact fixture household task", submissionId: "protocol-submission", shouldQueue: false, queuePosition: null,
    nativeContext: { page: "hardy-home", title: "Household task", selection: "Fixture selection" } };
  return { adapter, args, calls, session };
}

test("Hardy Home shows marked progress and final replies while excluding unmarked tool text and reasoning", async () => {
  const text = (value: string) => ({ type: "text", text: value });
  const history = { messages: [
    { role: "user", content: "Check the list", __openclaw: { id: "user" } },
    { role: "assistant", stopReason: "toolUse", content: [text("I found it")] },
    { role: "assistant", content: [text("Checking again"), { type: "toolCall" }] },
    { role: "assistant", stopReason: "toolUse", content: [
      { type: "thinking", text: "Private reasoning" }, text("Progress update: I'll check the list first."),
      { type: "toolCall", arguments: { query: "Private tool arguments" } }, text("Trailing tool narration"),
    ], __openclaw: { id: "progress" } },
    { role: "assistant", content: [text("Progress update:"), { type: "toolCall", text: "Private tool data" }] },
    { role: "assistant", content: [
      { type: "thinking", text: "Progress update: Private reasoning" }, { type: "toolCall" },
    ] },
    { role: "toolResult", content: [text("Progress update: Private tool result")] },
    { role: "assistant", content: [{ type: "thinking", text: "Private reasoning" }] },
    { role: "assistant", stopReason: "stop", content: [{ type: "thinking", text: "Private reasoning" }, text("I found it")], __openclaw: { id: "final" } },
    { role: "assistant", content: "I found it", __openclaw: { id: "later" } },
  ] };
  const f = fixture(undefined, undefined, {}, undefined, history);
  try {
    const messages = await f.adapter.listMessages(f.args.conversation);
    assert.deepEqual(messages.map(({ id, text }) => [id, text]), [
      ["user", "Check the list"], ["progress", "I'll check the list first."], ["final", "I found it"], ["later", "I found it"],
    ]);
  } finally { await f.adapter.close(); }
});

test("only the opening natural plan is shown after each user row, including across history pages", async () => {
  const user = (id: string) => ({ role: "user", content: "Check the list", __openclaw: { id } });
  const toolTurn = (id: string, preamble: string) => ({
    role: "assistant", stopReason: "toolUse", __openclaw: { id },
    content: [
      { type: "thinking", text: "I will expose private thought" },
      { type: "text", text: preamble },
      { type: "toolCall", arguments: { query: "Private arguments" } },
      { type: "text", text: "I will expose trailing narration" },
    ],
  });
  const history = (params: { offset?: number }) => params.offset === 200 ? {
    sessionId: "native-protocol-session", messages: [
      toolTurn("no-user", "I will ignore this detached history row."),
      user("first-request"),
    ],
    hasMore: false,
  } : {
    sessionId: "native-protocol-session", messages: [
      toolTurn("first-plan", "I'll check the list."),
      user("first-request"),
      toolTurn("later-natural", "I’ll check the list again."),
      toolTurn("marked-later", "**PROGRESS UPDATE:** I’ve narrowed down the list."),
      user("second-request"),
      toolTurn("second-plan", "I will check the next list."),
      user("third-request"),
      toolTurn("first-without-visible-text", ""),
      toolTurn("later-after-empty", "I will check again."),
      user("fourth-request"),
      toolTurn("fourth-plan", "I’ll check one more list."),
    ],
    hasMore: true, nextOffset: 200,
  };
  const f = fixture(undefined, undefined, {}, undefined, history);
  try {
    const messages = await f.adapter.listMessages(f.args.conversation);
    assert.deepEqual(messages.map(({ id, text }) => [id, text]), [
      ["first-request", "Check the list"], ["first-plan", "I'll check the list."],
      ["marked-later", "I’ve narrowed down the list."],
      ["second-request", "Check the list"], ["second-plan", "I will check the next list."],
      ["third-request", "Check the list"],
      ["fourth-request", "Check the list"], ["fourth-plan", "I’ll check one more list."],
    ]);
  } finally { await f.adapter.close(); }
});

test("native transcript notices refresh only the tracked Main chat and carry no message content", async () => {
  const f = fixture(undefined, undefined, { status: "done", lastRunId: "native-protocol-run" });
  Object.defineProperty(f.adapter, "requireHouseholdBoundary", { value: true });
  const events: unknown[] = [];
  f.adapter.onEvent(event => events.push(event));
  const receive = f.adapter as unknown as { handleEvent(name: string, payload: unknown): void };
  try {
    await f.adapter.submitMessage(f.args);
    const subscribe = f.calls.find(call => call.method === "sessions.messages.subscribe")!;
    const send = f.calls.find(call => call.method === "chat.send")!;
    assert.ok(f.calls.indexOf(subscribe) < f.calls.indexOf(send));
    assert.equal(subscribe.params.key, f.args.conversation.sessionKey);
    assert.equal(subscribe.params.agentId, f.args.conversation.agentId);
    assert.match(String(subscribe.params.subscriptionId), /^[a-f0-9-]{36}$/);
    const notice = {
      sessionKey: "agent:main:" + f.args.conversation.sessionKey, agentId: "main",
      message: { role: "assistant", stopReason: "toolUse", content: [
        { type: "text", text: "Progress update: I'll check the list." },
        { type: "toolCall", arguments: { query: "Private tool argument" } },
      ] },
    };
    receive.handleEvent("session.message", { ...notice, sessionKey: notice.sessionKey + "-other" });
    receive.handleEvent("session.message", { ...notice, agentId: "other" });
    receive.handleEvent("session.message", { ...notice, runId: "other-run" });
    const naturalNotice = { ...notice, message: { ...notice.message, content: [
      { type: "text", text: "I'll check the list." }, ...notice.message.content.slice(1),
    ] } };
    receive.handleEvent("session.message", naturalNotice);
    receive.handleEvent("session.message", naturalNotice);
    receive.handleEvent("session.message", { ...notice, message: { ...notice.message, content: [{ type: "text", text: "Unmarked narration" }] } });
    receive.handleEvent("session.message", notice);
    const changed = { sessionKey: f.args.conversation.sessionKey, runId: "native-protocol-run", phase: "changed" };
    assert.deepEqual(events, [changed, changed]);
    assert.equal((await f.adapter.getRunState(f.args.conversation, "native-protocol-run")).status, "complete");
    assert.deepEqual(f.calls.find(call => call.method === "sessions.messages.unsubscribe")!.params, subscribe.params);
    receive.handleEvent("session.message", notice);
    assert.equal(events.length, 2);
  } finally { await f.adapter.close(); }
});

test("atomic native goal start omits ordinary working context while preserving its identity and intent", async () => {
  const f = fixture(); try {
    const receipt = await f.adapter.submitMessage({ ...f.args, goalStart: { issuedAtMs: 1234 }, taskContext: { mode: "task", artifactIds: [], goalStartDispatchAtMs: 2345 } });
    const send = f.calls.find(call => call.method === "chat.send")!.params;
    assert.equal(Object.hasOwn(send, "workContext"), false);
    assert.deepEqual(send.intent, { kind: "session-goal-start", version: 1, issuedAtMs: 2346 });
    assert.equal(send.sessionId, "native-protocol-session");
    assert.equal(send.sessionKey, f.args.conversation.sessionKey); assert.equal(send.agentId, "main");
    assert.equal(send.message, f.args.text); assert.equal(send.idempotencyKey, f.args.submissionId); assert.equal(send.deliver, false);
    assert.equal(receipt.goalId, "native-protocol-goal"); assert.equal(receipt.runId, "native-protocol-run");
  } finally { await f.adapter.close(); }
});

test('history follows native page offsets instead of imposing a 200-message conversation ceiling',async()=>{
  const history=(params:any)=>params.offset===200?{sessionId:'native-protocol-session',messages:[{role:'user',content:'Older',__openclaw:{id:'older'}}],hasMore:false}:{sessionId:'native-protocol-session',messages:[{role:'assistant',content:'Newer',__openclaw:{id:'newer'}}],hasMore:true,nextOffset:200};
  const f=fixture(undefined,undefined,{},undefined,history);
  try{const result=await f.adapter.listMessages(f.args.conversation);assert.deepEqual(result.map(x=>x.id),['older','newer']);assert.equal(f.calls.filter(x=>x.method==='chat.history').length,2);assert.equal(Object.hasOwn(f.calls.at(-1)!.params,'sessionId'),false);}finally{await f.adapter.close();}
});

test('large human text enters native chat without the former 16K/20K admission cap',async()=>{
  const f=fixture();try{const text='Large source '.repeat(8000);await f.adapter.submitMessage({...f.args,text});assert.equal(f.calls.find(x=>x.method==='chat.send')!.params.message,text);}finally{await f.adapter.close();}
});

test("ordinary native chat retains its requested working context and has no goal-start intent", async () => {
  const f = fixture(); try {
    await f.adapter.submitMessage(f.args);
    const send = f.calls.find(call => call.method === "chat.send")!.params;
    assert.deepEqual(send.workContext, f.args.nativeContext);
    assert.equal(Object.hasOwn(send, "intent"), false); assert.equal(send.deliver, false);
  } finally { await f.adapter.close(); }
});

test("pinned correlated pre-admission guards classify exact rejected sends", async () => {
  const rejections = [
    { error: new GatewayClientRequestError({ code: "INVALID_REQUEST", message: "Working context is only supported for ordinary chat messages." }), outcome: "not_sent", code: "gateway_request_rejected" },
    { error: new GatewayClientRequestError({ code: "INVALID_REQUEST", message: 'Session "agent:main:hardy-home:protocol-fixture" is archived. Restore it before starting new work.' }), outcome: "not_sent", code: "conversation_archived" },
    { error: new GatewayClientRequestError({ code: "INVALID_REQUEST", message: 'Session "agent:main:hardy-home:other" is archived. Restore it before starting new work.' }), outcome: "unknown", code: "gateway_send_unknown" },
    { error: new GatewayClientRequestError({ code: "INVALID_REQUEST", message: "Another invalid-request branch with unknown admission phase" }), outcome: "unknown", code: "gateway_send_unknown" },
    { error: Object.assign(Error("Working context is only supported for ordinary chat messages."), { name: "GatewayClientRequestError", gatewayCode: "INVALID_REQUEST" }), outcome: "unknown", code: "gateway_send_unknown" },
    { error: new GatewayClientRequestError({ code: "UNAVAILABLE", message: "Native execution availability is uncertain" }), outcome: "unknown", code: "gateway_send_unknown" },
    { error: Error("Socket closed after request write"), outcome: "unknown", code: "gateway_send_unknown" },
  ];
  for (const { error, outcome, code } of rejections) {
    const f = fixture(error); try {
      await assert.rejects(() => f.adapter.submitMessage(f.args), failure => {
        const typed = failure as { code: string; deliveryOutcome: string; retryable: boolean };
        assert.equal(typed.deliveryOutcome, outcome); assert.equal(typed.code, code); assert.equal(typed.retryable, false); return true;
      });
    } finally { await f.adapter.close(); }
  }
});

for (const [action, status] of [["complete", "complete"], ["pause", "paused"], ["block", "blocked"], ["resume", "active"], ["edit", "blocked"]] as const) {
  test("native " + action + " mutation normalizes exact nested goal status from the committed envelope", async () => {
    const operation: NativeGoalMutation = { goalId: "native-protocol-goal", operationId: "goal-operation-" + action, issuedAtMs: 1234, action,
      ...(action === "edit" ? { objective: "Updated exact fixture objective" } : {}), note: "Fixture note" };
    const response = { operationId: operation.operationId, action, sessionId: "native-protocol-session", goalId: operation.goalId,
      status: action === "resume" ? "started" : "updated", goal: { id: operation.goalId, status },
      ...(action === "resume" ? { runId: "native-resume-run" } : {}), replayed: action === "complete" };
    const f = fixture(undefined, response); try {
      let admissionChecks = 0;
      const result = await f.adapter.mutateGoal(f.args.conversation, operation, () => { admissionChecks++; }, "native-protocol-session");
      assert.deepEqual(result, { goalId: operation.goalId, status, runId: action === "resume" ? "native-resume-run" : null, replayed: action === "complete" });
      assert.ok(admissionChecks > 0); assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].method, "sessions.goal.update");
      assert.deepEqual(f.calls[0].params, { sessionKey: f.args.conversation.sessionKey, agentId: "main", sessionId: "native-protocol-session",
        goalId: operation.goalId, operationId: operation.operationId, issuedAtMs: 1234,
        ...(action === "edit" ? { action, objective: operation.objective } : { action, note: operation.note }) });
    } finally { await f.adapter.close(); }
  });
}

test("truthful legacy top-level statuses and exact clear receipts remain supported", async () => {
  for (const status of ["active", "paused", "blocked", "usage_limited", "budget_limited", "complete", "cleared"]) {
    const action = status === "cleared" ? "clear" : "edit";
    const operation: NativeGoalMutation = { goalId: "native-protocol-goal", operationId: "legacy-goal-operation", issuedAtMs: 1234, action,
      ...(action === "edit" ? { objective: "Keep actual returned status" } : {}) };
    const f = fixture(undefined, { goalId: operation.goalId, status, runId: "retained-run", replayed: true }); try {
      const result = await f.adapter.mutateGoal(f.args.conversation, operation, undefined, "native-protocol-session");
      assert.deepEqual(result, { goalId: operation.goalId, status, runId: "retained-run", replayed: true });
      assert.equal(f.calls[0].method, action === "clear" ? "sessions.goal.clear" : "sessions.goal.update");
      if (action === "clear") assert.equal(Object.hasOwn(f.calls[0].params, "action"), false);
    } finally { await f.adapter.close(); }
  }
});

test("malformed or mismatched goal mutation receipts remain unknown after the possible commit", async () => {
  const operation: NativeGoalMutation = { goalId: "native-protocol-goal", operationId: "exact-goal-operation", issuedAtMs: 1234, action: "complete" };
  const native = { goalId: operation.goalId, operationId: operation.operationId, action: operation.action, sessionId: "native-protocol-session",
    status: "updated", goal: { id: operation.goalId, status: "complete" } };
  const responses: unknown[] = [
    null, [], "complete", { status: "complete" },
    { ...native, goalId: "other-goal" }, { ...native, goal: { id: "other-goal", status: "complete" } },
    { ...native, sessionId: "replacement-session" }, { ...native, operationId: "another-operation" }, { ...native, action: "pause" },
    { ...native, agentId: "natasha" }, { ...native, sessionKey: "another-session-key" },
    { ...native, goal: null }, { ...native, goal: [] }, { ...native, goal: { id: operation.goalId } },
    { ...native, goal: { id: operation.goalId, status: "invented" } }, { ...native, goal: undefined },
    { ...native, status: "paused" }, { ...native, status: ["updated"] },
    { ...native, operationId: undefined }, { ...native, sessionId: undefined },
    { ...native, runId: 123 }, { ...native, replayed: "true" },
  ];
  for (const response of responses) {
    const f = fixture(undefined, response); try {
      await assert.rejects(() => f.adapter.mutateGoal(f.args.conversation, operation, undefined, "native-protocol-session"), failure => {
        const typed = failure as { code: string; deliveryOutcome: string };
        assert.equal(typed.code, "gateway_goal_outcome_unknown"); assert.equal(typed.deliveryOutcome, "unknown"); return true;
      });
      assert.equal(f.calls.length, 1, "A response mismatch cannot issue another mutation");
    } finally { await f.adapter.close(); }
  }
});

test("a requested completion never substitutes for the exact returned goal status", async () => {
  const operation: NativeGoalMutation = { goalId: "native-protocol-goal", operationId: "exact-goal-operation", issuedAtMs: 1234, action: "complete" };
  const f = fixture(undefined, { goalId: operation.goalId, operationId: operation.operationId, action: operation.action,
    sessionId: "native-protocol-session", status: "updated", goal: { id: operation.goalId, status: "paused" } }); try {
    assert.equal((await f.adapter.mutateGoal(f.args.conversation, operation, undefined, "native-protocol-session")).status, "paused");
  } finally { await f.adapter.close(); }
});

async function successorDeliveryFixture(patch: Record<string, unknown> = {}) {
  const f = fixture(undefined, undefined, { status: "done", lastRunId: "announce-successor", parentSessionKey: null, hasActiveRun: false, activeRunIds: [],
    updatedAt: Date.now() + 10_000, goal: { id: "original-goal", objective: "Save alpha and beta", status: "active", updatedAt: 10 }, ...patch });
  const database = new HouseholdDatabase(":memory:"), store = new SqliteHouseholdStore(database, f.adapter);
  database.insertConversation(f.args.conversation);
  const text = "Save alpha and beta", hash = createHash("sha256").update(text).digest("hex");
  database.submissions.enqueue({ submissionId: "original-source", conversationId: f.args.conversation.id, profileId: "alex", agentId: "main", textHash: hash,
    requestHash: hash, payload: { kind: "message", text, goalStart: { issuedAtMs: Date.now() } }, taskContext: { mode: "task", artifactIds: [] } });
  const claim = database.submissions.claimNext(2, 60_000)!;
  database.submissions.accepted(claim.receipt.submissionId, claim.leaseToken!, { ...claim.receipt, status: "running", runId: "original-root", goalId: "original-goal" });
  return { ...f, database, store, receipt: () => database.submissions.get("original-source")!.receipt };
}

test("the actual adapter observes the terminal same-goal announce and delivery reports missing task proof", async () => {
  const f = await successorDeliveryFixture(); try {
    const state = await f.adapter.getRunState(f.args.conversation, "original-root", "original-goal");
    assert.equal(state.status, "complete"); assert.equal(state.runId, "announce-successor"); assert.equal(state.goalId, "original-goal");
    assert.equal(f.calls.some(call => call.method === "agent.wait"), false, "An explicit current terminal row needs no older-run observation");
    await f.store.reconcileRuns();
    assert.equal(f.receipt().status, "failed"); assert.equal(f.receipt().failureCode, "task_incomplete_after_native_run");
    assert.equal(f.receipt().goalId, "original-goal"); assert.equal((await f.adapter.getContext(f.args.conversation)).goal!.status, "active");
    assert.ok(f.calls.every(call => call.method === "sessions.describe"), "Reconciliation cannot send work or mutate the goal");
  } finally { await f.store.close(); }
});

test("a same-goal terminal successor preserves a durable human question instead of claiming task success", async () => {
  const f = await successorDeliveryFixture(); try {
    f.database.updateCheckpoint(f.args.conversation.id, { nativeSessionId: "native-protocol-session", nativeGoalId: "original-goal", expectedRevision: 0,
      phase: "waiting_for_user", questionArtifactId: "artifact-" + "a".repeat(64), checkpointArtifactId: null });
    await f.store.reconcileRuns();
    assert.equal(f.receipt().status, "waiting_for_user"); assert.equal(f.receipt().failureCode, null);
    assert.equal((await f.adapter.getContext(f.args.conversation)).goal!.status, "active");
  } finally { await f.store.close(); }
});

test("stale, unrelated, child and active observations cannot settle the original source", async () => {
  for (const patch of [{ updatedAt: Date.now() - 100_000 }, { goal: { id: "different-goal", objective: "Other work", status: "active", updatedAt: 10 } },
    { key: "another-session" }, { parentSessionKey: "different-parent" }, { hasActiveRun: true }, { hasActiveSubagentRun: true }]) {
    const f = await successorDeliveryFixture(patch); try {
      await f.store.reconcileRuns();
      assert.equal(f.receipt().status, "running", JSON.stringify(patch)); assert.equal(f.receipt().failureCode, null);
      assert.equal(f.receipt().goalId, "original-goal");
      assert.equal(f.calls.some(call => call.method === "chat.send" || call.method === "sessions.goal.update"), false);
    } finally { await f.store.close(); }
  }
});

test("unanchored later rows stay unknown and active same-goal work never consults an old completed wait", async () => {
  const row = { status: "done", lastRunId: "announce-successor", parentSessionKey: null,
    goal: { id: "original-goal", objective: "Save both entries", status: "active", updatedAt: 10 } };
  const unanchored = fixture(undefined, undefined, row); try {
    assert.equal((await unanchored.adapter.getRunState(unanchored.args.conversation, "original-root")).status, "unknown");
    assert.equal((await unanchored.adapter.getRunState(unanchored.args.conversation, "original-root", "different-goal")).status, "unknown");
  } finally { await unanchored.adapter.close(); }
  const active = fixture(undefined, undefined, { ...row, status: "running", hasActiveRun: true }, { status: "ok" }); try {
    assert.equal((await active.adapter.getRunState(active.args.conversation, "original-root", "original-goal")).status, "running");
    assert.equal(active.calls.some(call => call.method === "agent.wait"), false);
  } finally { await active.adapter.close(); }
});

test("a question reply explicitly binds the absence of a native goal and still fences session changes",async()=>{
  const f=fixture();try{
    const packet={mode:"conversation" as const,artifactIds:[],replyToQuestionId:"artifact-"+"d".repeat(64),expectedSessionId:"native-protocol-session",expectedGoalId:null};
    const result=await f.adapter.submitMessage({...f.args,taskContext:packet});assert.equal(result.runId,"native-protocol-run");
    assert.equal(f.calls.find(call=>call.method==="chat.send")!.params.sessionId,"native-protocol-session");
    f.session.goal={id:"unrelated-new-goal",status:"active",objective:"Other request",updatedAt:Date.now()} as any;
    await assert.rejects(()=>f.adapter.submitMessage({...f.args,submissionId:"reply-after-goal-change",taskContext:packet}),/question_binding_conflict/);
    assert.equal(f.calls.filter(call=>call.method==="chat.send").length,1);
  }finally{await f.adapter.close();}
});

test("an exact independent turn can finish while another root continuation remains pending",async()=>{
  const f=fixture(undefined,undefined,{hasActiveSubagentRun:true,subagentRunState:"paused",lastRunId:"side-run",status:"done"},{status:"ok",runId:"side-run"});try{
    assert.equal((await f.adapter.getRunState(f.args.conversation,"side-run","original-goal")).status,"running");
    const exact=await f.adapter.getExactRunState(f.args.conversation,"side-run");assert.equal(exact.status,"complete");assert.equal(exact.runId,"side-run");assert.equal(exact.updatedAt,null);
    assert.equal((await f.adapter.getExactRunState(f.args.conversation,"another-run")).status,"unknown");
  }finally{await f.adapter.close();}
});

test("native analysis observes the admitted session and exact run when the child projection omits lastRunId", async () => {
  const childSessionKey = "agent:household-analysis:subagent:fixture";
  const parentSessionKey = "agent:main:hardy-home:protocol-fixture";
  const identity = { childSessionKey, parentSessionKey, runId: "exact-analysis-run",
    expectedSessionId: "exact-analysis-session", rootTaskId: "original-task", assertCurrent() {} };
  const row = { key: childSessionKey, agentId: "household-analysis", parentSessionKey, sessionId: identity.expectedSessionId };
  const options = { restrictedRuntimeCheck: { value: async () => {} }, restrictedSessionCheck: { value: async () => {} } };
  const running = fixture(undefined, undefined, { ...row, status: "running", hasActiveRun: true }, { status: "timeout", runId: identity.runId });
  Object.defineProperties(running.adapter, options);
  try { assert.equal((await running.adapter.observeAnalysisChild(identity)).state, "running"); }
  finally { await running.adapter.close(); }
  const complete = fixture(undefined, undefined, { ...row, status: "done" }, { status: "ok", runId: identity.runId, stopReason: "end_turn" });
  Object.defineProperties(complete.adapter, options);
  try {
    assert.equal((await complete.adapter.observeAnalysisChild(identity)).state, "complete");
    await assert.rejects(() => complete.adapter.observeAnalysisChild({ ...identity, expectedSessionId: "another-session" }), /analysis_child_binding_invalid/);
    await assert.rejects(() => complete.adapter.observeAnalysisChild({ ...identity, runId: "unrelated-run" }), /analysis_child_binding_invalid/);
  } finally { await complete.adapter.close(); }
});

for (const [contextMode, thinkingLevel, model] of [
  ["fast", "low", "strata/qwen4-35b-a3b"],
  ["middle", "medium", "strata/qwen4-35b-a3b"],
  ["high", "high", "strata/qwen4-35b-a3b-256k"],
] as const) {
  test("selected " + contextMode + " reasoning patches the expected Main model before sending in the same chat", async () => {
    const f = fixture();
    try {
      await f.adapter.submitMessage({
        ...f.args, submissionId: "earlier-extra-high", taskContext: { mode: "conversation", artifactIds: [], contextMode: "high" },
      });
      await f.adapter.submitMessage({
        ...f.args, taskContext: { mode: "conversation", artifactIds: [], contextMode },
      });
      assert.deepEqual(f.calls.map(call => call.method), ["sessions.patch", "chat.send", "sessions.patch", "chat.send"]);
      assert.deepEqual(f.calls[0].params, {
        key: f.args.conversation.sessionKey,
        agentId: "main",
        model: "strata/qwen4-35b-a3b-256k",
        thinkingLevel: "high",
      });
      assert(validateSessionsPatchParams(f.calls[2].params));
      assert.deepEqual(f.calls[2].params, {
        key: f.args.conversation.sessionKey,
        agentId: "main",
        model,
        thinkingLevel,
      });
      assert.equal(f.calls[3].params.idempotencyKey, f.args.submissionId);
    } finally {
      await f.adapter.close();
    }
  });
}

test('long internal histories retain user replies across native pages and deduplicate overlapping stable IDs',async()=>{
 const newest={role:'assistant',content:'Complete review',__openclaw:{id:'final'}};
 const boundary={role:'assistant',content:'Earlier update',__openclaw:{id:'boundary'}};
 const history=(p:any)=>p.offset===200?{sessionId:'same',messages:[{role:'user',content:'Review my emails',__openclaw:{id:'request'}},boundary],hasMore:false}:{sessionId:'same',messages:[boundary,...Array.from({length:198},()=>({role:'toolResult',content:'Internal data'})),newest],hasMore:true,nextOffset:200};
 const f=fixture(undefined,undefined,{},undefined,history);
 try{const messages=await f.adapter.listMessages(f.args.conversation);assert.deepEqual(messages.map(m=>m.id),['request','boundary','final']);}
 finally{await f.adapter.close();}
});
test('a native session rollover during paging returns a recoverable error instead of mixed history',async()=>{
 const f=fixture(undefined,undefined,{},undefined,(p:any)=>({sessionId:p.offset?'successor':'predecessor',messages:[],hasMore:!p.offset,nextOffset:200}));
 try{await assert.rejects(f.adapter.listMessages(f.args.conversation),{code:'history_session_changed',retryable:true});}
 finally{await f.adapter.close();}
});
test('history detects invalid native continuation offsets',async()=>{
 for(const nextOffset of [undefined,-1,1.5,200]){
  const f=fixture(undefined,undefined,{},undefined,()=>({sessionId:'same',messages:[],hasMore:true,nextOffset}));
  try{await assert.rejects(f.adapter.listMessages(f.args.conversation),{code:'history_pagination_invalid'});}
  finally{await f.adapter.close();}
 }
});

test("an omitted selection restores the 128K Main model and keeps legacy high reasoning", async () => {
  const f=fixture(undefined,undefined,{model:"qwen3.8:27b-q4_K_M-256k",thinkingLevel:"high"});
  try {
    await f.adapter.submitMessage(f.args);
    const patch=f.calls.find(call=>call.method==="sessions.patch")!;
    assert.deepEqual(patch.params,{key:f.args.conversation.sessionKey,agentId:"main",model:"strata/qwen4-35b-a3b",thinkingLevel:"high"});
    assert(f.calls.indexOf(patch)<f.calls.findIndex(call=>call.method==="chat.send"));
  } finally {await f.adapter.close();}
});

test("the native context failure reaches the durable app receipt without raw error text or resending",async()=>{
  const f=fixture(undefined,undefined,{status:"failed",lastRunId:"context-run",lastRunError:"Context overflow: prompt too large for the model. Private diagnostic suffix.",updatedAt:Date.now()+10000});
  const database=new HouseholdDatabase(":memory:"),store=new SqliteHouseholdStore(database,f.adapter);
  try {
    database.insertConversation(f.args.conversation);
    const hash=createHash("sha256").update("Synthetic request").digest("hex");
    database.submissions.enqueue({submissionId:"context-source",conversationId:f.args.conversation.id,profileId:"alex",agentId:"main",textHash:hash,requestHash:hash,payload:{kind:"message",text:"Synthetic request"},taskContext:{mode:"conversation",artifactIds:[]}});
    const claim=database.submissions.claimNext(2,60000)!;
    database.submissions.accepted(claim.receipt.submissionId,claim.leaseToken!,{...claim.receipt,status:"running",runId:"context-run"});
    await store.reconcileRuns();
    const receipt=database.submissions.get("context-source")!.receipt;
    assert.equal(receipt.status,"failed");assert.equal(receipt.failureCode,"native_context_overflow");
    assert(!JSON.stringify(receipt).includes("Private diagnostic"));
    assert(f.calls.every(call=>call.method==="sessions.describe"));
  } finally {await store.close();}
});
