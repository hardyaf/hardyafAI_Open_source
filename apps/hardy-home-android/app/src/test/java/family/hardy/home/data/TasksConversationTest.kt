package family.hardy.home.data

import family.hardy.home.model.ConversationSummary
import family.hardy.home.model.TASKS_SETUP_TITLE
import family.hardy.home.model.TASKS_TAG
import family.hardy.home.model.findTasksConversation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TasksConversationTest {
    private fun chat(id: String, title: String, tags: List<String> = emptyList()) =
        ConversationSummary(id, title, "", false, tags = tags)

    @Test fun ordinaryTasksTitleAndPrivateChatsWithoutAuthorityAreNotSelected() {
        val ordinary = chat("ordinary", "Tasks")
        val shared = chat("shared", "Tasks", listOf(TASKS_TAG)).copy(isShared = true, canWrite = false)
        val readOnly = chat("read-only", TASKS_SETUP_TITLE).copy(canWrite = false)
        assertNull(listOf(ordinary, shared, readOnly).findTasksConversation())
    }

    @Test fun existingPrivateTasksAreRetainedAndWritableHouseholdTasksCanBeFound() {
        val household = chat("a-shared", "Tasks", listOf(TASKS_TAG)).copy(isShared = true)
        val private = chat("z-private", "My older tasks", listOf(TASKS_TAG))
        assertEquals(household, listOf(household).findTasksConversation())
        assertEquals(private, listOf(household, private).findTasksConversation())
        assertEquals(private, listOf(private, household).findTasksConversation())
    }

    @Test fun markedConversationWinsRegardlessOfOrderOrName() {
        val setup = chat("setup", TASKS_SETUP_TITLE)
        val marked = chat("a-marked", "My renamed tasks", listOf(TASKS_TAG))
        val other = chat("z-marked", "Tasks", listOf(TASKS_TAG))
        assertEquals(marked, listOf(setup, marked, other).findTasksConversation())
        assertEquals(marked, listOf(other, marked, setup).findTasksConversation())
    }

    @Test fun anUnfinishedSetupCanBeResumedWithoutAdoptingAFiledConversation() {
        val setup = chat("setup", TASKS_SETUP_TITLE)
        val filed = chat("a-filed", TASKS_SETUP_TITLE).copy(folderId = "my-folder")
        val taggedOrdinary = chat("a-ordinary", TASKS_SETUP_TITLE, listOf("personal"))
        assertEquals(setup, listOf(filed, taggedOrdinary, setup).findTasksConversation())
    }
}
