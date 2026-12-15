package com.okhayp.mivra.ui.markdown

import java.net.URI

/**
 * Pure-Kotlin Markdown + LaTeX math parser matching Mivra's Pandoc dollar rules
 * (`packages/protocol/src/math-text.ts` and `packages/web/src/math-syntax.ts`).
 */
object MarkdownParser {
    private const val MAX_NESTING_DEPTH = 8
    const val MAX_MARKDOWN_CHARS = 100_000
    private const val MAX_LINK_LABEL_CHARS = 1000
    private const val MAX_LINK_URL_CHARS = 2048

    private val HEADING_REGEX = Regex("^ {0,3}(#{1,6})(?:[ \\t]+(.*))?$")
    private val BULLET_ITEM_REGEX = Regex("^ {0,3}[-*+]\\s+(.*)$")
    private val ORDERED_ITEM_REGEX = Regex("^ {0,3}(\\d{1,9})[.)]\\s+(.*)$")
    private val CODE_FENCE_OPEN_REGEX = Regex("^ {0,3}(`{3,}|~{3,})\\s*([^`\\s]*).*$")

    fun parse(markdown: String): List<MarkdownBlock> {
        if (markdown.isBlank()) return emptyList()
        if (markdown.length > MAX_MARKDOWN_CHARS) {
            return listOf(MarkdownBlock.Paragraph(listOf(MarkdownInline.Text(markdown))))
        }
        val normalized = markdown.replace("\r\n", "\n").replace('\r', '\n')
        return parseBlocks(normalized.split('\n'), depth = 0)
    }

    private fun parseBlocks(lines: List<String>, depth: Int): List<MarkdownBlock> {
        val blocks = mutableListOf<MarkdownBlock>()
        var i = 0

        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) {
                i++
                continue
            }

            // 1. Fenced code block (``` or ~~~); ```math / ```latex become DisplayMath.
            val fenceMatch = CODE_FENCE_OPEN_REGEX.matchEntire(line)
            if (fenceMatch != null) {
                val fence = fenceMatch.groupValues[1]
                val fenceChar = fence[0]
                val fenceLen = fence.length
                val info = fenceMatch.groupValues[2].trim().ifEmpty { null }
                val contentLines = mutableListOf<String>()
                i++
                while (i < lines.size) {
                    val candidate = lines[i]
                    if (isClosingFence(candidate, fenceChar, fenceLen)) {
                        i++
                        break
                    }
                    contentLines.add(candidate)
                    i++
                }
                val body = contentLines.joinToString("\n")
                if (info.equals("math", ignoreCase = true) || info.equals("latex", ignoreCase = true)) {
                    blocks.add(MarkdownBlock.DisplayMath(body.trim()))
                } else {
                    blocks.add(MarkdownBlock.CodeBlock(code = body, language = info))
                }
                continue
            }

            // 2. Display math block ($$ ... $$)
            val trimmed = line.trim()
            if (trimmed.startsWith("$$")) {
                val singleLineEnd = findClosingDoubleDollar(trimmed, startIndex = 2)
                if (singleLineEnd != null && singleLineEnd + 2 == trimmed.length) {
                    val tex = trimmed.substring(2, singleLineEnd).trim()
                    if (tex.isNotEmpty()) {
                        blocks.add(MarkdownBlock.DisplayMath(tex))
                    }
                    i++
                    continue
                }
                if (trimmed == "$$" || !trimmed.substring(2).contains("$$")) {
                    val mathLines = mutableListOf<String>()
                    val firstLineRest = trimmed.substring(2).trim()
                    if (firstLineRest.isNotEmpty()) mathLines.add(firstLineRest)
                    i++
                    while (i < lines.size) {
                        val candidate = lines[i]
                        val closeIdx = findClosingDoubleDollar(candidate, startIndex = 0)
                        if (closeIdx != null) {
                            val before = candidate.substring(0, closeIdx).trimEnd()
                            if (before.isNotEmpty()) mathLines.add(before)
                            i++
                            break
                        }
                        mathLines.add(candidate)
                        i++
                    }
                    val tex = mathLines.joinToString("\n").trim()
                    if (tex.isNotEmpty()) {
                        blocks.add(MarkdownBlock.DisplayMath(tex))
                    }
                    continue
                }
            }

            // 3. Heading
            val headingMatch = HEADING_REGEX.matchEntire(line)
            if (headingMatch != null) {
                val level = headingMatch.groupValues[1].length
                val text = headingMatch.groupValues[2].trim().trimEnd('#').trimEnd()
                blocks.add(MarkdownBlock.Heading(level = level, inlines = parseInlines(text, depth = 0)))
                i++
                continue
            }

            // 4. Thematic break
            if (isThematicBreak(line)) {
                blocks.add(MarkdownBlock.ThematicBreak)
                i++
                continue
            }

            // 5. Blockquote
            if (line.trimStart().startsWith(">") && depth < MAX_NESTING_DEPTH) {
                val quoteLines = mutableListOf<String>()
                while (i < lines.size && lines[i].trimStart().startsWith(">")) {
                    val stripped = lines[i].trimStart().removePrefix(">").removePrefix(" ")
                    quoteLines.add(stripped)
                    i++
                }
                blocks.add(MarkdownBlock.BlockQuote(parseBlocks(quoteLines, depth + 1)))
                continue
            }

            // 6. GFM Table
            if (i + 1 < lines.size && line.contains('|') && isTableSeparator(lines[i + 1])) {
                val headers = splitTableRow(line).map { parseInlines(it, depth = 0) }
                i += 2
                val rows = mutableListOf<List<List<MarkdownInline>>>()
                while (i < lines.size && lines[i].isNotBlank() && lines[i].contains('|')) {
                    rows.add(splitTableRow(lines[i]).map { parseInlines(it, depth = 0) })
                    i++
                }
                blocks.add(MarkdownBlock.Table(headers = headers, rows = rows))
                continue
            }

            // 7. Bullet list
            if (BULLET_ITEM_REGEX.matches(line)) {
                val items = mutableListOf<List<MarkdownInline>>()
                while (i < lines.size) {
                    val match = BULLET_ITEM_REGEX.matchEntire(lines[i]) ?: break
                    val itemText = StringBuilder(match.groupValues[1])
                    i++
                    while (i < lines.size &&
                        lines[i].isNotBlank() &&
                        !isBlockStarter(lines[i]) &&
                        (lines[i].startsWith("  ") || lines[i].startsWith("\t"))
                    ) {
                        itemText.append(' ').append(lines[i].trim())
                        i++
                    }
                    items.add(parseInlines(itemText.toString(), depth = 0))
                }
                blocks.add(MarkdownBlock.BulletList(items))
                continue
            }

            // 8. Ordered list
            val orderedFirst = ORDERED_ITEM_REGEX.matchEntire(line)
            if (orderedFirst != null) {
                val startNum = orderedFirst.groupValues[1].toIntOrNull() ?: 1
                val items = mutableListOf<List<MarkdownInline>>()
                while (i < lines.size) {
                    val match = ORDERED_ITEM_REGEX.matchEntire(lines[i]) ?: break
                    val itemText = StringBuilder(match.groupValues[1].let { match.groupValues[2] })
                    i++
                    while (i < lines.size &&
                        lines[i].isNotBlank() &&
                        !isBlockStarter(lines[i]) &&
                        (lines[i].startsWith("  ") || lines[i].startsWith("\t"))
                    ) {
                        itemText.append(' ').append(lines[i].trim())
                        i++
                    }
                    items.add(parseInlines(itemText.toString(), depth = 0))
                }
                blocks.add(MarkdownBlock.OrderedList(start = startNum, items = items))
                continue
            }

            // 9. Paragraph
            val paragraphLines = mutableListOf<String>()
            while (i < lines.size && lines[i].isNotBlank()) {
                if (paragraphLines.isNotEmpty() && isBlockStarter(lines[i])) break
                if (paragraphLines.isNotEmpty() &&
                    i + 1 < lines.size &&
                    lines[i].contains('|') &&
                    isTableSeparator(lines[i + 1])
                ) {
                    break
                }
                paragraphLines.add(lines[i])
                i++
            }
            val paragraphText = paragraphLines.joinToString("\n")
            blocks.add(MarkdownBlock.Paragraph(parseInlines(paragraphText, depth = 0)))
        }

        return blocks
    }

    private fun isClosingFence(line: String, fenceChar: Char, minLen: Int): Boolean {
        val trimmed = line.trimStart()
        val leadingSpaces = line.length - trimmed.length
        if (leadingSpaces > 3) return false
        var count = 0
        while (count < trimmed.length && trimmed[count] == fenceChar) count++
        if (count < minLen) return false
        for (j in count until trimmed.length) {
            if (trimmed[j] != ' ' && trimmed[j] != '\t') return false
        }
        return true
    }

    private fun isBlockStarter(line: String): Boolean {
        val trimmed = line.trim()
        return CODE_FENCE_OPEN_REGEX.matches(line) ||
            trimmed.startsWith("$$") ||
            HEADING_REGEX.matches(line) ||
            isThematicBreak(line) ||
            trimmed.startsWith(">") ||
            BULLET_ITEM_REGEX.matches(line) ||
            ORDERED_ITEM_REGEX.matches(line)
    }

    private fun isThematicBreak(line: String): Boolean {
        var i = 0
        while (i < line.length && i < 3 && line[i] == ' ') i++
        if (i >= line.length) return false
        val marker = line[i]
        if (marker != '*' && marker != '-' && marker != '_') return false
        var count = 0
        for (j in i until line.length) {
            when (line[j]) {
                marker -> count++
                ' ', '\t' -> Unit
                else -> return false
            }
        }
        return count >= 3
    }

    private fun isTableSeparator(line: String): Boolean {
        if (!line.contains('|')) return false
        val cells = splitTableRow(line)
        if (cells.isEmpty()) return false
        return cells.all { cell ->
            if (cell.isEmpty()) return@all false
            var start = 0
            var end = cell.length
            if (cell[start] == ':') start++
            if (end > start && cell[end - 1] == ':') end--
            val dashCount = end - start
            dashCount >= 3 && (start until end).all { cell[it] == '-' }
        }
    }

    private fun splitTableRow(line: String): List<String> {
        var trimmed = line.trim()
        if (trimmed.startsWith("|")) trimmed = trimmed.substring(1)
        if (trimmed.endsWith("|")) trimmed = trimmed.dropLast(1)
        return trimmed.split('|').map { it.trim() }
    }

    private fun findClosingDoubleDollar(line: String, startIndex: Int): Int? {
        var i = startIndex
        while (i < line.length - 1) {
            if (line[i] == '\\') {
                i += 2
                continue
            }
            if (line[i] == '$' && line[i + 1] == '$') return i
            i++
        }
        return null
    }

    fun parseInlines(text: String, depth: Int = 0): List<MarkdownInline> {
        if (text.isEmpty()) return emptyList()
        if (depth >= MAX_NESTING_DEPTH) return listOf(MarkdownInline.Text(text))

        val result = mutableListOf<MarkdownInline>()
        val literal = StringBuilder()

        // Precompute the last possible link boundary once and budget total link scan steps to stay O(N).
        val lastLinkBoundary = text.lastIndexOf("](")
        var remainingLinkScanBudget = maxOf(4096, text.length * 2)
        var doubleDollarExhausted = false
        val failedMultiDelims = mutableSetOf<String>()
        val failedSingleDelims = mutableSetOf<Char>()
        val failedBacktickRuns = mutableSetOf<Int>()

        fun flushLiteral() {
            if (literal.isNotEmpty()) {
                result.add(MarkdownInline.Text(literal.toString()))
                literal.clear()
            }
        }

        var i = 0
        while (i < text.length) {
            val ch = text[i]

            // Newline inside paragraph -> space or hard line break
            if (ch == '\n') {
                if (literal.endsWith("  ")) {
                    literal.setLength(literal.length - 2)
                    flushLiteral()
                    result.add(MarkdownInline.LineBreak)
                } else {
                    literal.append(' ')
                }
                i++
                continue
            }

            // Backslash escape
            if (ch == '\\' && i + 1 < text.length && isEscapable(text[i + 1])) {
                literal.append(text[i + 1])
                i += 2
                continue
            }

            // Inline code span (`...` or ``...``)
            if (ch == '`') {
                var tickCount = 0
                while (i + tickCount < text.length && text[i + tickCount] == '`') tickCount++
                val closeIdx = if (tickCount in failedBacktickRuns) {
                    null
                } else {
                    findClosingBackticks(text, i + tickCount, tickCount).also {
                        if (it == null) failedBacktickRuns.add(tickCount)
                    }
                }
                if (closeIdx != null) {
                    flushLiteral()
                    val raw = text.substring(i + tickCount, closeIdx)
                    val cleaned = if (raw.length >= 2 && raw.startsWith(' ') && raw.endsWith(' ') && raw.any { it != ' ' }) {
                        raw.substring(1, raw.length - 1)
                    } else {
                        raw
                    }
                    result.add(MarkdownInline.CodeSpan(cleaned))
                    i = closeIdx + tickCount
                    continue
                } else {
                    repeat(tickCount) { literal.append('`') }
                    i += tickCount
                    continue
                }
            }

            // Inline math ($...$ or inline $$...$$)
            if (ch == '$') {
                if (i + 1 < text.length && text[i + 1] == '$') {
                    val closeIdx = if (doubleDollarExhausted) {
                        null
                    } else {
                        findClosingDoubleDollar(text, i + 2).also {
                            if (it == null) doubleDollarExhausted = true
                        }
                    }
                    if (closeIdx != null && closeIdx > i + 2) {
                        val tex = text.substring(i + 2, closeIdx).trim()
                        if (tex.isNotEmpty()) {
                            flushLiteral()
                            result.add(MarkdownInline.InlineMath(tex))
                            i = closeIdx + 2
                            continue
                        }
                    }
                    // Unclosed or empty $$: consume all consecutive $ literally
                    while (i < text.length && text[i] == '$') {
                        literal.append('$')
                        i++
                    }
                    continue
                } else {
                    val closeIdx = findClosingSingleDollar(text, i)
                    if (closeIdx != null) {
                        flushLiteral()
                        result.add(MarkdownInline.InlineMath(text.substring(i + 1, closeIdx)))
                        i = closeIdx + 1
                        continue
                    } else {
                        literal.append('$')
                        i++
                        continue
                    }
                }
            }

            // Link [label](url)
            if (ch == '[' && i < lastLinkBoundary && remainingLinkScanBudget > 0) {
                val parsedLink = tryParseLink(text, i, depth) { consumed ->
                    remainingLinkScanBudget -= consumed
                }
                if (parsedLink != null) {
                    flushLiteral()
                    result.add(parsedLink.first)
                    i = parsedLink.second
                    continue
                }
            }

            // Strikethrough ~~...~~
            if (ch == '~' && i + 1 < text.length && text[i + 1] == '~' && "~~" !in failedMultiDelims) {
                val closeIdx = findClosingDelimiter(text, i + 2, "~~")
                if (closeIdx != null && closeIdx > i + 2) {
                    flushLiteral()
                    result.add(
                        MarkdownInline.Strikethrough(
                            parseInlines(text.substring(i + 2, closeIdx), depth + 1),
                        ),
                    )
                    i = closeIdx + 2
                    continue
                } else if (closeIdx == null) {
                    failedMultiDelims.add("~~")
                }
            }

            // Bold+Italic ***...*** or ___...___
            if ((ch == '*' || ch == '_') &&
                i + 2 < text.length &&
                text[i + 1] == ch &&
                text[i + 2] == ch
            ) {
                val delim = "$ch$ch$ch"
                val closeIdx = if (delim in failedMultiDelims) {
                    null
                } else {
                    findClosingDelimiter(text, i + 3, delim).also {
                        if (it == null) failedMultiDelims.add(delim)
                    }
                }
                if (closeIdx != null && closeIdx > i + 3) {
                    flushLiteral()
                    val inner = parseInlines(text.substring(i + 3, closeIdx), depth + 1)
                    result.add(MarkdownInline.Strong(listOf(MarkdownInline.Emphasis(inner))))
                    i = closeIdx + 3
                    continue
                }
            }

            // Strong **...** or __...__
            if ((ch == '*' || ch == '_') && i + 1 < text.length && text[i + 1] == ch) {
                val delim = "$ch$ch"
                val closeIdx = if (delim in failedMultiDelims) {
                    null
                } else {
                    findClosingDelimiter(text, i + 2, delim).also {
                        if (it == null) failedMultiDelims.add(delim)
                    }
                }
                if (closeIdx != null && closeIdx > i + 2 && isValidEmphasisBoundary(text, i, closeIdx + 2, ch)) {
                    flushLiteral()
                    result.add(
                        MarkdownInline.Strong(
                            parseInlines(text.substring(i + 2, closeIdx), depth + 1),
                        ),
                    )
                    i = closeIdx + 2
                    continue
                }
            }

            // Emphasis *...* or _..._
            if ((ch == '*' || ch == '_') && ch !in failedSingleDelims) {
                val closeIdx = findClosingSingleEmphasis(text, i + 1, ch)
                if (closeIdx == null) {
                    failedSingleDelims.add(ch)
                } else if (
                    closeIdx > i + 1 &&
                    !text[i + 1].isWhitespace() &&
                    !text[closeIdx - 1].isWhitespace() &&
                    isValidEmphasisBoundary(text, i, closeIdx + 1, ch)
                ) {
                    flushLiteral()
                    result.add(
                        MarkdownInline.Emphasis(
                            parseInlines(text.substring(i + 1, closeIdx), depth + 1),
                        ),
                    )
                    i = closeIdx + 1
                    continue
                }
            }

            literal.append(ch)
            i++
        }

        flushLiteral()
        return result
    }

    /**
     * Exact Pandoc/Mivra inline `$...$` rule (`packages/protocol/src/math-text.ts`):
     * - No whitespace immediately after opening `$` or immediately before closing `$`
     * - No digit immediately after closing `$` (so `$5 and $10` stays plain text)
     * - No backtick or blank line inside
     * - `\$` inside does not close, `\\$` does
     */
    internal fun findClosingSingleDollar(source: String, open: Int): Int? {
        if (open + 1 >= source.length) return null
        if (source[open + 1].isWhitespace() || source[open + 1] == '$') return null

        var close = open + 1
        while (close < source.length && source[close] != '$') {
            if (source[close] == '`') return null
            if (source[close] == '\\' && close + 1 < source.length &&
                (source[close + 1] == '$' || source[close + 1] == '\\')
            ) {
                close += 2
            } else {
                close += 1
            }
        }
        if (close >= source.length || close == open + 1) return null
        if (close + 1 < source.length && source[close + 1] == '$') return null
        if (source[close - 1].isWhitespace()) return null
        if (close + 1 < source.length && source[close + 1] in '0'..'9') return null
        val inner = source.substring(open + 1, close)
        if (inner.contains("\n\n")) return null
        return close
    }

    private fun findClosingBackticks(text: String, start: Int, count: Int): Int? {
        var i = start
        while (i < text.length) {
            if (text[i] == '`') {
                var run = 0
                while (i + run < text.length && text[i + run] == '`') run++
                if (run == count) return i
                i += run
            } else {
                i++
            }
        }
        return null
    }

    private fun findClosingDelimiter(text: String, start: Int, delim: String): Int? {
        var i = start
        while (i <= text.length - delim.length) {
            if (text[i] == '\\') {
                i += 2
                continue
            }
            if (text[i] == '`') {
                var ticks = 0
                while (i + ticks < text.length && text[i + ticks] == '`') ticks++
                val close = findClosingBackticks(text, i + ticks, ticks)
                i = if (close != null) close + ticks else i + ticks
                continue
            }
            if (text.startsWith(delim, i)) return i
            i++
        }
        return null
    }

    private fun findClosingSingleEmphasis(text: String, start: Int, ch: Char): Int? {
        var i = start
        while (i < text.length) {
            if (text[i] == '\\') {
                i += 2
                continue
            }
            if (text[i] == '`') {
                var ticks = 0
                while (i + ticks < text.length && text[i + ticks] == '`') ticks++
                val close = findClosingBackticks(text, i + ticks, ticks)
                i = if (close != null) close + ticks else i + ticks
                continue
            }
            if (text[i] == ch) {
                if (i + 1 < text.length && text[i + 1] == ch) {
                    i += 2
                    continue
                }
                return i
            }
            i++
        }
        return null
    }

    private fun isValidEmphasisBoundary(text: String, openIdx: Int, afterCloseIdx: Int, ch: Char): Boolean {
        if (ch == '*') return true
        // Avoid triggering italics on snake_case_identifiers
        val beforeIsWord = openIdx > 0 && text[openIdx - 1].isLetterOrDigit()
        val afterIsWord = afterCloseIdx < text.length && text[afterCloseIdx].isLetterOrDigit()
        return !beforeIsWord && !afterIsWord
    }

    private inline fun tryParseLink(
        text: String,
        openBracket: Int,
        depth: Int,
        onScanned: (Int) -> Unit,
    ): Pair<MarkdownInline, Int>? {
        val labelLimit = minOf(text.length, openBracket + 1 + MAX_LINK_LABEL_CHARS)
        var i = openBracket + 1
        var bracketDepth = 1
        while (i < labelLimit && bracketDepth > 0) {
            if (text[i] == '\\') {
                i += 2
                continue
            }
            if (text[i] == '[') bracketDepth++
            else if (text[i] == ']') bracketDepth--
            i++
        }
        onScanned(i - openBracket)
        if (bracketDepth != 0) return null
        val closeBracket = i - 1
        if (closeBracket + 1 >= text.length || text[closeBracket + 1] != '(') return null

        val urlLimit = minOf(text.length, closeBracket + 2 + MAX_LINK_URL_CHARS)
        var j = closeBracket + 2
        var parenDepth = 1
        while (j < urlLimit && parenDepth > 0) {
            if (text[j] == '\\') {
                j += 2
                continue
            }
            if (text[j] == '(') parenDepth++
            else if (text[j] == ')') parenDepth--
            j++
        }
        onScanned(j - closeBracket)
        if (parenDepth != 0) return null
        val closeParen = j - 1
        val rawUrl = text.substring(closeBracket + 2, closeParen).trim()
        val safeUrl = safeLinkUrl(rawUrl) ?: return null
        val label = parseInlines(text.substring(openBracket + 1, closeBracket), depth + 1)
        return MarkdownInline.Link(label = label, url = safeUrl) to (closeParen + 1)
    }

    internal fun safeLinkUrl(rawUrl: String): String? {
        if (rawUrl.isBlank()) return null
        val uri = try {
            URI(rawUrl)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        return if (scheme in setOf("http", "https", "mailto")) rawUrl else null
    }

    private fun isEscapable(ch: Char): Boolean = ch in "\\`*_{}[]()#+-.!~$|"
}
