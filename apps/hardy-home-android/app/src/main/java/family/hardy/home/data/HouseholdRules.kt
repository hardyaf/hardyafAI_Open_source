package family.hardy.home.data

import family.hardy.home.model.HouseholdCapability
import family.hardy.home.model.HouseholdUiState
import family.hardy.home.model.InteractionMode
import family.hardy.home.model.PersonStatus

object HouseholdRules {
    fun shouldQueue(
        status: PersonStatus,
        activeRuns: Int,
        maxActiveRuns: Int,
    ): Boolean = status != PersonStatus.Working && activeRuns >= maxActiveRuns

    fun canViewDiagnostics(capabilities: Set<HouseholdCapability>): Boolean =
        HouseholdCapability.ViewDiagnostics in capabilities

    fun canCreateHouseholdConversation(role: String, capabilities: Set<HouseholdCapability>): Boolean =
        role in setOf("admin", "adult", "child") && HouseholdCapability.ViewHouseholdStatus in capabilities

    fun newConversationAudience(
        role: String,
        capabilities: Set<HouseholdCapability>,
        privateOnly: Boolean = false,
    ): String = if (!privateOnly && role != "child" && canCreateHouseholdConversation(role, capabilities)) "household" else "private"

    fun implicitConversationAudience(state: HouseholdUiState): String =
        newConversationAudience(
            state.currentProfile.role,
            state.capabilities,
            privateOnly = requiresPrivateConversation(state.interactionMode) || state.focus?.scope == "personal",
        )

    fun requiresPrivateConversation(mode: InteractionMode): Boolean =
        mode == InteractionMode.BrainDump || mode == InteractionMode.Diagnostic

    fun canUseInteractionMode(
        mode: InteractionMode,
        role: String,
        capabilities: Set<HouseholdCapability>,
        shared: Boolean,
    ): Boolean {
        if (role == "child" && mode != InteractionMode.Conversation) return false
        if (shared && requiresPrivateConversation(mode)) return false
        return mode != InteractionMode.Diagnostic || role == "admin" && canViewDiagnostics(capabilities)
    }
}
