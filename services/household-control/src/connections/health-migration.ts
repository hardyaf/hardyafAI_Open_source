import { createHash } from "node:crypto";
import type { ConnectionRecord, ConnectionVault } from "./contracts.ts";
import type { ConnectionRepository } from "./repository.ts";

// A legacy binding is evidence only when its existing secret is already pinned
// to this owner and Health identity. Never invent consent or modify the vault.
export type LegacyHealthBinding = { expectedIdentity: string; credentialSecretId: string };

export type MigrationState = "migrated" | "already_linked" | "skipped" | "failed";

export type MigrationReport = {
  profileId: string;
  state: MigrationState;
  /** Stable machine-readable reason for skipped/failed states; safe to log. */
  reason?: string;
  connectionId?: string;
};

/** Identity-pinning digest, identical to the one ConnectionsService applies. */
export const healthIdentityDigest = (healthUserId: string): string =>
  createHash("sha256").update(healthUserId).digest("hex");

export type MigrationOptions = {
  store: Pick<ConnectionRepository, "healthLink" | "list" | "importLegacyHealth">;
  vault: Pick<ConnectionVault, "read">;
  /** Legacy protected-config bindings (fitbit.cloud.profiles), keyed by profile id. */
  legacy: Record<string, LegacyHealthBinding>;
  /** Owners searched for the Google OAuth application (household provider first). */
  clientOwners?: (profileId: string) => string[];
  now?: () => number;
};

export async function migrateLegacyHealthBindings(options: MigrationOptions): Promise<MigrationReport[]> {
  const reports: MigrationReport[] = [];
  const now = new Date(options.now?.() ?? Date.now()).toISOString();
  for (const [profileId, binding] of Object.entries(options.legacy)) {
    try {
      // 1. Never touch an existing link.
      if (options.store.healthLink?.(profileId)) {
        reports.push({ profileId, state: "already_linked" });
        continue;
      }
      // 2. Read and validate the legacy credential. Read-only: no secret rewrite.
      let secret: Record<string, unknown>;
      try {
        secret = JSON.parse(await options.vault.read(binding.credentialSecretId)) as Record<string, unknown>;
      } catch {
        reports.push({ profileId, state: "skipped", reason: "legacy_secret_unavailable" });
        continue;
      }
      if (secret?.type !== "google_oauth_v1" ||
          typeof secret.refreshToken !== "string" || !secret.refreshToken ||
          typeof secret.clientId !== "string" || !secret.clientId ||
          typeof secret.clientSecretId !== "string" || !secret.clientSecretId ||
          typeof secret.email !== "string" || !secret.email ||
          typeof secret.accountId !== "string" || !secret.accountId) {
        reports.push({ profileId, state: "skipped", reason: "legacy_secret_incomplete" });
        continue;
      }
      // 3. Identity pinning: the secret must already carry the pinned Health identity.
      //    ConnectionsService.#refreshGoogle enforces both fields on every read.
      if (secret.healthPin !== binding.expectedIdentity) {
        reports.push({ profileId, state: "skipped", reason: secret.healthPin === undefined
          ? "legacy_secret_missing_health_pin" : "legacy_secret_identity_mismatch" });
        continue;
      }
      if (secret.healthOwner !== profileId) {
        reports.push({ profileId, state: "skipped", reason: secret.healthOwner === undefined
          ? "legacy_secret_missing_health_owner" : "legacy_secret_identity_mismatch" });
        continue;
      }
      // 4. A connected Google OAuth application must match the credential's client
      //    and client-secret reference, exactly as the refresh path requires.
      const owners = options.clientOwners?.(profileId) ?? [profileId];
      const hasClient = owners.some(owner => options.store.list(owner).some(row =>
        row.kind === "google_client" && row.status === "connected" &&
        row.clientId === secret.clientId && row.secretId === secret.clientSecretId));
      if (!hasClient) {
        reports.push({ profileId, state: "skipped", reason: "google_client_not_configured" });
        continue;
      }
      // Revalidate under the write lock after async vault access.
      const id = "connection-" + createHash("sha256").update(profileId + "\0legacy-health-migration").digest("hex").slice(0, 32);
      const scopes = Array.isArray(secret.scopes) && secret.scopes.every(scope => typeof scope === "string")
        ? secret.scopes as string[] : [];
      const record: ConnectionRecord = {
        id, ownerProfileId: profileId, label: "Google Health (migrated from protected config)",
        kind: "google", preset: "google_account", account: secret.email, accountId: secret.accountId, scopes,
        secretId: binding.credentialSecretId, status: "connected", createdAt: now, updatedAt: now,
      };
      const result=options.store.importLegacyHealth(record,healthIdentityDigest(binding.expectedIdentity),
        owners,secret.clientId,secret.clientSecretId);
      if(result==="migrated") reports.push({profileId,state:"migrated",connectionId:id});
      else if(result==="already_linked") reports.push({profileId,state:"already_linked"});
      else reports.push({profileId,state:result==="fitbit_binding_conflict"?"failed":"skipped",reason:result});
    } catch {
      reports.push({ profileId, state: "failed", reason: "migration_error" });
    }
  }
  return reports;
}

/**
 * Boot-time wiring drift check (HH-FITBIT-002): the Fitbit wiring spans the
 * protected domain configuration and the Connections store, and a release can
 * carry one without the other. Surface the mismatch at startup instead of
 * failing silently at the first read.
 */
export type FitbitDrift = {
  profileId: string;
  issue: "cloud_link_missing";
  /** Actionable owner guidance, safe to log. */
  guidance: string;
};

export function fitbitWiringDrift(options: {
  /** Profiles with a device binding in the protected fitbit.profiles config. */
  deviceProfiles: string[];
  cloudLinkPresent: (profileId: string) => boolean;
}): FitbitDrift[] {
  const drift: FitbitDrift[] = [];
  for (const profileId of options.deviceProfiles) {
    if (!options.cloudLinkPresent(profileId)) {
      drift.push({ profileId, issue: "cloud_link_missing",
        guidance: "Device sync can work without a Health link. For stats (fitbit_cloud_not_configured), add Google Health in this member’s Connections. See /workspace/fitbit-kids/CLOUD-SETUP-CHECKLIST.md." });
    }
  }
  return drift;
}
