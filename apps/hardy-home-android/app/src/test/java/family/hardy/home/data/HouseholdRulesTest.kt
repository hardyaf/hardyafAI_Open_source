package family.hardy.home.data

import family.hardy.home.model.HouseholdCapability
import family.hardy.home.model.InteractionMode
import family.hardy.home.model.PersonStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HouseholdRulesTest {
    @Test
    fun newHouseholdChatsFollowProfileEligibilityAndPrivateIntent() {
        val household = setOf(HouseholdCapability.Chat, HouseholdCapability.ViewHouseholdStatus)
        assertEquals("household", HouseholdRules.newConversationAudience("admin", household))
        assertEquals("household", HouseholdRules.newConversationAudience("adult", household))
        assertEquals("private", HouseholdRules.newConversationAudience("adult", setOf(HouseholdCapability.Chat)))
        assertEquals("private", HouseholdRules.newConversationAudience("child", household))
        assertEquals("private", HouseholdRules.newConversationAudience("admin", household, privateOnly = true))
    }

    @Test
    fun brainDumpAndDiagnosticsCanOnlyUsePrivateChats() {
        val diagnostics = setOf(HouseholdCapability.Chat, HouseholdCapability.ViewDiagnostics)
        assertTrue(HouseholdRules.requiresPrivateConversation(InteractionMode.BrainDump))
        assertTrue(HouseholdRules.requiresPrivateConversation(InteractionMode.Diagnostic))
        assertTrue(HouseholdRules.canUseInteractionMode(InteractionMode.BrainDump, "adult", diagnostics, shared = false))
        assertTrue(HouseholdRules.canUseInteractionMode(InteractionMode.Diagnostic, "admin", diagnostics, shared = false))
        assertFalse(HouseholdRules.canUseInteractionMode(InteractionMode.BrainDump, "admin", diagnostics, shared = true))
        assertFalse(HouseholdRules.canUseInteractionMode(InteractionMode.Diagnostic, "admin", diagnostics, shared = true))
        assertFalse(HouseholdRules.canUseInteractionMode(InteractionMode.Diagnostic, "adult", diagnostics, shared = false))
        assertFalse(HouseholdRules.canUseInteractionMode(InteractionMode.BrainDump, "child", diagnostics, shared = false))
        assertTrue(HouseholdRules.canUseInteractionMode(InteractionMode.Conversation, "adult", diagnostics, shared = true))
    }

    @Test
    fun thirdPersonQueuesWhenBothSlotsAreOccupied() {
        assertTrue(HouseholdRules.shouldQueue(PersonStatus.Available, activeRuns = 2, maxActiveRuns = 2))
    }

    @Test
    fun alreadyRunningPersonDoesNotConsumeAnotherSlot() {
        assertFalse(HouseholdRules.shouldQueue(PersonStatus.Working, activeRuns = 2, maxActiveRuns = 2))
    }

    @Test
    fun diagnosticsRequireExplicitCapability() {
        assertFalse(HouseholdRules.canViewDiagnostics(setOf(HouseholdCapability.Chat)))
        assertTrue(
            HouseholdRules.canViewDiagnostics(
                setOf(HouseholdCapability.Chat, HouseholdCapability.ViewDiagnostics),
            ),
        )
    }
}
