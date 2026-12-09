package family.hardy.home.data

import family.hardy.home.model.ChatMessage
import family.hardy.home.model.MessageRole

/** Ephemeral display of the existing outbox. Server/native history remains authoritative. */
internal class LocalChatProjection {
    private data class Echo(val conversation: String, val message: ChatMessage, val previous: Set<String>)
    private val echoes = linkedMapOf<String, Echo>()
    private val matched = mutableMapOf<String, MutableSet<String>>()
    private val resolved = mutableSetOf<String>()
    private val reads = mutableMapOf<String, Long>()
    private var generation = 0L

    @Synchronized fun add(id: String, conversation: String, text: String, time: String, history: List<ChatMessage>, baseline: Set<String>? = null) {
        if (id in resolved) return
        echoes.putIfAbsent(id, Echo(conversation, ChatMessage("pending:$id", MessageRole.User, text, time, "Sending"), baseline ?: history.filterNot { it.id.startsWith("pending:") }.map { it.id }.toSet()))
    }
    @Synchronized fun status(id: String, status: String) {
        echoes[id]?.let { echoes[id] = it.copy(message = it.message.copy(delivery = status)) }
    }
    @Synchronized fun dismiss(id: String) { echoes.remove(id); resolved.add(id) }
    @Synchronized fun beginRead(conversation: String): Long = (++generation).also { reads[conversation] = it }
    @Synchronized fun current(conversation: String, ticket: Long) = reads[conversation] == ticket
    @Synchronized fun merge(conversation: String, history: List<ChatMessage>): List<ChatMessage> {
        val canonical = history.filterNot { it.id.startsWith("pending:") }
        val used = matched.getOrPut(conversation) { mutableSetOf() }
        for ((id, echo) in echoes.toMap()) {
            if (echo.conversation != conversation) continue
            val message = canonical.firstOrNull { it.role == MessageRole.User && it.text == echo.message.text && it.id !in echo.previous && it.id !in used }
            if (message != null) { used.add(message.id); resolved.add(id); echoes.remove(id) }
        }
        return canonical + echoes.values.filter { it.conversation == conversation }.map { it.message }
    }
    @Synchronized fun clear() { echoes.clear(); matched.clear(); resolved.clear(); reads.clear(); generation++ }
}
