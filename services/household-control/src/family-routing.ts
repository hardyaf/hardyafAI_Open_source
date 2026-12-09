import type { Conversation, FamilyProfile } from "./domain.ts";

// The service generates this namespace. Historical session keys keep their original native route.
export const familyAgentId = "main";
export function familyRoute(id: string) {
  return { agentId: familyAgentId, sessionKey: "hardy-home:family:" + id };
}
export function isFamilyChat(chat: Pick<Conversation, "id" | "agentId" | "sessionKey">): boolean {
  return chat.agentId === familyAgentId && chat.sessionKey === "hardy-home:family:" + chat.id;
}
export function ownsChat(profile: FamilyProfile, chat: Conversation): boolean {
  return chat.ownerProfileId === profile.id && (isFamilyChat(chat) || chat.agentId === profile.agentId);
}
export function canSpeak(profile: FamilyProfile, chat: Conversation): boolean {
  return !chat.deletedAt && profile.capabilities.includes("chat") && (ownsChat(profile, chat) ||
    isFamilyChat(chat) && chat.audience === "household" && profile.capabilities.includes("viewHouseholdStatus"));
}
