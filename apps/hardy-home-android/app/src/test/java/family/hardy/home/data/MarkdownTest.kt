package family.hardy.home.data

import family.hardy.home.model.*
import org.junit.Assert.*
import org.junit.Test

class MarkdownTest {
    @Test fun aFormattedReplyKeepsHeadingsLinksTablesAndLiteralCode() {
        val blocks = parseMarkdown("# Result\n**Ready** [Calendar](https://calendar.google.com)\n\n| Name | Time |\n| --- | --- |\n| Practice | 9:00 |\n\n```python\nprint('<script>')\n```")
        assertEquals(1, (blocks.first() as MarkdownBlock.Line).heading)
        assertEquals(listOf("Practice", "9:00"), (blocks.filterIsInstance<MarkdownBlock.Table>().single()).rows[1])
        assertEquals("print('<script>')", blocks.filterIsInstance<MarkdownBlock.Code>().single().text)
        assertEquals("https://calendar.google.com", markdownRuns("[Calendar](https://calendar.google.com)").single().url)
    }
    @Test fun rawHtmlAndUnsupportedLinkSchemesAreNotExecutable() {
        assertEquals("<script>alert(1)</script>", (parseMarkdown("<script>alert(1)</script>").single() as MarkdownBlock.Line).text)
        assertNull(markdownLink("javascript:alert(1)"))
        assertNull(markdownLink("file:///private"))
        assertEquals("mailto:person@example.com", markdownLink("mailto:person@example.com"))
    }
}
