package com.okhayp.mivra.ui.canvas

import com.okhayp.mivra.protocol.CompositionBlock
import com.okhayp.mivra.protocol.CompositionConnection
import com.okhayp.mivra.protocol.CompositionEntity
import com.okhayp.mivra.protocol.CompositionProperty
import com.okhayp.mivra.protocol.CompositionSpec
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/**
 * Pure Kotlin port of `packages/web/src/artifacts/composition-geometry.ts` and
 * `resolveCompositionStep` / `compositionChanges` from `@mivra/protocol` (ADR-020, issue #205).
 */

const val MIN_CONNECTOR_WIDTH = 452f
private const val CLEARANCE = 3f
private const val LANE = 5f
private const val MARGIN_LANE = 8f
private const val COMP_ARROW_LENGTH = 6f
private const val COMP_ARROW_HALF_WIDTH = 3.5f
private const val ANCHOR_TOP = 14f

data class ConnectorRequest(
    val id: String,
    val from: String,
    val to: String,
)

data class RoutedConnector(
    val id: String,
    val linePoints: List<CanvasPoint>,
    val arrow: List<CanvasPoint>,
    val points: List<CanvasPoint>,
)

data class ConnectorLayout(
    val narrow: Boolean,
    val connectors: List<RoutedConnector>,
)

data class ResolvedCompositionReference(
    val connectionId: String,
    val to: String,
    val toLabel: String,
    val label: String?,
)

data class ResolvedCompositionEntity(
    val id: String,
    val label: String,
    val properties: List<CompositionProperty>,
    val body: List<CompositionBlock>,
    val tone: String?,
    val callout: String?,
    val references: List<ResolvedCompositionReference>,
)

data class ResolvedCompositionGroup(
    val id: String,
    val label: String,
    val ordered: Boolean,
    val entities: List<ResolvedCompositionEntity>,
)

data class ResolvedCompositionStep(
    val index: Int,
    val label: String?,
    val explanation: String,
    val groups: List<ResolvedCompositionGroup>,
    val connections: List<CompositionConnection>,
)

data class CompositionChange(
    val type: String,
    val text: String,
)

fun formatCompositionPropertyValue(prop: CompositionProperty): String {
    val raw = prop.value.content
    return if (prop.value.isString && raw.isEmpty()) "\"\"" else raw
}

private fun literalForChange(prop: CompositionProperty): String {
    val formatted = formatCompositionPropertyValue(prop)
    return formatted.replace("$", "\\$")
}

private fun literalTextForChange(text: String): String =
    if (text.isEmpty()) "\"\"" else text.replace("$", "\\$")

fun resolveCompositionStep(spec: CompositionSpec, index: Int): ResolvedCompositionStep {
    if (spec.steps.isEmpty()) {
        return ResolvedCompositionStep(
            index = 0,
            label = null,
            explanation = "",
            groups = spec.groups.map { g ->
                ResolvedCompositionGroup(g.id, g.label, g.ordered, emptyList())
            },
            connections = emptyList(),
        )
    }
    val at = index.coerceIn(0, spec.steps.lastIndex)
    val step = spec.steps[at]
    val entities = spec.entities.associateBy { it.id }
    val placed = step.placements.associate { it.groupId to it.entityIds }
    val visibleIds = placed.values.flatten().filter { it in entities }.toSet()
    val shown = step.connections.toSet()
    val connections = spec.connections.filter { conn ->
        conn.id in shown && conn.from in visibleIds && conn.to in visibleIds
    }
    val state = step.state?.associate { it.entityId to it.properties }.orEmpty()
    val tones = step.emphasis?.associate { it.entityId to it.tone }.orEmpty()
    val callouts = step.callouts?.associate { it.entityId to it.text }.orEmpty()

    fun resolve(entity: CompositionEntity): ResolvedCompositionEntity = ResolvedCompositionEntity(
        id = entity.id,
        label = entity.label,
        properties = state[entity.id] ?: entity.properties,
        body = entity.body.orEmpty(),
        tone = tones[entity.id],
        callout = callouts[entity.id],
        references = connections
            .filter { it.from == entity.id }
            .mapNotNull { conn ->
                val target = entities[conn.to] ?: return@mapNotNull null
                ResolvedCompositionReference(
                    connectionId = conn.id,
                    to = conn.to,
                    toLabel = target.label,
                    label = conn.label,
                )
            },
    )

    return ResolvedCompositionStep(
        index = at,
        label = step.label,
        explanation = step.explanation,
        groups = spec.groups.map { group ->
            ResolvedCompositionGroup(
                id = group.id,
                label = group.label,
                ordered = group.ordered,
                entities = placed[group.id].orEmpty().mapNotNull { id -> entities[id]?.let(::resolve) },
            )
        },
        connections = connections,
    )
}

fun compositionChanges(spec: CompositionSpec, index: Int): List<CompositionChange> {
    if (spec.steps.isEmpty()) return emptyList()
    val current = resolveCompositionStep(spec, index)
    val labels = spec.entities.associate { it.id to it.label }
    fun describe(conn: CompositionConnection): String {
        val suffix = if (conn.label != null) " (${conn.label})" else ""
        return "${labels[conn.from] ?: conn.from} \u2192 ${labels[conn.to] ?: conn.to}$suffix"
    }

    if (current.index == 0) {
        val out = mutableListOf<CompositionChange>()
        for (group in current.groups) {
            val text = if (group.entities.isNotEmpty()) {
                "${group.label} holds ${group.entities.joinToString(", ") { it.label }}."
            } else {
                "${group.label} is empty."
            }
            out.add(CompositionChange(type = "initial", text = text))
        }
        for (conn in current.connections) {
            out.add(CompositionChange(type = "initial", text = "${describe(conn)} is connected."))
        }
        return out
    }

    val previous = resolveCompositionStep(spec, current.index - 1)
    fun locate(step: ResolvedCompositionStep): Map<String, Pair<ResolvedCompositionGroup, ResolvedCompositionEntity>> {
        val map = LinkedHashMap<String, Pair<ResolvedCompositionGroup, ResolvedCompositionEntity>>()
        for (group in step.groups) {
            for (entity in group.entities) {
                map[entity.id] = group to entity
            }
        }
        return map
    }

    val before = locate(previous)
    val after = locate(current)
    val changes = mutableListOf<CompositionChange>()

    for (entity in spec.entities) {
        val was = before[entity.id]
        val now = after[entity.id]
        when {
            was == null && now != null ->
                changes.add(CompositionChange("appeared", "${entity.label} appears in ${now.first.label}."))
            was != null && now == null ->
                changes.add(CompositionChange("hidden", "${entity.label} leaves ${was.first.label}."))
            was != null && now != null && was.first.id != now.first.id ->
                changes.add(CompositionChange("moved", "${entity.label} moves from ${was.first.label} to ${now.first.label}."))
        }
    }

    for (group in current.groups) {
        val prevGroup = previous.groups.firstOrNull { it.id == group.id } ?: continue
        val order = group.entities.map { it.id }.filter { id ->
            before[id]?.first?.id == group.id && after[id]?.first?.id == group.id
        }
        val earlier = prevGroup.entities.map { it.id }.filter { id ->
            before[id]?.first?.id == group.id && after[id]?.first?.id == group.id
        }
        if (order.indices.any { i -> i >= earlier.size || order[i] != earlier[i] }) {
            changes.add(
                CompositionChange(
                    "reordered",
                    "${group.label} is reordered: ${group.entities.joinToString(", ") { it.label }}.",
                ),
            )
        }
    }

    for (entity in spec.entities) {
        val was = before[entity.id]?.second ?: continue
        val now = after[entity.id]?.second ?: continue
        val oldProps = was.properties.associateBy { it.name }
        val newNames = now.properties.map { it.name }.toSet()
        for (prop in now.properties) {
            val prevProp = oldProps[prop.name]
            if (prevProp == null) {
                changes.add(
                    CompositionChange(
                        "property_added",
                        "${entity.label} gains ${literalTextForChange(prop.name)} = ${literalForChange(prop)}.",
                    ),
                )
            } else if (prevProp.value != prop.value) {
                changes.add(
                    CompositionChange(
                        "property_changed",
                        "${entity.label}: ${literalTextForChange(prop.name)} changes from ${literalForChange(prevProp)} to ${literalForChange(prop)}.",
                    ),
                )
            }
        }
        for (prop in was.properties) {
            if (prop.name !in newNames) {
                changes.add(
                    CompositionChange(
                        "property_removed",
                        "${entity.label} loses ${literalTextForChange(prop.name)}.",
                    ),
                )
            }
        }
    }

    val wasShown = previous.connections.map { it.id }.toSet()
    val isShown = current.connections.map { it.id }.toSet()
    for (conn in spec.connections) {
        if (conn.id in isShown && conn.id !in wasShown) {
            changes.add(CompositionChange("connection_added", "${describe(conn)} is connected."))
        } else if (conn.id in wasShown && conn.id !in isShown) {
            changes.add(CompositionChange("connection_removed", "${describe(conn)} is disconnected."))
        }
    }
    return changes
}

private fun boxRight(box: CanvasBox): Float = box.x + box.width
private fun boxBottom(box: CanvasBox): Float = box.y + box.height

private fun crossesBox(a: CanvasPoint, b: CanvasPoint, box: CanvasBox): Boolean {
    val x1 = min(a.x, b.x)
    val x2 = max(a.x, b.x)
    val y1 = min(a.y, b.y)
    val y2 = max(a.y, b.y)
    return x2 > box.x - CLEARANCE &&
        x1 < boxRight(box) + CLEARANCE &&
        y2 > box.y - CLEARANCE &&
        y1 < boxBottom(box) + CLEARANCE
}

private class AnchorTracker {
    private val used = HashMap<String, Int>()

    fun next(id: String, side: String, box: CanvasBox): Float? {
        val key = "$side\u0000$id"
        val n = used[key] ?: 0
        used[key] = n + 1
        val y = box.y + min(ANCHOR_TOP, box.height / 2f) + n * LANE
        return if (y <= boxBottom(box) - CLEARANCE || n == 0) y else null
    }
}

/**
 * Orthogonal connector routing between entity cards, avoiding other cards and heading obstacles
 * (port of `routeConnectors` from `composition-geometry.ts`).
 */
fun routeConnectors(
    width: Float,
    height: Float,
    cards: Map<String, CanvasBox>,
    obstacles: List<CanvasBox>,
    requests: List<ConnectorRequest>,
    minConnectorWidth: Float = MIN_CONNECTOR_WIDTH,
): ConnectorLayout {
    if (width < minConnectorWidth) return ConnectorLayout(narrow = true, connectors = emptyList())
    val anchors = AnchorTracker()
    val lanes = HashMap<String, Int>()
    fun lane(key: String): Int {
        val n = lanes[key] ?: 0
        lanes[key] = n + 1
        return n
    }

    val connectors = mutableListOf<RoutedConnector>()
    for (request in requests) {
        val source = cards[request.from]
        val target = cards[request.to]
        if (source == null || target == null || request.from == request.to) continue
        if (!(source.width > 0f && source.height > 0f && target.width > 0f && target.height > 0f)) continue

        var points: List<CanvasPoint>? = null
        if (boxRight(source) + 2f * COMP_ARROW_LENGTH <= target.x ||
            boxRight(target) + 2f * COMP_ARROW_LENGTH <= source.x
        ) {
            val toRight = boxRight(source) <= target.x
            val gapStart = if (toRight) boxRight(source) else boxRight(target)
            val gapEnd = if (toRight) target.x else source.x
            val n = lane("g\u0000${round(gapStart).toInt()}\u0000${round(gapEnd).toInt()}")
            val offset = (if (n % 2 == 0) n / 2f else -(n + 1) / 2f) * LANE
            val x = (gapStart + gapEnd) / 2f + offset
            val sy = anchors.next(request.from, if (toRight) "right" else "left", source)
            val ty = anchors.next(request.to, if (toRight) "left" else "right", target)
            val room = x - gapStart >= COMP_ARROW_LENGTH + 1f && gapEnd - x >= COMP_ARROW_LENGTH + 1f
            if (sy != null && ty != null && room) {
                val sx = if (toRight) boxRight(source) else source.x
                val tx = if (toRight) target.x else boxRight(target)
                points = listOf(
                    CanvasPoint(sx, sy),
                    CanvasPoint(x, sy),
                    CanvasPoint(x, ty),
                    CanvasPoint(tx, ty),
                )
            }
        } else if (boxBottom(source) <= target.y || boxBottom(target) <= source.y) {
            val edge = max(boxRight(source), boxRight(target))
            val x = edge + MARGIN_LANE + lane("m\u0000${round(edge).toInt()}") * LANE
            val sy = anchors.next(request.from, "right", source)
            val ty = anchors.next(request.to, "right", target)
            if (sy != null && ty != null && x <= width - 1f) {
                points = listOf(
                    CanvasPoint(boxRight(source), sy),
                    CanvasPoint(x, sy),
                    CanvasPoint(x, ty),
                    CanvasPoint(boxRight(target), ty),
                )
            }
        }
        if (points == null) continue

        val others = buildList {
            for ((id, box) in cards) {
                if (id != request.from && id != request.to) add(box)
            }
            addAll(obstacles)
        }
        val segments = (1 until points.size).map { i -> points[i - 1] to points[i] }
        val clear = segments.withIndex().all { (i, seg) ->
            val (a, b) = seg
            if (others.any { box -> crossesBox(a, b, box) }) return@all false
            val own = when (i) {
                0 -> listOf(target)
                segments.lastIndex -> listOf(source)
                else -> listOf(source, target)
            }
            own.none { box -> crossesBox(a, b, box) }
        }
        if (!clear || points.any { p -> p.x < 0f || p.y < 0f || p.x > width || p.y > height }) continue
        connectors.add(buildRoutedConnector(request.id, points))
    }

    return ConnectorLayout(narrow = false, connectors = connectors)
}

private fun buildRoutedConnector(id: String, points: List<CanvasPoint>): RoutedConnector {
    val tip = points.last()
    val before = points[points.lastIndex - 1]
    val length = hypot((tip.x - before.x).toDouble(), (tip.y - before.y).toDouble())
        .let { if (it == 0.0) 1.0 else it }
        .toFloat()
    val dx = (tip.x - before.x) / length
    val dy = (tip.y - before.y) / length
    val base = CanvasPoint(tip.x - dx * COMP_ARROW_LENGTH, tip.y - dy * COMP_ARROW_LENGTH)
    val arrow = listOf(
        tip,
        CanvasPoint(base.x - dy * COMP_ARROW_HALF_WIDTH, base.y + dx * COMP_ARROW_HALF_WIDTH),
        CanvasPoint(base.x + dy * COMP_ARROW_HALF_WIDTH, base.y - dx * COMP_ARROW_HALF_WIDTH),
    )
    val linePoints = points.dropLast(1) + base
    return RoutedConnector(
        id = id,
        linePoints = linePoints,
        arrow = arrow,
        points = points,
    )
}
