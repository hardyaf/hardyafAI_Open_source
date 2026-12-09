package family.hardy.home.data

import family.hardy.home.model.ChatMessage
import family.hardy.home.model.MessageRole
import org.junit.Assert.*
import org.junit.Test

class LocalChatProjectionTest {
    private fun user(id: String, text: String = "Hello") = ChatMessage(id, MessageRole.User, text, "Now")
    @Test fun retryingAnObservedMessageDoesNotResurrectItsEcho() {
        val p = LocalChatProjection()
        p.add("request", "chat", "Hello", "Now", emptyList())
        val history = listOf(user("canonical"))
        assertEquals(1, p.merge("chat", history).size)
        p.add("request", "chat", "Hello", "Now", history, emptySet())
        assertEquals(listOf("canonical"), p.merge("chat", history).map { it.id })
    }
    @Test fun sentAndQueuedPromptsAppearBeforeNativeHistory() {
        val p = LocalChatProjection(); p.add("request-a", "chat-a", "Hello", "Now", emptyList())
        p.status("request-a", "Queued")
        assertEquals("Queued", p.merge("chat-a", emptyList()).single().delivery)
        assertTrue(p.merge("chat-b", emptyList()).isEmpty())
    }
    @Test fun identicalPromptsRemainDistinctWhileHistoryCatchesUp() {
        val p = LocalChatProjection(); p.add("a", "chat", "Hello", "Now", emptyList()); p.add("b", "chat", "Hello", "Now", emptyList())
        assertEquals(2, p.merge("chat", listOf(user("native-a"))).size)
        assertEquals(2, p.merge("chat", listOf(user("native-a"))).size)
        assertEquals(listOf("native-a", "native-b"), p.merge("chat", listOf(user("native-a"), user("native-b"))).map { it.id })
    }
    @Test fun oldHistoryCannotConsumeANewRepeatedPrompt() {
        val p = LocalChatProjection(); val old = listOf(user("old")); p.add("new", "chat", "Hello", "Now", old)
        assertEquals(2, p.merge("chat", old).size)
        assertEquals(2, p.merge("chat", old + user("new-native")).size)
    }
    @Test fun restoredOutboxUsesAdmissionBaselineToFindAlreadyDeliveredMessage() {
        val p = LocalChatProjection()
        val history = listOf(user("old"), user("delivered"))
        p.add("restored", "chat", "Hello", "Now", history, setOf("old"))
        assertEquals(listOf("old", "delivered"), p.merge("chat", history).map { it.id })
    }
    @Test fun readTicketsAndSignOutFenceStaleResponses() {
        val p = LocalChatProjection(); val old = p.beginRead("chat"); val fresh = p.beginRead("chat")
        assertFalse(p.current("chat", old)); assertTrue(p.current("chat", fresh)); p.clear(); assertFalse(p.current("chat", fresh))
    }
}
