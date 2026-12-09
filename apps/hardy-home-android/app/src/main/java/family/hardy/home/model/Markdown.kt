package family.hardy.home.model

import java.net.URI

internal sealed interface MarkdownBlock {
    data class Line(val text: String, val heading: Int = 0, val prefix: String = "", val quote: Boolean = false) : MarkdownBlock
    data class Code(val text: String) : MarkdownBlock
    data class Table(val rows: List<List<String>>) : MarkdownBlock
    data object Rule : MarkdownBlock
}
internal data class MarkdownRun(val text: String, val kind: String = "text", val url: String? = null)
private val inlinePattern = Regex("`[^`\\n]+`|\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__|\\*[^*\\n]+\\*|_[^_\\n]+_|\\[[^\\]\\n]+\\]\\([^\\s)]+\\)|https?://[^\\s<>]+")
internal fun markdownLink(value: String): String? = runCatching {
    val uri = URI(value)
    if (uri.scheme?.lowercase() in setOf("http", "https", "mailto") && (uri.scheme == "mailto" || !uri.host.isNullOrEmpty())) value else null
}.getOrNull()
internal fun markdownRuns(text: String): List<MarkdownRun> {
    val runs = mutableListOf<MarkdownRun>(); var end = 0
    inlinePattern.findAll(text).forEach { match ->
        if (match.range.first > end) runs += MarkdownRun(text.substring(end, match.range.first))
        val token = match.value
        runs += when {
            token.startsWith('`') -> MarkdownRun(token.substring(1, token.length - 1), "code")
            token.startsWith("**") || token.startsWith("__") -> MarkdownRun(token.substring(2, token.length - 2), "bold")
            token.startsWith('*') || token.startsWith('_') -> MarkdownRun(token.substring(1, token.length - 1), "italic")
            else -> {
                val explicit = Regex("\\[([^\\]]+)\\]\\(([^)]+)\\)").matchEntire(token)
                val url = markdownLink(explicit?.groupValues?.get(2) ?: token.trimEnd('.', ',', ';', '!', '?'))
                MarkdownRun(explicit?.groupValues?.get(1) ?: token, if (url == null) "text" else "link", url)
            }
        }
        end = match.range.last + 1
    }
    if (end < text.length) runs += MarkdownRun(text.substring(end))
    return runs
}
internal fun parseMarkdown(text: String): List<MarkdownBlock> {
    val lines = text.replace("\r\n", "\n").split('\n'); val result = mutableListOf<MarkdownBlock>(); var i = 0
    val tableRule = Regex("\\s*\\|?\\s*:?-{3,}:?\\s*(?:\\|\\s*:?-{3,}:?\\s*)+\\|?\\s*")
    fun cells(line: String) = line.trim().removePrefix("|").removeSuffix("|").split('|').map(String::trim)
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) { i++; continue }
        val fence = Regex("\\s*(```+|~~~+)(.*)").matchEntire(line)
        if (fence != null) {
            val content = mutableListOf<String>(); val marker = fence.groupValues[1]; i++
            while (i < lines.size && !lines[i].trim().startsWith(marker)) content += lines[i++]
            if (i < lines.size) i++
            result += MarkdownBlock.Code(content.joinToString("\n")); continue
        }
        if (i + 1 < lines.size && line.contains('|') && tableRule.matches(lines[i + 1])) {
            val rows = mutableListOf(cells(line)); i += 2
            while (i < lines.size && lines[i].contains('|') && lines[i].isNotBlank()) rows += cells(lines[i++])
            result += MarkdownBlock.Table(rows); continue
        }
        val heading = Regex("\\s{0,3}(#{1,6})\\s+(.*)").matchEntire(line)
        val list = Regex("\\s*(?:([-+*])|(\\d+)[.)])\\s+(.*)").matchEntire(line)
        val quote = Regex("\\s*>\\s?(.*)").matchEntire(line)
        result += when {
            heading != null -> MarkdownBlock.Line(heading.groupValues[2].replace(Regex("\\s+#+$"), ""), heading.groupValues[1].length)
            Regex("\\s*(?:-{3,}|\\*{3,}|_{3,})\\s*").matches(line) -> MarkdownBlock.Rule
            list != null -> MarkdownBlock.Line(list.groupValues[3].replace(Regex("^\\[([ xX])\\]\\s*")) { if (it.groupValues[1].isBlank()) "☐ " else "☑ " }, prefix = if (list.groupValues[2].isEmpty()) "• " else list.groupValues[2] + ". ")
            quote != null -> MarkdownBlock.Line(quote.groupValues[1], quote = true)
            else -> MarkdownBlock.Line(line)
        }
        i++
    }
    return result
}
