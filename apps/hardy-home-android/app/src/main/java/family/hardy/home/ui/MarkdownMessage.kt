package family.hardy.home.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import family.hardy.home.model.*

@Composable
internal fun MarkdownMessage(text: String, color: Color, fontSize: TextUnit, lineHeight: TextUnit, modifier: Modifier = Modifier) {
    val blocks = remember(text) { parseMarkdown(text) }
    fun annotated(value: String) = buildAnnotatedString {
        markdownRuns(value).forEach { run ->
            when (run.kind) {
                "bold" -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(run.text) }
                "italic" -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(run.text) }
                "code" -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = color.copy(alpha = .09f))) { append(run.text) }
                "link" -> withLink(LinkAnnotation.Url(requireNotNull(run.url), TextLinkStyles(SpanStyle(color = color, textDecoration = TextDecoration.Underline)))) { append(run.text) }
                else -> append(run.text)
            }
        }
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Line -> {
                    val size = if (block.heading > 0) (28 - block.heading * 2).coerceAtLeast(18).sp else fontSize
                    Text(annotated(block.prefix + block.text), color = color, fontSize = size, lineHeight = if (block.heading > 0) (size.value + 6).sp else lineHeight,
                        fontWeight = if (block.heading > 0) FontWeight.Bold else FontWeight.Normal,
                        modifier = if (block.quote) Modifier.background(color.copy(alpha = .06f)).padding(start = 10.dp, top = 4.dp, bottom = 4.dp) else Modifier)
                }
                is MarkdownBlock.Code -> Text(block.text, color = color, fontSize = 14.sp, fontFamily = FontFamily.Monospace,
                    modifier = Modifier.fillMaxWidth().background(color.copy(alpha = .07f)).horizontalScroll(rememberScrollState()).padding(8.dp))
                is MarkdownBlock.Table -> Column(Modifier.horizontalScroll(rememberScrollState())) {
                    block.rows.forEachIndexed { index, row ->
                        Row { row.forEach { cell -> Text(annotated(cell), color = color, fontSize = 14.sp,
                            fontWeight = if (index == 0) FontWeight.Bold else FontWeight.Normal,
                            modifier = Modifier.width(160.dp).padding(6.dp)) } }
                        HorizontalDivider(color = color.copy(alpha = .2f))
                    }
                }
                MarkdownBlock.Rule -> HorizontalDivider(color = color.copy(alpha = .25f))
            }
        }
    }
}
