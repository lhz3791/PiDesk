package dev.pidesk.mobile.ui.devices

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp

sealed interface MdSpan {
    data class Text(val value: String) : MdSpan
    data class Bold(val children: List<MdSpan>) : MdSpan
    data class Italic(val children: List<MdSpan>) : MdSpan
    data class BoldItalic(val children: List<MdSpan>) : MdSpan
    data class Strike(val children: List<MdSpan>) : MdSpan
    data class Code(val value: String) : MdSpan
    data class Link(val label: List<MdSpan>, val url: String) : MdSpan
}

data class MdListItem(
    val marker: String,
    val indent: Int,
    val spans: List<MdSpan>,
)

sealed interface MdBlock {
    data class Heading(val level: Int, val spans: List<MdSpan>) : MdBlock
    data class Paragraph(val spans: List<MdSpan>) : MdBlock
    data class BulletList(val items: List<MdListItem>) : MdBlock
    data class OrderedList(val items: List<MdListItem>) : MdBlock
    data class Quote(val spans: List<MdSpan>) : MdBlock
    data class CodeBlock(val language: String?, val code: String) : MdBlock
    data object Rule : MdBlock
}

private val HEADING_REGEX = Regex("""^(#{1,6})\s+(.+?)\s*#*\s*$""")
private val RULE_REGEX = Regex("""^\s*(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$""")
private val FENCE_REGEX = Regex("""^(`{3,}|~{3,})\s*(\S*)?\s*$""")
private val BULLET_REGEX = Regex("""^(\s*)(?:[-*+•])\s+(.+)$""")
private val ORDERED_REGEX = Regex("""^(\s*)(\d+[.)])\s+(.+)$""")
private val QUOTE_REGEX = Regex("""^>\s?(.*)$""")

private fun indentLevel(leadingWhitespace: String): Int {
    val spaces = leadingWhitespace.fold(0) { acc, ch -> acc + if (ch == '\t') 2 else 1 }
    return (spaces / 2).coerceAtMost(4)
}

private fun isSafeHttpUrl(url: String): Boolean {
    val trimmed = url.trim()
    val lower = trimmed.lowercase()
    return (lower.startsWith("https://") || lower.startsWith("http://")) &&
        !trimmed.any { it.isWhitespace() }
}

/** Parses release notes written in lightweight Markdown into structured blocks. */
fun parseReleaseNotesMarkdown(raw: String): List<MdBlock> {
    val normalized = raw.replace("\r\n", "\n").replace("\r", "\n")
    if (normalized.isBlank()) return emptyList()

    val lines = normalized.split('\n')
    val blocks = mutableListOf<MdBlock>()
    val paragraphLines = mutableListOf<String>()
    val quoteLines = mutableListOf<String>()
    var listItems: MutableList<MdListItem>? = null
    var listOrdered = false

    fun flushParagraph() {
        if (paragraphLines.isNotEmpty()) {
            val joined = paragraphLines.joinToString(" ")
            blocks.add(MdBlock.Paragraph(parseInlineMarkdown(joined)))
            paragraphLines.clear()
        }
    }

    fun flushQuote() {
        if (quoteLines.isNotEmpty()) {
            val joined = quoteLines.joinToString("\n")
            blocks.add(MdBlock.Quote(parseInlineMarkdown(joined)))
            quoteLines.clear()
        }
    }

    fun flushList() {
        val current = listItems
        if (!current.isNullOrEmpty()) {
            blocks.add(if (listOrdered) MdBlock.OrderedList(current) else MdBlock.BulletList(current))
        }
        listItems = null
    }

    fun flushAll() {
        flushParagraph()
        flushQuote()
        flushList()
    }

    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()

        val fence = FENCE_REGEX.matchEntire(trimmed)
        if (fence != null) {
            flushAll()
            val marker = fence.groupValues[1]
            val markerChar = marker[0]
            val lang = fence.groupValues[2].takeIf { it.isNotEmpty() }
            val codeLines = mutableListOf<String>()
            i++
            while (i < lines.size) {
                val innerTrimmed = lines[i].trim()
                val closes = innerTrimmed.length >= marker.length &&
                    innerTrimmed.all { it == markerChar }
                if (closes) {
                    i++
                    break
                }
                codeLines.add(lines[i])
                i++
            }
            blocks.add(MdBlock.CodeBlock(lang, codeLines.joinToString("\n")))
            continue
        }

        if (trimmed.isEmpty()) {
            flushAll()
            i++
            continue
        }

        if (RULE_REGEX.matches(line)) {
            flushAll()
            blocks.add(MdBlock.Rule)
            i++
            continue
        }

        val heading = HEADING_REGEX.matchEntire(trimmed)
        if (heading != null) {
            flushAll()
            val level = heading.groupValues[1].length
            blocks.add(MdBlock.Heading(level, parseInlineMarkdown(heading.groupValues[2])))
            i++
            continue
        }

        val quote = QUOTE_REGEX.matchEntire(trimmed)
        if (quote != null) {
            flushParagraph()
            flushList()
            quoteLines.add(quote.groupValues[1])
            i++
            continue
        }

        val ordered = ORDERED_REGEX.matchEntire(line)
        if (ordered != null) {
            flushParagraph()
            flushQuote()
            if (listItems != null && !listOrdered) flushList()
            if (listItems == null) {
                listItems = mutableListOf()
                listOrdered = true
            }
            val indent = indentLevel(ordered.groupValues[1])
            listItems!!.add(MdListItem(ordered.groupValues[2], indent, parseInlineMarkdown(ordered.groupValues[3].trim())))
            i++
            continue
        }

        val bullet = BULLET_REGEX.matchEntire(line)
        if (bullet != null) {
            flushParagraph()
            flushQuote()
            if (listItems != null && listOrdered) flushList()
            if (listItems == null) {
                listItems = mutableListOf()
                listOrdered = false
            }
            val indent = indentLevel(bullet.groupValues[1])
            listItems!!.add(MdListItem("•", indent, parseInlineMarkdown(bullet.groupValues[2].trim())))
            i++
            continue
        }

        flushQuote()
        flushList()
        paragraphLines.add(trimmed)
        i++
    }

    flushAll()
    return blocks
}

private fun isWordChar(ch: Char?): Boolean = ch != null && (ch.isLetterOrDigit() || ch == '_')

private fun findClosing(text: String, delimiter: String, start: Int): Int {
    var i = start
    while (i <= text.length - delimiter.length) {
        if (text[i] == '\\' && i + 1 < text.length) {
            i += 2
            continue
        }
        if (text.startsWith(delimiter, i)) {
            return i
        }
        i++
    }
    return -1
}

private fun findClosingUnderscoreItalic(text: String, start: Int): Int {
    var i = start
    while (i < text.length) {
        if (text[i] == '\\' && i + 1 < text.length) {
            i += 2
            continue
        }
        if (text[i] == '_' && !text.startsWith("__", i)) {
            val prev = text.getOrNull(i - 1)
            val next = text.getOrNull(i + 1)
            if (prev != null && !prev.isWhitespace() && !isWordChar(next)) {
                return i
            }
        }
        i++
    }
    return -1
}

private fun parseLinkAt(text: String, start: Int): Pair<MdSpan, Int>? {
    var labelEnd = start + 1
    while (labelEnd < text.length) {
        if (text[labelEnd] == '\\' && labelEnd + 1 < text.length) {
            labelEnd += 2
            continue
        }
        if (text[labelEnd] == ']') break
        if (text[labelEnd] == '\n') return null
        labelEnd++
    }
    if (labelEnd >= text.length || labelEnd == start + 1) return null
    if (text.getOrNull(labelEnd + 1) != '(') return null

    var urlEnd = labelEnd + 2
    var parenDepth = 0
    while (urlEnd < text.length) {
        when (text[urlEnd]) {
            '(' -> parenDepth++
            ')' -> {
                if (parenDepth == 0) break
                parenDepth--
            }
            '\n' -> return null
        }
        urlEnd++
    }
    if (urlEnd >= text.length) return null

    val labelText = text.substring(start + 1, labelEnd)
    val urlText = text.substring(labelEnd + 2, urlEnd).trim()
    val labelSpans = parseInlineMarkdown(labelText)
    val span = if (isSafeHttpUrl(urlText)) {
        MdSpan.Link(labelSpans, urlText)
    } else {
        MdSpan.Text(labelText)
    }
    return span to (urlEnd + 1)
}

/** Parses inline Markdown formatting while preserving plain text for unsafe URLs and snake_case. */
fun parseInlineMarkdown(text: String): List<MdSpan> {
    if (text.isEmpty()) return emptyList()
    val spans = mutableListOf<MdSpan>()
    val buffer = StringBuilder()

    fun flushBuffer() {
        if (buffer.isNotEmpty()) {
            spans.add(MdSpan.Text(buffer.toString()))
            buffer.clear()
        }
    }

    var i = 0
    while (i < text.length) {
        val ch = text[i]

        if (ch == '\\' && i + 1 < text.length) {
            val next = text[i + 1]
            if (next in "\\`*_{}[]()#+-.!~>") {
                buffer.append(next)
                i += 2
                continue
            }
        }

        if (ch == '`') {
            var tickCount = 0
            while (i + tickCount < text.length && text[i + tickCount] == '`') tickCount++
            val fence = "`".repeat(tickCount)
            val close = text.indexOf(fence, i + tickCount)
            if (close > i + tickCount) {
                flushBuffer()
                spans.add(MdSpan.Code(text.substring(i + tickCount, close)))
                i = close + tickCount
                continue
            }
        }

        if (ch == '[') {
            val parsed = parseLinkAt(text, i)
            if (parsed != null) {
                flushBuffer()
                spans.add(parsed.first)
                i = parsed.second
                continue
            }
        }

        if (text.startsWith("***", i)) {
            val close = findClosing(text, "***", i + 3)
            if (close > i + 3) {
                flushBuffer()
                spans.add(MdSpan.BoldItalic(parseInlineMarkdown(text.substring(i + 3, close))))
                i = close + 3
                continue
            }
        }

        if (text.startsWith("**", i)) {
            val close = findClosing(text, "**", i + 2)
            if (close > i + 2) {
                flushBuffer()
                spans.add(MdSpan.Bold(parseInlineMarkdown(text.substring(i + 2, close))))
                i = close + 2
                continue
            }
        }

        if (text.startsWith("__", i)) {
            val prev = text.getOrNull(i - 1)
            val close = if (!isWordChar(prev)) findClosing(text, "__", i + 2) else -1
            if (close > i + 2 && !isWordChar(text.getOrNull(close + 2))) {
                flushBuffer()
                spans.add(MdSpan.Bold(parseInlineMarkdown(text.substring(i + 2, close))))
                i = close + 2
                continue
            }
        }

        if (text.startsWith("~~", i)) {
            val close = findClosing(text, "~~", i + 2)
            if (close > i + 2) {
                flushBuffer()
                spans.add(MdSpan.Strike(parseInlineMarkdown(text.substring(i + 2, close))))
                i = close + 2
                continue
            }
        }

        if (ch == '*' && !text.startsWith("**", i)) {
            val next = text.getOrNull(i + 1)
            val close = if (next != null && !next.isWhitespace()) findClosing(text, "*", i + 1) else -1
            if (close > i + 1 && !text[close - 1].isWhitespace()) {
                flushBuffer()
                spans.add(MdSpan.Italic(parseInlineMarkdown(text.substring(i + 1, close))))
                i = close + 1
                continue
            }
        }

        if (ch == '_' && !text.startsWith("__", i)) {
            val prev = text.getOrNull(i - 1)
            val next = text.getOrNull(i + 1)
            val close = if (!isWordChar(prev) && next != null && !next.isWhitespace()) {
                findClosingUnderscoreItalic(text, i + 1)
            } else {
                -1
            }
            if (close > i + 1) {
                flushBuffer()
                spans.add(MdSpan.Italic(parseInlineMarkdown(text.substring(i + 1, close))))
                i = close + 1
                continue
            }
        }

        buffer.append(ch)
        i++
    }

    flushBuffer()
    return spans
}

@Composable
fun ReleaseNotesMarkdown(
    markdown: String,
    modifier: Modifier = Modifier,
) {
    val blocks = remember(markdown) { parseReleaseNotesMarkdown(markdown) }
    val colors = MaterialTheme.colorScheme
    val typography = MaterialTheme.typography
    val codeBackground = colors.surfaceVariant.copy(alpha = 0.85f)
    val linkColor = colors.primary

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        blocks.forEachIndexed { index, block ->
            when (block) {
                is MdBlock.Heading -> {
                    val style = when (block.level) {
                        1, 2 -> typography.titleSmall.copy(fontWeight = FontWeight.SemiBold)
                        3 -> typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold)
                        else -> typography.bodySmall.copy(fontWeight = FontWeight.SemiBold)
                    }
                    if (index > 0) Spacer(Modifier.height(4.dp))
                    Text(
                        text = buildAnnotatedSpans(block.spans, codeBackground, linkColor),
                        style = style,
                        color = colors.onSurface,
                    )
                }

                is MdBlock.Paragraph -> {
                    Text(
                        text = buildAnnotatedSpans(block.spans, codeBackground, linkColor),
                        style = typography.bodySmall,
                        color = colors.onSurface,
                    )
                }

                is MdBlock.BulletList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (item in block.items) {
                            val bullet = if (item.indent > 0) "◦" else "•"
                            MarkdownListRow(
                                marker = bullet,
                                indent = item.indent,
                                spans = item.spans,
                                style = typography.bodySmall,
                                textColor = colors.onSurface,
                                markerColor = colors.onSurfaceVariant,
                                codeBackground = codeBackground,
                                linkColor = linkColor,
                            )
                        }
                    }
                }

                is MdBlock.OrderedList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (item in block.items) {
                            MarkdownListRow(
                                marker = item.marker,
                                indent = item.indent,
                                spans = item.spans,
                                style = typography.bodySmall,
                                textColor = colors.onSurface,
                                markerColor = colors.onSurfaceVariant,
                                codeBackground = codeBackground,
                                linkColor = linkColor,
                            )
                        }
                    }
                }

                is MdBlock.Quote -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(IntrinsicSize.Min),
                    ) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .clip(RoundedCornerShape(2.dp))
                                .background(colors.primary.copy(alpha = 0.55f)),
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = buildAnnotatedSpans(block.spans, codeBackground, linkColor),
                            style = typography.bodySmall,
                            color = colors.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                is MdBlock.CodeBlock -> {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = codeBackground,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = block.code,
                            style = typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = colors.onSurface,
                            modifier = Modifier
                                .horizontalScroll(rememberScrollState())
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                        )
                    }
                }

                MdBlock.Rule -> {
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 2.dp),
                        color = colors.outline,
                    )
                }
            }
        }
    }
}

@Composable
private fun MarkdownListRow(
    marker: String,
    indent: Int,
    spans: List<MdSpan>,
    style: TextStyle,
    textColor: androidx.compose.ui.graphics.Color,
    markerColor: androidx.compose.ui.graphics.Color,
    codeBackground: androidx.compose.ui.graphics.Color,
    linkColor: androidx.compose.ui.graphics.Color,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = (indent * 14).dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = marker,
            style = style,
            color = markerColor,
        )
        Text(
            text = buildAnnotatedSpans(spans, codeBackground, linkColor),
            style = style,
            color = textColor,
            modifier = Modifier.weight(1f),
        )
    }
}

private fun buildAnnotatedSpans(
    spans: List<MdSpan>,
    codeBackground: androidx.compose.ui.graphics.Color,
    linkColor: androidx.compose.ui.graphics.Color,
): AnnotatedString = buildAnnotatedString {
    fun appendSpans(items: List<MdSpan>, activeStyle: SpanStyle) {
        for (span in items) {
            when (span) {
                is MdSpan.Text -> {
                    pushStyle(activeStyle)
                    append(span.value)
                    pop()
                }
                is MdSpan.Bold -> appendSpans(span.children, activeStyle.copy(fontWeight = FontWeight.SemiBold))
                is MdSpan.Italic -> appendSpans(span.children, activeStyle.copy(fontStyle = FontStyle.Italic))
                is MdSpan.BoldItalic -> appendSpans(
                    span.children,
                    activeStyle.copy(fontWeight = FontWeight.SemiBold, fontStyle = FontStyle.Italic),
                )
                is MdSpan.Strike -> appendSpans(
                    span.children,
                    activeStyle.copy(textDecoration = TextDecoration.LineThrough),
                )
                is MdSpan.Code -> {
                    pushStyle(activeStyle.copy(fontFamily = FontFamily.Monospace, background = codeBackground))
                    append(span.value)
                    pop()
                }
                is MdSpan.Link -> {
                    val link = LinkAnnotation.Url(
                        url = span.url,
                        styles = TextLinkStyles(
                            style = SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline),
                        ),
                    )
                    withLink(link) {
                        appendSpans(span.label, activeStyle)
                    }
                }
            }
        }
    }
    appendSpans(spans, SpanStyle())
}
