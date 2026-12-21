/** Projection at the provider adapter boundary. Never return transcript prose/errors. */
export type NativeDiagnosticObservation = {
  available: boolean;
  runMatched: boolean;
  sessionId: string | null;
  runId: string | null;
  status?: string;
  context: { promptTokens?: number; contextWindowTokens?: number; headroomTokens?: number; estimatedPromptTokens?: number; reserveTokens?: number; overflowTokens?: number; budgetRoute?: string; compactions?: number; finishReason?: string };
  events: Array<{ component: string; code: string; at: string }>;
  unavailable: string[];
};
const serviceFailures:Record<string,string>={
  native_goal_paused:"The native task was paused.",
  native_goal_binding_missing:"The native task binding was missing.",
  task_incomplete_after_native_run:"The run ended before the task completed.",
  new_task_requires_new_conversation:"The service requested a new conversation for the task.",
  native_context_overflow:"The model ran out of working context.",
  native_run_authority_changed:"The signed execution context changed during the run.",
  native_domain_outcome_unknown:"The native tool outcome could not be confirmed.",
  artifact_not_found:"The referenced artifact was missing.",
  memory_shared_write_requires_shared_conversation:"The memory service required a shared conversation.",
  dependency_failed:"A required service or earlier step failed.",
  scheduled_authorization_not_configured:"No scheduled authorization was configured.",
  invalid_all_day_boundary:"All-day events need YYYY-MM-DD dates. The end date is exclusive.",
  datetime_timezone_mismatch:"The timestamp offset does not match the selected calendar time zone.",
  invalid_text:"The tool rejected a text field.",
  memory_revision_conflict:"The memory revision changed before the write.",
  google_refresh_failed:"Google credential refresh failed.",
  google_refresh_grant_rejected:"Google rejected the refresh grant.",
  scope_not_authorized:"The service reported an authorization scope error.",
  data_replace_match_required:"The replacement could not match its target.",
  connection_destination_not_allowed:"The connector rejected the destination.",
  owner_data_access_required:"The service required owner data access.",
  source_reference_required:"The tool required a source reference.",
  household_calendar_scope_required:"The Calendar service reported a scope error.",
  file_path_or_content_required:"The tool required a path or content.",
};
// Errors can contain entire provider requests. Publish the cause, never the raw payload.
export function operationalFailure(raw:unknown):{code:string;message:string}|undefined{
  if(typeof raw!=="string"||!raw.trim())return;
  if(Object.hasOwn(serviceFailures,raw))return {code:raw,message:serviceFailures[raw]};
  const known:[RegExp,string,string][]=[
    [/malformed tool call|incomplete tool call|invalid JSON arguments|tool call.*(?:unreadable|incomplete)/i,"model_tool_call_malformed","The model returned an incomplete or malformed tool call."],
    [/context (?:length|window|overflow)|too many tokens|context_overflow/i,"context_overflow","The model ran out of working context."],
    [/rate.limit|too many requests|\b429\b/i,"rate_limit","The service rate limit was reached."],
    [/trusted_native_invocation_required/i,"trusted_native_invocation_required","The tool did not receive its native invocation context."],
    [/grant[_ ]expired|capability[_ ]expired/i,"grant_expired","The scheduled grant expired."],
    [/invalid_grant|reauthentication_required|reauthorization_required/i,"credential_reauthorization_required","The provider reported that the credential needs renewal."],
    [/unauthori[sz]ed|forbidden|permission denied|insufficientpermissions|\b40[13]\b/i,"access_denied","Access was denied."],
    [/timed?[-_ ]?out|deadline exceeded/i,"timeout","The operation timed out."],
    [/cancelled|canceled|aborted/i,"cancelled","The run was cancelled."],
    [/gateway.*(?:closed|unavailable|disconnect)|ECONN(?:REFUSED|RESET)|connection refused/i,"connection_unavailable","The service connection was interrupted."],
    [/delivery.*(?:fail|error|unavailable)|announce.*fail/i,"delivery_failed","The run could not deliver its report."],
    [/no response|empty response|no output/i,"missing_output","The model did not return an answer."],
  ];
  for(const [pattern,code,message] of known)if(pattern.test(raw))return {code,message};
  return {code:"unclassified_failure",message:"The service reported an error. No specific cause was recorded in the safe diagnostic fields."};
}

function object(value: unknown): Record<string,unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
function integer(value:unknown): value is number {return Number.isSafeInteger(value) && Number(value)>=0;}
const reasons=new Set(["stop","end_turn","max_tokens","length","tool_calls","tool_use","error","aborted","timeout","content_filter"]);
const states=new Set(["queued","running","done","failed","interrupted","killed","timeout"]);
export function projectNativeDiagnosticObservation(row: Record<string,unknown>, history: unknown, targetRunId: string | null,
  observedAt = new Date().toISOString()): NativeDiagnosticObservation {
  const runId=typeof row.lastRunId==="string"?row.lastRunId:null;
  const exact=Boolean(targetRunId && runId===targetRunId);
  const result:NativeDiagnosticObservation={available:true,runMatched:exact,sessionId:typeof row.sessionId==="string"?row.sessionId:null,
    runId,context:{},events:[],unavailable:[]};
  // A later turn's session-level counters cannot diagnose a different historical run.
  if(exact){
    if(states.has(String(row.status)))result.status=String(row.status);
    if(integer(row.contextTokens)&&row.contextTokens>0)result.context.contextWindowTokens=row.contextTokens;
    if(integer(row.compactionCount))result.context.compactions=row.compactionCount;
    const budget=object(row.contextBudgetStatus);
    if(budget.schemaVersion===1&&budget.source==="pre-prompt-estimate"&&(!budget.sessionId||budget.sessionId===row.sessionId)){
      if(integer(budget.estimatedPromptTokens))result.context.estimatedPromptTokens=budget.estimatedPromptTokens;
      if(integer(budget.contextTokenBudget)&&budget.contextTokenBudget>0)result.context.contextWindowTokens=budget.contextTokenBudget;
      if(integer(budget.remainingPromptBudgetTokens))result.context.headroomTokens=budget.remainingPromptBudgetTokens;
      if(integer(budget.effectiveReserveTokens))result.context.reserveTokens=budget.effectiveReserveTokens;
      if(integer(budget.overflowTokens))result.context.overflowTokens=budget.overflowTokens;
      if(["fits","compact_only","truncate_tool_results_only","compact_then_truncate"].includes(String(budget.route)))result.context.budgetRoute=String(budget.route);
    }
    if(row.lastRunError)result.events.push({component:"native",code:operationalFailure(row.lastRunError)?.code??"provider_or_runtime_error_recorded",at:observedAt});
  }
  const messages=object(history).messages;
  const selected=(Array.isArray(messages)?messages:[]).map(object).filter(message=>{
    const metadata=object(message.__openclaw);
    return Boolean(targetRunId && (message.runId===targetRunId || metadata.runId===targetRunId));
  });
  for(const message of selected){
    if(message.role==="toolResult"&&message.isError===true){
      const details=object(message.details);
      const failure=operationalFailure(details.errorCode??details.code??message.errorMessage);
      result.events.push({component:"tool",code:failure?.code??"tool_failure_recorded",at:observedAt});
    }
    if(message.role!=="assistant")continue;
    const reason=message.stopReason??message.finishReason;
    if(typeof reason==="string"&&reasons.has(reason))result.context.finishReason=reason;
    const usage=object(message.usage),input=usage.input??usage.inputTokens;
    if(integer(input)){
      const read=usage.cacheRead??usage.cacheReadTokens,write=usage.cacheWrite??usage.cacheWriteTokens;
      result.context.promptTokens=input+(integer(read)?read:0)+(integer(write)?write:0);
    }
    if(reason==="error"||message.errorMessage)result.events.push({component:"native",code:operationalFailure(message.errorMessage)?.code??"model_turn_error_recorded",at:observedAt});
  }
  const observation=object(object(history).runObservation);
  const terminalReason=observation.stopReason??observation.finishReason;
  if(typeof terminalReason==="string"&&reasons.has(terminalReason))result.context.finishReason=terminalReason;
  if(result.context.headroomTokens===undefined&&result.context.promptTokens!==undefined&&result.context.contextWindowTokens!==undefined)
    result.context.headroomTokens=Math.max(0,result.context.contextWindowTokens-result.context.promptTokens);
  for(const key of ["promptTokens","contextWindowTokens","headroomTokens","compactions","finishReason"] as const)
    if(result.context[key]===undefined)result.unavailable.push(key);
  if(!exact)result.unavailable.push("historical_session_snapshot");
  return result;
}
