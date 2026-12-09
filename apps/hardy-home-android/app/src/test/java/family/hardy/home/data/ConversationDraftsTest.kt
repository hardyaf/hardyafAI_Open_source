package family.hardy.home.data

import org.junit.Assert.*
import org.junit.Test

class ConversationDraftsTest {
    @Test fun draftsSurviveRepositoryRecreationAndStayWithTheirDeviceAndConversation() {
        val saved = mutableMapOf<String, String>()
        fun store() = ConversationDrafts({ saved[it] }, { key, value -> if (value == null) saved.remove(key) else saved[key] = value })
        store().put("phone-one", "private-chat", "Personal draft")
        store().put("phone-one", "shared-chat", "Household draft")
        assertEquals("Personal draft", store().get("phone-one", "private-chat"))
        assertEquals("Household draft", store().get("phone-one", "shared-chat"))
        assertEquals("", store().get("phone-two", "private-chat"))
        store().consume("phone-one", "private-chat", "Personal draft")
        assertEquals("", store().get("phone-one", "private-chat"))
        assertEquals("Household draft", store().get("phone-one", "shared-chat"))
    }
    @Test fun aLateSendCannotEraseANewerDraftAndANewChatDraftIsAdoptedOnce() {
        val saved = mutableMapOf<String, String>(); val store = ConversationDrafts({ saved[it] }, { key, value -> if (value == null) saved.remove(key) else saved[key] = value })
        store.put("phone", "chat", "Newer unsent text")
        store.consume("phone", "chat", "Older submitted text")
        assertEquals("Newer unsent text", store.get("phone", "chat"))
        store.put("phone", "", "Draft before creating a conversation")
        store.adoptNew("phone", "first")
        store.adoptNew("phone", "second")
        assertEquals("Draft before creating a conversation", store.get("phone", "first"))
        assertEquals("", store.get("phone", "second"))
    }
}
