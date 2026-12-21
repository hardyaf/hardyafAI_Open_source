import { isFamilyChat } from "../family-routing.ts";
import type { AuthorizedScope } from "./native-scope.ts";

export function familyWorkshop(scope: AuthorizedScope | undefined): boolean {
  scope?.principal.assertCurrent();
  return Boolean(scope && isFamilyChat(scope.conversation) && scope.principal.originDeviceId && scope.mode === "normal");
}

/** A schedule may inherit the workshop; its data and delivery grants still come from its declaration. */
export function familyWorkSession(scope: AuthorizedScope | undefined): boolean {
  return familyWorkshop(scope) || Boolean(scope?.mode === "normal" && scope.conversation.agentId === "main" &&
    scope.packet?.origin?.kind === "scheduled" && scope.packet.scheduledFamilyWorkshop);
}

/** Existing profile/grant/source owners supply all authority; no workshop identity store. */
export function workshopAuthorized(ownerProfileId: string | undefined,
  profile: { id: string; role: string } | undefined, scope: AuthorizedScope | undefined): boolean {
  scope?.principal.assertCurrent();
  const personal = scope && ("configuredGrant" in scope ? scope.configuredGrant : scope.grant);
  return Boolean(ownerProfileId && scope && profile?.role === "admin" && profile.id === ownerProfileId &&
    scope.conversation.ownerProfileId === profile.id && scope.principal.profileId === profile.id &&
    scope.principal.audience === "private" && scope.mode !== "diagnostic" &&
    personal?.enabled && personal.scopes.includes("personal"));
}
