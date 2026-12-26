// The selected account is separate from the signed actor and its cancellation context.
export const fitbitMemberField = {
  type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
  description: "Tracker owner's household profile ID. Omit for the signed speaker. With owner permission, select the intended member explicitly and retain that ID across follow-ups and pages.",
};
const memberIdPattern=new RegExp(fitbitMemberField.pattern);
export function fitbitMember(memberId:unknown,speaker:string):string {
  if(memberId===undefined)return speaker;
  if(typeof memberId!=="string" || !memberIdPattern.test(memberId))throw fitbitError("invalid_fitbit_member",400);
  return memberId;
}

export type FitbitPhase = "idle" | "starting" | "running" | "stopping" | "needs_help" | "unavailable";
export type FitbitSnapshot = {
  available: true; proximityHint: string; phase: FitbitPhase; sessionId: string | null;
  startedAt: string | null; endsAt: string | null;
  lastSyncTime: null; syncVerified: false; dataConnection: "not_connected" | "connected" | "needs_reauthorization" | "unknown";
};
export type FitbitCloudBinding = { expectedIdentity: string; credentialSecretId: string };
export type FitbitCloudConfiguration = {
  profiles: Record<string, FitbitCloudBinding>;
  defaultSourceFamily?: "all-sources" | "google-wearables";
};
export type FitbitConfiguration = {
  controller: string; locationLabel?: string; profiles: Record<string, { guestId: "guest1" | "guest2" }>;
  cloud?: FitbitCloudConfiguration;
};
export interface FitbitController {
  execute(action: "status" | "start" | "stop", guestId: "guest1" | "guest2", assertCurrent: () => void): Promise<unknown>;
}
export function fitbitError(code: string, statusCode = 503) {
  return Object.assign(new Error(code), { statusCode });
}
export function projectSnapshot(value: unknown, locationLabel = "the home server"): FitbitSnapshot {
  const raw = value as Record<string, unknown>;
  if (!raw || raw.version !== 1 || raw.ok !== true ||
      !["idle","starting","running","stopping","needs_help","unavailable"].includes(String(raw.phase)))
    throw fitbitError("fitbit_status_unavailable");
  const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  return { available: true, proximityHint: "Keep your Fitbit near " + locationLabel + " during your sync session.", phase: raw.phase as FitbitPhase,
    sessionId: typeof raw.sessionId === "string" && /^[a-f0-9]{32}$/.test(raw.sessionId) ? raw.sessionId : null,
    startedAt: date(raw.startedAt), endsAt: date(raw.endsAt),
    lastSyncTime: null, syncVerified: false, dataConnection: "not_connected" };
}
