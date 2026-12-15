package com.okhayp.mivra.ui.markdown

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class MarkdownParserTest {

    @Test
    fun parsesHeadingsParagraphsListsQuotesAndCodeBlocks() {
        val md = """
            # Calculus

            Here is **bold**, *italic*, ~~old~~, and `val x = 1`.

            > Quoted note

            - First item
            - Second item

            1. Step one
            2. Step two

            ```kotlin
            fun add(a: Int, b: Int) = a + b
            ```
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        assertEquals(6, blocks.size)

        val heading = assertIs<MarkdownBlock.Heading>(blocks[0])
        assertEquals(1, heading.level)

        val para = assertIs<MarkdownBlock.Paragraph>(blocks[1])
        assertEquals(
            listOf(
                MarkdownInline.Text("Here is "),
                MarkdownInline.Strong(listOf(MarkdownInline.Text("bold"))),
                MarkdownInline.Text(", "),
                MarkdownInline.Emphasis(listOf(MarkdownInline.Text("italic"))),
                MarkdownInline.Text(", "),
                MarkdownInline.Strikethrough(listOf(MarkdownInline.Text("old"))),
                MarkdownInline.Text(", and "),
                MarkdownInline.CodeSpan("val x = 1"),
                MarkdownInline.Text("."),
            ),
            para.inlines,
        )

        val quote = assertIs<MarkdownBlock.BlockQuote>(blocks[2])
        assertEquals(1, quote.blocks.size)

        val bullets = assertIs<MarkdownBlock.BulletList>(blocks[3])
        assertEquals(2, bullets.items.size)

        val ordered = assertIs<MarkdownBlock.OrderedList>(blocks[4])
        assertEquals(1, ordered.start)
        assertEquals(2, ordered.items.size)

        val code = assertIs<MarkdownBlock.CodeBlock>(blocks[5])
        assertEquals("kotlin", code.language)
        assertEquals("fun add(a: Int, b: Int) = a + b", code.code)
    }

    @Test
    fun enforcesPandocDollarRulesForInlineMathAndCurrency() {
        // Currency should stay plain text
        val currency = MarkdownParser.parseInlines("It costs $5 and $10 today.")
        assertEquals(listOf(MarkdownInline.Text("It costs $5 and $10 today.")), currency)

        // Spaces inside single dollars are not math
        val spaced = MarkdownParser.parseInlines("Not math: $ x + 1 $ here.")
        assertEquals(listOf(MarkdownInline.Text("Not math: $ x + 1 $ here.")), spaced)

        // Valid inline math
        val valid = MarkdownParser.parseInlines("Compute \$x^2 + y^2 = r^2\$ cleanly.")
        assertEquals(
            listOf(
                MarkdownInline.Text("Compute "),
                MarkdownInline.InlineMath("x^2 + y^2 = r^2"),
                MarkdownInline.Text(" cleanly."),
            ),
            valid,
        )

        // Escaped dollar stays literal
        val escaped = MarkdownParser.parseInlines("Price is \\$20.")
        assertEquals(listOf(MarkdownInline.Text("Price is $20.")), escaped)

        // Math inside inline code span is NOT parsed as math
        val inCode = MarkdownParser.parseInlines("Use `\$x^2\$` literally.")
        assertEquals(
            listOf(
                MarkdownInline.Text("Use "),
                MarkdownInline.CodeSpan("\$x^2\$"),
                MarkdownInline.Text(" literally."),
            ),
            inCode,
        )

        // snake_case identifiers do not trigger italics
        val snake = MarkdownParser.parseInlines("Call foo_bar_baz now.")
        assertEquals(listOf(MarkdownInline.Text("Call foo_bar_baz now.")), snake)
    }

    @Test
    fun parsesSingleLineMultiLineAndFencedDisplayMath() {
        val md = """
            $$
            \int_0^1 x^2 \, dx = \frac{1}{3}
            $$

            ${'$'}${'$'}E = mc^2${'$'}${'$'}

            ```math
            \sum_{i=1}^{n} i = \frac{n(n+1)}{2}
            ```
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        assertEquals(3, blocks.size)
        assertEquals(
            MarkdownBlock.DisplayMath("\\int_0^1 x^2 \\, dx = \\frac{1}{3}"),
            blocks[0],
        )
        assertEquals(MarkdownBlock.DisplayMath("E = mc^2"), blocks[1])
        assertEquals(
            MarkdownBlock.DisplayMath("\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}"),
            blocks[2],
        )
    }

    @Test
    fun allowsOnlySafeLinkSchemes() {
        val safe = MarkdownParser.parseInlines("Visit [Mivra](https://example.com) now.")
        assertEquals(
            listOf(
                MarkdownInline.Text("Visit "),
                MarkdownInline.Link(
                    label = listOf(MarkdownInline.Text("Mivra")),
                    url = "https://example.com",
                ),
                MarkdownInline.Text(" now."),
            ),
            safe,
        )

        val unsafe = MarkdownParser.parseInlines("Bad [click](javascript:alert(1)).")
        assertEquals(listOf(MarkdownInline.Text("Bad [click](javascript:alert(1)).")), unsafe)
    }

    @Test
    fun parsesMarkdownTableAndUnclosedStreamingCodeFence() {
        val md = """
            | Concept | Complexity |
            | --- | --- |
            | Binary search | ${'$'}O(\log n)${'$'} |

            ```python
            def partial():
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        assertEquals(2, blocks.size)
        val table = assertIs<MarkdownBlock.Table>(blocks[0])
        assertEquals(2, table.headers.size)
        assertEquals(1, table.rows.size)
        assertEquals(listOf(MarkdownInline.InlineMath("O(\\log n)")), table.rows[0][1])

        val code = assertIs<MarkdownBlock.CodeBlock>(blocks[1])
        assertEquals("python", code.language)
        assertEquals("def partial():", code.code)
    }

    @Test
    fun hostileRepeatedDelimitersCompleteInLinearTime() {
        val startNs = System.nanoTime()
        val unmatchedBrackets = "[".repeat(20_000)
        val bracketsWithTail = "[".repeat(20_000) + "](https://example.com)"
        val unmatchedStars = "*".repeat(20_000)

        assertEquals(1, MarkdownParser.parse(unmatchedBrackets).size)
        assertEquals(1, MarkdownParser.parse(bracketsWithTail).size)
        assertEquals(1, MarkdownParser.parse(unmatchedStars).size)

        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000L
        assert(elapsedMs < 1500L) { "Hostile markdown parsing took ${elapsedMs}ms" }
    }
}
