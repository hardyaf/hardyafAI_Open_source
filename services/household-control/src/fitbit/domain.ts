import { NativeDomainError, descriptor } from "../domains/native-contracts.ts";
import type { NativeDomainContext, NativeToolDescriptor } from "../domains/native-contracts.ts";
import { choice, integer, record } from "../domains/native-validation.ts";
import { projectSnapshot } from "./contracts.ts";
import type { FitbitConfiguration } from "./contracts.ts";
import { civilRange, identityMatches, projectDevices, projectSteps } from "./health.ts";
import type { FitbitCivilRange, FitbitHealthPort, FitbitHealthSourceFamily } from "./health.ts";

/**
 * Conversational Fitbit control for the signed speaker's own profile.
 * The physical lifecycle stays exactly as the device API defines it:
 * fixed controller, fixed guest binding from the protected domain
 * configuration, native systemd units, radio exclusivity and bounded
 * 20-minute sessions. This domain adds only a profile-scoped chat
 * surface over the same controller; clients still cannot select a
 * guest, path, unit or account.
 */

export const fitbitTools: NativeToolDescriptor[] = [
  descriptor("household_fitbit_status",
    "Read the signed speaker's own Fitbit sync-session state: phase, session timing and the proximity hint for the home server's Bluetooth antenna. A started session is not proof that new data uploaded; last successful sync stays unconfirmed unless a cloud read verifies it.",
    "fitbit.read", {}, []),
  descriptor("household_fitbit_sync",
    "Start or stop the signed speaker's own bounded Fitbit sync session on their bound guest. Start boots the guest and opens the official Google Health app; the tracker must stay near the home server during the session (up to 20 minutes, then it stops itself). Only the bound owner can control the session; another active session makes this fail busy. Stopping ends only the signed speaker's session.",
    "fitbit.control",
    { action: { type: "string", enum: ["start", "stop"], description: "start begins the session; stop ends only the signed speaker's active session." } },
    ["action"], "write"),
  descriptor("household_fitbit_stats",
    "Read the signed speaker's own Google Health cloud data for their Fitbit: daily steps (with total) or paired devices with last-sync time. To connect, use Connections → Google account → Google Health in the speaker’s own profile. The steps chart is in Connections. Show the date range and note gaps. Window is at most 30 days. Missing or unworn data is not proof of a zero-step sync. Never another person's data.",
    "fitbit.read",
    { metric: { type: "string", enum: ["steps", "devices"], description: "steps returns daily step rollups; devices returns paired devices and last-sync times." },
      days: { type: "integer", minimum: 1, maximum: 30, description: "Steps window in days ending today (default 7)." },
      sourceFamily: { type: "string", enum: ["all-sources", "google-wearables"], description: "all-sources is the reconciled mixed-source view; google-wearables restricts to Google/Fitbit trackers. Label the chosen source." } },
    []),
];

export type FitbitControllerRunner = {
  runJson(binary: string, args: readonly string[], options: {
    timeoutMs: number; maxBytes: number; assertCurrent?: () => void;
    env?: Record<string, string>; effect?: boolean; errorEnvelopeExitCode?: 1; signal?: AbortSignal;
  }): Promise<unknown>;
};

export class FitbitDomain {
  private readonly config: FitbitConfiguration | undefined;
  private readonly runner: FitbitControllerRunner;
  private readonly health: FitbitHealthPort | undefined;
  private readonly timeZone: string;
  private readonly privateReader?: (args:unknown,context:NativeDomainContext)=>Promise<unknown>;
  constructor(config: FitbitConfiguration | undefined, runner: FitbitControllerRunner, health?: FitbitHealthPort, timeZone = "America/New_York", privateReader?: (args:unknown,context:NativeDomainContext)=>Promise<unknown>) {
    this.privateReader=privateReader;
    this.config = config; this.runner = runner; this.health = health; this.timeZone = timeZone;
  }
  private binding(context: NativeDomainContext): { guestId: "guest1" | "guest2" } {
    context.assertCurrent();
    const value = this.config?.profiles?.[context.profileId];
    if (!value || !["guest1","guest2"].includes(value.guestId)) throw new NativeDomainError("fitbit_not_bound", 403);
    return value;
  }
  private async control(action: "status" | "start" | "stop", guestId: "guest1" | "guest2", context: NativeDomainContext): Promise<unknown> {
    if (!this.config) throw new NativeDomainError("fitbit_not_bound", 403);
    const uid = process.getuid?.();
    if (uid === undefined) throw new NativeDomainError("fitbit_controller_unavailable", 503);
    const runtime = "/run/user/" + uid;
    const value = await this.runner.runJson(this.config.controller, [action, guestId], {
      timeoutMs: 8_000, maxBytes: 16_384, assertCurrent: () => context.assertCurrent(),
      env: { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: "unix:path=" + runtime + "/bus" },
      effect: action !== "status", errorEnvelopeExitCode: 1, signal: context.signal,
    }) as { ok?: boolean; error?: { code?: string; status?: number; outcome?: string } };
    context.assertCurrent();
    if (value?.ok === false) {
      const code = value.error?.code;
      if (!code || !/^fitbit_[a-z_]{1,60}$/.test(code)) throw new NativeDomainError("fitbit_controller_unavailable", 503);
      throw new NativeDomainError(code, [409, 503].includes(value.error?.status ?? 0) ? value.error!.status : 503,
        value.error?.outcome === "not_sent" ? "not_sent" : "unknown");
    }
    return value;
  }
  private async stats(args: unknown, context: NativeDomainContext): Promise<unknown> {
    const input = record(args);
    const cloud = this.config?.cloud;
    const binding = cloud?.profiles?.[context.profileId];
    if (!cloud || !binding) throw new NativeDomainError("fitbit_cloud_not_configured", 503);
    if (!this.health) throw new NativeDomainError("fitbit_cloud_unavailable", 503);
    const metric = choice(input.metric, ["steps", "devices"], "steps") as "steps" | "devices";
    const days = integer(input.days, 7, 1, 30);
    const sourceFamily = choice(input.sourceFamily, ["all-sources", "google-wearables"],
      cloud.defaultSourceFamily ?? "google-wearables") as FitbitHealthSourceFamily;
    context.assertCurrent();
    const accessToken = await this.health.accessToken(context.profileId);
    context.assertCurrent();
    const identity = await this.health.getIdentity(accessToken);
    context.assertCurrent();
    // Pin the Health user identity before presenting any data (docs requirement).
    if (!identityMatches(identity, binding.expectedIdentity)) throw new NativeDomainError("fitbit_identity_mismatch", 403);
    if (metric === "devices") {
      const devices = projectDevices(await this.health.listPairedDevices(accessToken));
      context.assertCurrent();
      return { metric: "devices", devices };
    }
    const range: FitbitCivilRange = civilRange(this.timeZone, days);
    const steps = projectSteps(await this.health.stepsDailyRollUp(accessToken, range, sourceFamily), range);
    context.assertCurrent();
    return { metric: "steps", sourceFamily, range, countSum: steps.countSum, days: steps.days };
  }
  async execute(name: string, args: unknown, context: NativeDomainContext): Promise<unknown> {
    if(name==="household_fitbit_stats" && this.privateReader){
      context.assertCurrent();
      return this.privateReader(args,context);
    }
    const binding = this.binding(context);
    if (name === "household_fitbit_status") {
      const snapshot = projectSnapshot(await this.control("status", binding.guestId, context), this.config?.locationLabel);
      return { fitbit: snapshot };
    }
    if (name === "household_fitbit_sync") {
      const input = record(args);
      const action = choice(input.action, ["start", "stop"]) as "start" | "stop";
      const snapshot = projectSnapshot(await this.control(action, binding.guestId, context), this.config?.locationLabel);
      return { accepted: true, fitbit: snapshot };
    }
    if (name === "household_fitbit_stats") return this.stats(args, context);
    throw new NativeDomainError("fitbit_tool_unknown", 404);
  }
}
