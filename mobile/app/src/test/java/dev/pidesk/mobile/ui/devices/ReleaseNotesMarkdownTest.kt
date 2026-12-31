package dev.pidesk.mobile.ui.devices

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReleaseNotesMarkdownTest {
    @Test
    fun returnsEmptyForBlankInput() {
        assertTrue(parseReleaseNotesMarkdown("").isEmpty())
        assertTrue(parseReleaseNotesMarkdown("   \r\n\t  ").isEmpty())
    }

    @Test
    fun parsesHeadingsListsQuotesCodeBlocksRulesAndParagraphs() {
        val raw = listOf(
            "## Highlights",
            "First line",
            "second line",
            "",
            "- Item one",
            "  - Nested item",
            "* Star item",
            "",
            "1. Step one",
            "2) Step two",
            "",
            "> Quoted line 1",
            "> Quoted line 2",
            "",
            "---",
            "",
            "```bash",
            "grok update --check",
            "```",
        ).joinToString("\r\n")

        val blocks = parseReleaseNotesMarkdown(raw)
        assertEquals(7, blocks.size)
        assertEquals(MdBlock.Heading(2, listOf(MdSpan.Text("Highlights"))), blocks[0])
        assertEquals(MdBlock.Paragraph(listOf(MdSpan.Text("First line second line"))), blocks[1])
        assertEquals(
            MdBlock.BulletList(
                listOf(
                    MdListItem("•", 0, listOf(MdSpan.Text("Item one"))),
                    MdListItem("•", 1, listOf(MdSpan.Text("Nested item"))),
                    MdListItem("•", 0, listOf(MdSpan.Text("Star item"))),
                ),
            ),
            blocks[2],
        )
        assertEquals(
            MdBlock.OrderedList(
                listOf(
                    MdListItem("1.", 0, listOf(MdSpan.Text("Step one"))),
                    MdListItem("2)", 0, listOf(MdSpan.Text("Step two"))),
                ),
            ),
            blocks[3],
        )
        assertEquals(MdBlock.Quote(listOf(MdSpan.Text("Quoted line 1\nQuoted line 2"))), blocks[4])
        assertEquals(MdBlock.Rule, blocks[5])
        assertEquals(MdBlock.CodeBlock("bash", "grok update --check"), blocks[6])
    }

    @Test
    fun handlesUnclosedCodeFenceGracefully() {
        val blocks = parseReleaseNotesMarkdown("~~~\nline1\nline2")
        assertEquals(listOf(MdBlock.CodeBlock(null, "line1\nline2")), blocks)
    }

    @Test
    fun parsesInlineFormattingEscapesAndPreservesSnakeCase() {
        val spans = parseInlineMarkdown(
            """Use `foo_bar` with snake_case_id, **bold**, *italic*, _under_, ***both***, ~~old~~ and \*lit\*.""",
        )
        assertEquals(
            listOf(
                MdSpan.Text("Use "),
                MdSpan.Code("foo_bar"),
                MdSpan.Text(" with snake_case_id, "),
                MdSpan.Bold(listOf(MdSpan.Text("bold"))),
                MdSpan.Text(", "),
                MdSpan.Italic(listOf(MdSpan.Text("italic"))),
                MdSpan.Text(", "),
                MdSpan.Italic(listOf(MdSpan.Text("under"))),
                MdSpan.Text(", "),
                MdSpan.BoldItalic(listOf(MdSpan.Text("both"))),
                MdSpan.Text(", "),
                MdSpan.Strike(listOf(MdSpan.Text("old"))),
                MdSpan.Text(" and *lit*."),
            ),
            spans,
        )
    }

    @Test
    fun allowsOnlyHttpAndHttpsLinks() {
        val spans = parseInlineMarkdown(
            "See [docs](https://example.com/a), [local](http://localhost:8080), [bad](javascript:alert(1)) and [file](file:///etc/passwd).",
        )
        assertEquals(
            listOf(
                MdSpan.Text("See "),
                MdSpan.Link(listOf(MdSpan.Text("docs")), "https://example.com/a"),
                MdSpan.Text(", "),
                MdSpan.Link(listOf(MdSpan.Text("local")), "http://localhost:8080"),
                MdSpan.Text(", "),
                MdSpan.Text("bad"),
                MdSpan.Text(" and "),
                MdSpan.Text("file"),
                MdSpan.Text("."),
            ),
            spans,
        )
    }

    @Test
    fun parsesRealPiDeskReleaseNotes() {
        val v058 = """
            ## 新增与优化
            - 新增 Grok Build CLI（ACP）内核支持，涵盖模型与会话管理
            - OpenCode 后台任务支持跟踪由后台命令或子代理触发的异步轮次

            ## 修复
            - 修复权限确认弹窗在长选项文案、宽字形或窄屏下的错位与换行异常
        """.trimIndent()

        val blocks = parseReleaseNotesMarkdown(v058)
        assertEquals(4, blocks.size)
        assertTrue(blocks[0] is MdBlock.Heading && (blocks[0] as MdBlock.Heading).level == 2)
        assertTrue(blocks[1] is MdBlock.BulletList && (blocks[1] as MdBlock.BulletList).items.size == 2)
        assertTrue(blocks[2] is MdBlock.Heading && (blocks[2] as MdBlock.Heading).level == 2)
        assertTrue(blocks[3] is MdBlock.BulletList && (blocks[3] as MdBlock.BulletList).items.size == 1)
    }
}
