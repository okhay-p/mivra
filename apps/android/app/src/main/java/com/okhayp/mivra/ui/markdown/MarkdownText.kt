package com.okhayp.mivra.ui.markdown

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private const val ASYNC_PARSE_THRESHOLD_CHARS = 4000

/**
 * Renders Mivra Markdown with fenced code blocks and native offline LaTeX math via JLaTeXMath
 * (`ImageBitmap` + `InlineTextContent` in `AnnotatedString`, with monospace raw-TeX fallback).
 */
@Composable
fun MarkdownText(
    markdown: String,
    modifier: Modifier = Modifier,
    textStyle: TextStyle = MaterialTheme.typography.bodyLarge,
    textColor: Color = MaterialTheme.colorScheme.onSurface,
) {
    val blocks = if (markdown.length < ASYNC_PARSE_THRESHOLD_CHARS) {
        remember(markdown) { MarkdownParser.parse(markdown) }
    } else {
        val asyncBlocks by produceState(
            initialValue = emptyList<MarkdownBlock>(),
            key1 = markdown,
        ) {
            value = withContext(Dispatchers.Default) {
                MarkdownParser.parse(markdown)
            }
        }
        asyncBlocks
    }
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (block in blocks) {
            MarkdownBlockView(
                block = block,
                baseTextStyle = textStyle,
                textColor = textColor,
            )
        }
    }
}

const val MAX_LAZY_TABLE_COLUMNS = 20

/**
 * Flattened unit for virtualized [androidx.compose.foundation.lazy.LazyColumn] rendering of
 * long or hostile Markdown documents (e.g. imported notes with tens of thousands of list or table rows).
 */
sealed interface LazyMarkdownItem {
    data class Block(val block: MarkdownBlock) : LazyMarkdownItem
    data class BulletEntry(val inlines: List<MarkdownInline>) : LazyMarkdownItem
    data class OrderedEntry(val number: Int, val inlines: List<MarkdownInline>) : LazyMarkdownItem
    data class TableHeader(
        val tableId: Int,
        val cells: List<List<MarkdownInline>>,
        val truncatedColumns: Boolean = false,
    ) : LazyMarkdownItem
    data class TableRow(
        val tableId: Int,
        val cells: List<List<MarkdownInline>>,
        val truncatedColumns: Boolean = false,
    ) : LazyMarkdownItem
    data class Quoted(val inner: LazyMarkdownItem) : LazyMarkdownItem
}

fun flattenMarkdownBlocksForLazyList(blocks: List<MarkdownBlock>): List<LazyMarkdownItem> {
    var nextTableId = 0
    fun flatten(list: List<MarkdownBlock>): List<LazyMarkdownItem> {
        val out = ArrayList<LazyMarkdownItem>(list.size)
        for (block in list) {
            when (block) {
                is MarkdownBlock.BulletList -> {
                    for (item in block.items) {
                        out.add(LazyMarkdownItem.BulletEntry(item))
                    }
                }
                is MarkdownBlock.OrderedList -> {
                    block.items.forEachIndexed { idx, item ->
                        out.add(LazyMarkdownItem.OrderedEntry(block.start + idx, item))
                    }
                }
                is MarkdownBlock.Table -> {
                    val tableId = nextTableId++
                    val maxCols = maxOf(
                        block.headers.size,
                        block.rows.maxOfOrNull { it.size } ?: 0,
                    ).coerceAtMost(MAX_LAZY_TABLE_COLUMNS)
                    val truncated = block.headers.size > MAX_LAZY_TABLE_COLUMNS ||
                        block.rows.any { it.size > MAX_LAZY_TABLE_COLUMNS }
                    fun padRow(cells: List<List<MarkdownInline>>): List<List<MarkdownInline>> {
                        val capped = cells.take(maxCols)
                        return if (capped.size < maxCols) {
                            capped + List(maxCols - capped.size) { emptyList() }
                        } else {
                            capped
                        }
                    }
                    out.add(
                        LazyMarkdownItem.TableHeader(
                            tableId = tableId,
                            cells = padRow(block.headers),
                            truncatedColumns = truncated,
                        ),
                    )
                    for (row in block.rows) {
                        out.add(
                            LazyMarkdownItem.TableRow(
                                tableId = tableId,
                                cells = padRow(row),
                                truncatedColumns = truncated,
                            ),
                        )
                    }
                }
                is MarkdownBlock.BlockQuote -> {
                    for (inner in flatten(block.blocks)) {
                        out.add(LazyMarkdownItem.Quoted(inner))
                    }
                }
                else -> out.add(LazyMarkdownItem.Block(block))
            }
        }
        return out
    }
    return flatten(blocks)
}

@Composable
fun LazyMarkdownItemView(
    item: LazyMarkdownItem,
    modifier: Modifier = Modifier,
    textStyle: TextStyle = MaterialTheme.typography.bodyLarge,
    textColor: Color = MaterialTheme.colorScheme.onSurface,
    tableScrollStateFor: ((Int) -> ScrollState)? = null,
) {
    when (item) {
        is LazyMarkdownItem.Block -> {
            Box(modifier = modifier.fillMaxWidth()) {
                MarkdownBlockView(
                    block = item.block,
                    baseTextStyle = textStyle,
                    textColor = textColor,
                )
            }
        }
        is LazyMarkdownItem.BulletEntry -> {
            Row(
                modifier = modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "•",
                    style = textStyle,
                    color = textColor,
                )
                RichInlineText(
                    inlines = item.inlines,
                    textStyle = textStyle,
                    textColor = textColor,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        is LazyMarkdownItem.OrderedEntry -> {
            Row(
                modifier = modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "${item.number}.",
                    style = textStyle,
                    color = textColor,
                )
                RichInlineText(
                    inlines = item.inlines,
                    textStyle = textStyle,
                    textColor = textColor,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        is LazyMarkdownItem.TableHeader -> {
            val scrollState = tableScrollStateFor?.invoke(item.tableId) ?: rememberScrollState()
            Column(
                modifier = modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(scrollState),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    for (cell in item.cells) {
                        RichInlineText(
                            inlines = cell,
                            textStyle = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            textColor = textColor,
                            modifier = Modifier.width(120.dp),
                        )
                    }
                    if (item.truncatedColumns) {
                        Text(
                            text = "…",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                HorizontalDivider()
            }
        }
        is LazyMarkdownItem.TableRow -> {
            val scrollState = tableScrollStateFor?.invoke(item.tableId) ?: rememberScrollState()
            Row(
                modifier = modifier
                    .fillMaxWidth()
                    .horizontalScroll(scrollState),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                for (cell in item.cells) {
                    RichInlineText(
                        inlines = cell,
                        textStyle = MaterialTheme.typography.bodyMedium,
                        textColor = textColor,
                        modifier = Modifier.width(120.dp),
                    )
                }
                if (item.truncatedColumns) {
                    Text(
                        text = "…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        is LazyMarkdownItem.Quoted -> {
            Row(
                modifier = modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Min),
            ) {
                Box(
                    modifier = Modifier
                        .width(3.dp)
                        .fillMaxHeight()
                        .background(MaterialTheme.colorScheme.outlineVariant),
                )
                Spacer(modifier = Modifier.width(12.dp))
                Box(modifier = Modifier.weight(1f)) {
                    LazyMarkdownItemView(
                        item = item.inner,
                        textStyle = textStyle,
                        textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        tableScrollStateFor = tableScrollStateFor,
                    )
                }
            }
        }
    }
}

@Composable
private fun MarkdownBlockView(
    block: MarkdownBlock,
    baseTextStyle: TextStyle,
    textColor: Color,
) {
    when (block) {
        is MarkdownBlock.Heading -> {
            val headingStyle = when (block.level) {
                1 -> MaterialTheme.typography.headlineSmall
                2 -> MaterialTheme.typography.titleLarge
                3 -> MaterialTheme.typography.titleMedium
                else -> MaterialTheme.typography.titleSmall
            }
            RichInlineText(
                inlines = block.inlines,
                textStyle = headingStyle,
                textColor = textColor,
            )
        }
        is MarkdownBlock.Paragraph -> {
            RichInlineText(
                inlines = block.inlines,
                textStyle = baseTextStyle,
                textColor = textColor,
            )
        }
        is MarkdownBlock.CodeBlock -> {
            CodeBlockCard(code = block.code, language = block.language)
        }
        is MarkdownBlock.DisplayMath -> {
            DisplayMathBlock(tex = block.tex, textColor = textColor)
        }
        is MarkdownBlock.BlockQuote -> {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Min),
            ) {
                Box(
                    modifier = Modifier
                        .width(3.dp)
                        .fillMaxHeight()
                        .background(MaterialTheme.colorScheme.outlineVariant),
                )
                Spacer(modifier = Modifier.width(12.dp))
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (inner in block.blocks) {
                        MarkdownBlockView(
                            block = inner,
                            baseTextStyle = baseTextStyle,
                            textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
        is MarkdownBlock.BulletList -> {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (item in block.items) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "•",
                            style = baseTextStyle,
                            color = textColor,
                        )
                        RichInlineText(
                            inlines = item,
                            textStyle = baseTextStyle,
                            textColor = textColor,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        is MarkdownBlock.OrderedList -> {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                block.items.forEachIndexed { idx, item ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "${block.start + idx}.",
                            style = baseTextStyle,
                            color = textColor,
                        )
                        RichInlineText(
                            inlines = item,
                            textStyle = baseTextStyle,
                            textColor = textColor,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        is MarkdownBlock.Table -> {
            MarkdownTableView(
                table = block,
                textStyle = MaterialTheme.typography.bodyMedium,
                textColor = textColor,
            )
        }
        MarkdownBlock.ThematicBreak -> {
            HorizontalDivider(
                modifier = Modifier.padding(vertical = 4.dp),
                color = MaterialTheme.colorScheme.outlineVariant,
            )
        }
    }
}

@Composable
private fun CodeBlockCard(
    code: String,
    language: String?,
) {
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceContainerHighest)
                    .padding(start = 12.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = language?.takeIf { it.isNotBlank() } ?: "code",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                IconButton(
                    onClick = { clipboard.setText(AnnotatedString(code)) },
                    modifier = Modifier.size(32.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.ContentCopy,
                        contentDescription = "Copy code",
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(12.dp),
            ) {
                Text(
                    text = code,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        fontFamily = FontFamily.Monospace,
                    ),
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@Composable
private fun DisplayMathBlock(
    tex: String,
    textColor: Color,
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val textSizePx = with(density) { 18.sp.toPx() }
    val colorArgb = textColor.toArgb()

    val cached = remember(tex, textSizePx, colorArgb) {
        LatexBitmapRenderer.getCached(
            tex = tex,
            textSizePx = textSizePx,
            colorArgb = colorArgb,
            displayMode = true,
        )
    }
    val current = if (cached != null) {
        cached
    } else {
        val asyncResult by produceState<LatexRenderResult>(
            initialValue = LatexRenderResult.Fallback(tex),
            key1 = tex,
            key2 = textSizePx,
            key3 = colorArgb,
        ) {
            value = LatexRenderResult.Fallback(tex)
            value = LatexBitmapRenderer.renderAsync(
                context = context,
                tex = tex,
                textSizePx = textSizePx,
                colorArgb = colorArgb,
                displayMode = true,
            )
        }
        asyncResult
    }

    when (current) {
        is LatexRenderResult.Success -> {
            val widthDp = with(density) { current.widthPx.toDp() }
            val heightDp = with(density) { current.heightPx.toDp() }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Image(
                    bitmap = current.bitmap,
                    contentDescription = tex,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(width = widthDp, height = heightDp),
                )
            }
        }
        is LatexRenderResult.Fallback -> {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    Text(
                        text = "$$${current.rawTex}$$",
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontFamily = FontFamily.Monospace,
                        ),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun MarkdownTableView(
    table: MarkdownBlock.Table,
    textStyle: TextStyle,
    textColor: Color,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            Row(
                modifier = Modifier
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                for (header in table.headers) {
                    RichInlineText(
                        inlines = header,
                        textStyle = textStyle.copy(fontWeight = FontWeight.SemiBold),
                        textColor = textColor,
                        modifier = Modifier.width(120.dp),
                    )
                }
            }
            for (row in table.rows) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    for (cell in row) {
                        RichInlineText(
                            inlines = cell,
                            textStyle = textStyle,
                            textColor = textColor,
                            modifier = Modifier.width(120.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RichInlineText(
    inlines: List<MarkdownInline>,
    textStyle: TextStyle,
    textColor: Color,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val colorScheme = MaterialTheme.colorScheme
    val fontSize = if (textStyle.fontSize.isSp) textStyle.fontSize else 16.sp
    val textSizePx = with(density) { fontSize.toPx() }
    val colorArgb = textColor.toArgb()

    val formulas = remember(inlines) { collectInlineFormulas(inlines) }
    val initialMap = remember(formulas, textSizePx, colorArgb) {
        buildMap {
            for (tex in formulas) {
                LatexBitmapRenderer.getCached(
                    tex = tex,
                    textSizePx = textSizePx,
                    colorArgb = colorArgb,
                    displayMode = false,
                )?.let { put(tex, it) }
            }
        }
    }
    val renderedFormulas = if (formulas.isEmpty() || initialMap.size == formulas.size) {
        initialMap
    } else {
        val asyncFormulas by produceState(
            initialValue = initialMap,
            key1 = formulas,
            key2 = textSizePx,
            key3 = colorArgb,
        ) {
            value = initialMap
            val updated = initialMap.toMutableMap()
            for (tex in formulas) {
                if (tex !in updated) {
                    updated[tex] = LatexBitmapRenderer.renderAsync(
                        context = context,
                        tex = tex,
                        textSizePx = textSizePx,
                        colorArgb = colorArgb,
                        displayMode = false,
                    )
                }
            }
            value = updated
        }
        asyncFormulas
    }

    val (annotated, inlineContent) = remember(inlines, renderedFormulas, textSizePx, colorArgb, colorScheme) {
        val contentMap = mutableMapOf<String, InlineTextContent>()
        var mathCounter = 0

        val codeSpanStyle = SpanStyle(
            fontFamily = FontFamily.Monospace,
            background = colorScheme.surfaceContainerHighest,
        )
        val fallbackMathStyle = SpanStyle(
            fontFamily = FontFamily.Monospace,
            background = colorScheme.surfaceContainerHighest,
            color = colorScheme.onSurfaceVariant,
        )
        val linkStyles = TextLinkStyles(
            style = SpanStyle(
                color = colorScheme.primary,
                textDecoration = TextDecoration.Underline,
            ),
        )

        fun AnnotatedString.Builder.appendInlines(nodes: List<MarkdownInline>) {
            for (node in nodes) {
                when (node) {
                    is MarkdownInline.Text -> append(node.text)
                    MarkdownInline.LineBreak -> append('\n')
                    is MarkdownInline.Strong -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                        appendInlines(node.children)
                    }
                    is MarkdownInline.Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                        appendInlines(node.children)
                    }
                    is MarkdownInline.Strikethrough -> withStyle(
                        SpanStyle(textDecoration = TextDecoration.LineThrough),
                    ) {
                        appendInlines(node.children)
                    }
                    is MarkdownInline.CodeSpan -> withStyle(codeSpanStyle) {
                        append(node.code)
                    }
                    is MarkdownInline.Link -> {
                        withLink(LinkAnnotation.Url(url = node.url, styles = linkStyles)) {
                            appendInlines(node.label)
                        }
                    }
                    is MarkdownInline.InlineMath -> {
                        when (val rendered = renderedFormulas[node.tex]) {
                            is LatexRenderResult.Success -> {
                                val id = "math_${mathCounter++}"
                                val widthSp = with(density) { rendered.widthPx.toSp() }
                                val heightSp = with(density) { rendered.heightPx.toSp() }
                                appendInlineContent(id = id, alternateText = "$${node.tex}$")
                                contentMap[id] = InlineTextContent(
                                    placeholder = Placeholder(
                                        width = widthSp,
                                        height = heightSp,
                                        placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
                                    ),
                                ) {
                                    Image(
                                        bitmap = rendered.bitmap,
                                        contentDescription = node.tex,
                                        contentScale = ContentScale.Fit,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                }
                            }
                            else -> {
                                withStyle(fallbackMathStyle) {
                                    append("$${node.tex}$")
                                }
                            }
                        }
                    }
                }
            }
        }

        val text = buildAnnotatedString { appendInlines(inlines) }
        text to contentMap
    }

    Text(
        text = annotated,
        inlineContent = inlineContent,
        style = textStyle,
        color = textColor,
        modifier = modifier,
    )
}

private fun collectInlineFormulas(inlines: List<MarkdownInline>): List<String> {
    val result = linkedSetOf<String>()
    fun walk(nodes: List<MarkdownInline>) {
        for (node in nodes) {
            when (node) {
                is MarkdownInline.InlineMath -> result.add(node.tex)
                is MarkdownInline.Strong -> walk(node.children)
                is MarkdownInline.Emphasis -> walk(node.children)
                is MarkdownInline.Strikethrough -> walk(node.children)
                is MarkdownInline.Link -> walk(node.label)
                else -> Unit
            }
        }
    }
    walk(inlines)
    return result.toList()
}
