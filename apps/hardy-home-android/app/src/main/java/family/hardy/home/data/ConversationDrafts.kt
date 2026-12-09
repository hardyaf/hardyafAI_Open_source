package family.hardy.home.data

/** Device/conversation-local drafts only; accepted messages remain owned by the submission ledger. */
internal class ConversationDrafts(
    private val read: (String) -> String?,
    private val write: (String, String?) -> Unit,
) {
    private fun key(device: String, conversation: String) = "draft:$device:$conversation"
    fun get(device: String, conversation: String): String = read(key(device, conversation)).orEmpty()
    fun put(device: String, conversation: String, text: String) = write(key(device, conversation), text.takeIf { it.isNotEmpty() })
    fun consume(device: String, conversation: String, submitted: String) {
        if (get(device, conversation).trim() == submitted.trim()) write(key(device, conversation), null)
    }
    fun adoptNew(device: String, conversation: String) {
        val text = get(device, "")
        if (text.isNotEmpty()) put(device, conversation, text)
        write(key(device, ""), null)
    }
}
