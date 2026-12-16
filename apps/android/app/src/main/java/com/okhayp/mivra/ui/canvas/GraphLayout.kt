package com.okhayp.mivra.ui.canvas

import com.okhayp.mivra.protocol.GraphEdge
import com.okhayp.mivra.protocol.GraphEdgeState
import com.okhayp.mivra.protocol.GraphSpec
import com.okhayp.mivra.protocol.TraceVariable
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Pure Kotlin port of `packages/web/src/artifacts/graph-layout.ts` and `graphTreeShape` /
 * `graphEdgeLookup` from `@mivra/protocol` (ADR-020, issue #205).
 */

const val GRAPH_LABEL_FONT_PX = 13f
private const val CHAR_WIDTH = GRAPH_LABEL_FONT_PX * 0.6f
private const val NODE_HEIGHT = 30f
private const val NODE_PADDING = 18f
private const val LEVEL_GAP = 72f
private const val SIBLING_GAP = 18f
private const val LINK_DISTANCE = 30f
private const val REPULSION = 1500f
private const val ROOMY_NODES = 15f
private const val NODE_CLEARANCE = 28f
private const val PARALLEL_GAP = 34f
private const val LOOP_SIZE = 30f
private const val LOOP_STACK = 16f
private const val LOOP_SPREAD = 0.6
private const val ARROW_LENGTH = 9f
private const val ARROW_HALF_WIDTH = 4.5f
private const val MARGIN = 8f
private const val EDGE_LABEL_HEIGHT = 18f
private const val EDGE_LABEL_GAP = 4f
private val LABEL_SPOTS = floatArrayOf(0.5f, 0.4f, 0.6f, 0.3f, 0.7f, 0.22f, 0.78f)
private const val LABEL_STEPS_ASIDE = 6
private const val TICKS = 150
private const val VELOCITY_DECAY = 0.6 // 1 - 0.4 (d3-force default)
private val GOLDEN_ANGLE = PI * (3.0 - sqrt(5.0))
private const val INITIAL_RADIUS = 10.0

private val MATH_DELIM_REGEX = Regex("\\$([^$]+)\\$")
private val MATH_TEXT_CMD_REGEX = Regex("\\\\(?:text|mathrm|mathbf|mathbb|mathit)\\b")
private val MATH_CMD_REGEX = Regex("\\\\[a-zA-Z]+|\\\\[^a-zA-Z]")
private val MATH_STRIP_REGEX = Regex("[_^{}\\s]")

data class CanvasPoint(
    val x: Float,
    val y: Float,
)

data class CanvasBox(
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
)

data class LaidOutGraphNode(
    val id: String,
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
)

data class LaidOutGraphEdge(
    val points: List<CanvasPoint>,
    val arrow: List<CanvasPoint>?,
    val label: CanvasBox,
)

enum class GraphLayoutMode {
    Tree,
    General,
}

data class GraphLayout(
    val mode: GraphLayoutMode,
    val width: Float,
    val height: Float,
    val nodes: List<LaidOutGraphNode>,
    val edges: List<LaidOutGraphEdge>,
)

data class GraphTreeShape(
    val root: String,
    val children: Map<String, List<String>>,
)

data class GraphStepState(
    val explanation: String,
    val nodeTones: Map<String, String>,
    val edgeTones: Map<Int, String>,
    val variables: List<TraceVariable>,
)

fun formatGraphEdgeText(edge: GraphEdge): String? {
    val weight = edge.weight
    if (weight != null) {
        return if (weight.isFinite() && weight == round(weight) && abs(weight) < 1e15) {
            weight.toLong().toString()
        } else {
            weight.toString()
        }
    }
    return edge.label
}

/**
 * Finds each node's children in edge order if the graph is a real tree: one root, connected, no cycles.
 */
fun graphTreeShape(spec: GraphSpec): GraphTreeShape? {
    if (spec.nodes.isEmpty() || spec.edges.size != spec.nodes.size - 1) return null
    val ids = spec.nodes.map { it.id }
    val idSet = ids.toSet()
    val adjacent = ids.associateWith { mutableListOf<String>() }
    for (edge in spec.edges) {
        if (edge.from !in idSet || edge.to !in idSet) return null
        adjacent[edge.from]!!.add(edge.to)
        if (!spec.directed && edge.from != edge.to) {
            adjacent[edge.to]!!.add(edge.from)
        }
    }
    val incomingTargets = if (spec.directed) spec.edges.map { it.to }.toSet() else emptySet()
    val roots = if (spec.directed) ids.filter { it !in incomingTargets } else ids.take(1)
    if (roots.size != 1) return null
    val root = roots.first()

    val children = LinkedHashMap<String, List<String>>()
    val pending = ArrayDeque<String>()
    pending.addLast(root)
    while (pending.isNotEmpty()) {
        val id = pending.removeLast()
        if (id in children) continue
        val next = adjacent[id]!!.filter { it !in children }
        children[id] = next
        for (child in next) pending.addLast(child)
    }
    return if (children.size == ids.size) GraphTreeShape(root = root, children = children) else null
}

private fun edgePairKey(from: String, to: String, directed: Boolean): String =
    if (directed || from <= to) "$from\u0000$to" else "$to\u0000$from"

/**
 * Resolves which edge index a step's [GraphEdgeState] refers to (matching `graphEdgeLookup` in `@mivra/protocol`).
 */
fun resolveGraphEdgeIndex(spec: GraphSpec, ref: GraphEdgeState): Int? {
    val key = edgePairKey(ref.from, ref.to, spec.directed)
    val matching = mutableListOf<Int>()
    spec.edges.forEachIndexed { index, edge ->
        if (edgePairKey(edge.from, edge.to, spec.directed) == key) {
            matching.add(index)
        }
    }
    if (matching.isEmpty()) return null
    if (ref.nth == null && matching.size > 1) return null
    return matching.getOrNull(ref.nth ?: 0)
}

fun graphStateAt(spec: GraphSpec, stepIndex: Int): GraphStepState {
    val step = spec.steps?.getOrNull(stepIndex)
    val nodeTones = LinkedHashMap<String, String>()
    for (state in step?.nodeStates.orEmpty()) {
        nodeTones[state.id] = state.tone ?: "active"
    }
    val edgeTones = LinkedHashMap<Int, String>()
    for (state in step?.edgeStates.orEmpty()) {
        val idx = resolveGraphEdgeIndex(spec, state)
        if (idx != null) edgeTones[idx] = state.tone ?: "active"
    }
    return GraphStepState(
        explanation = step?.explanation.orEmpty(),
        nodeTones = nodeTones,
        edgeTones = edgeTones,
        variables = step?.variables.orEmpty(),
    )
}

private fun isWideChar(ch: Char): Boolean {
    val code = ch.code
    return code in 0x3000..0x303F ||
        code in 0x3040..0x30FF ||
        code in 0x3400..0x4DBF ||
        code in 0x4E00..0x9FFF ||
        code in 0xAC00..0xD7AF ||
        code in 0xFF01..0xFF60
}

private fun plainWidth(value: String): Float {
    var wideCount = 0
    for (ch in value) if (isWideChar(ch)) wideCount++
    return value.length * CHAR_WIDTH + wideCount * (GRAPH_LABEL_FONT_PX - CHAR_WIDTH)
}

private fun labelWidth(text: String): Float {
    var width = 0f
    var end = 0
    for (match in MATH_DELIM_REGEX.findAll(text)) {
        width += plainWidth(text.substring(end, match.range.first))
        val body = match.groupValues[1]
        val visible = body
            .replace(MATH_TEXT_CMD_REGEX, "")
            .replace(MATH_CMD_REGEX, "x")
            .replace(MATH_STRIP_REGEX, "")
        width += min(visible.length, 12) * GRAPH_LABEL_FONT_PX * 1.1f + 4f
        end = match.range.last + 1
    }
    return width + plainWidth(text.substring(end))
}

private fun edgeLabelWidth(text: String?): Float =
    (if (!text.isNullOrEmpty()) labelWidth(text) else 0f) + 8f

private class MutableBox(
    var x: Double = 0.0,
    var y: Double = 0.0,
    val width: Double,
    val height: Double,
)

private class SimNode(
    val id: String,
    val radius: Double,
    var x: Double,
    var y: Double,
    var vx: Double = 0.0,
    var vy: Double = 0.0,
)

private fun tidyPositions(boxes: Map<String, MutableBox>, shape: GraphTreeShape) {
    val widest = boxes.values.maxOf { it.width }
    val slotStep = widest + SIBLING_GAP
    var nextLeaf = 0

    fun place(id: String, depth: Int): Double {
        val children = shape.children[id].orEmpty()
        val xPos = if (children.isEmpty()) {
            val col = nextLeaf.toDouble()
            nextLeaf++
            col * slotStep
        } else {
            val childXs = children.map { child -> place(child, depth + 1) }
            (childXs.first() + childXs.last()) / 2.0
        }
        val box = boxes[id]!!
        box.x = xPos
        box.y = depth * LEVEL_GAP.toDouble()
        return xPos
    }

    place(shape.root, 0)
}

private fun inorderPositions(spec: GraphSpec, boxes: Map<String, MutableBox>, shape: GraphTreeShape) {
    val sideOf = spec.edges.associate { it.to to it.side }
    val widest = boxes.values.maxOf { it.width }
    val widestLabel = spec.edges.maxOfOrNull { edgeLabelWidth(formatGraphEdgeText(it)).toDouble() } ?: 0.0
    val column = max((widest + SIBLING_GAP) / 2.0, widestLabel + EDGE_LABEL_GAP)
    val columnOf = HashMap<String, Double>()

    fun place(id: String, depth: Int, start: Int): Int {
        val children = shape.children[id].orEmpty()
        val box = boxes[id]!!
        val end: Int
        if (children.any { sideOf[it] != null }) {
            val left = children.firstOrNull { sideOf[it] == "left" }
            val right = children.firstOrNull { sideOf[it] == "right" }
            val own = if (left == null) start else place(left, depth + 1, start)
            columnOf[id] = own.toDouble()
            end = if (right == null) own + 1 else place(right, depth + 1, own + 1)
        } else {
            var next = start
            children.forEachIndexed { idx, child ->
                next = place(child, depth + 1, next + if (idx > 0) 1 else 0)
            }
            val first = children.firstOrNull()
            val last = children.lastOrNull()
            columnOf[id] = if (first == null || last == null) {
                start.toDouble()
            } else {
                (columnOf[first]!! + columnOf[last]!!) / 2.0
            }
            end = max(next, start + 1)
        }
        box.x = columnOf[id]!! * column
        box.y = depth * LEVEL_GAP.toDouble()
        return end
    }

    place(shape.root, 0, 0)
}

private fun forcePositions(spec: GraphSpec, boxes: Map<String, MutableBox>) {
    val nodes = spec.nodes.mapIndexed { i, node ->
        val r = INITIAL_RADIUS * sqrt(0.5 + i)
        val a = i * GOLDEN_ANGLE
        SimNode(
            id = node.id,
            radius = boxes[node.id]!!.width / 2.0,
            x = r * cos(a),
            y = r * sin(a),
        )
    }
    if (nodes.isEmpty()) return

    val byId = nodes.associateBy { it.id }
    val uniqueLinks = LinkedHashMap<String, Pair<SimNode, SimNode>>()
    for (edge in spec.edges) {
        if (edge.from == edge.to) continue
        val a = byId[edge.from] ?: continue
        val b = byId[edge.to] ?: continue
        val key = if (edge.from <= edge.to) "${edge.from}\u0000${edge.to}" else "${edge.to}\u0000${edge.from}"
        uniqueLinks[key] = a to b
    }
    val edgePairs = uniqueLinks.values.toList()
    val degree = HashMap<String, Int>(nodes.size)
    for ((a, b) in edgePairs) {
        degree[a.id] = (degree[a.id] ?: 0) + 1
        degree[b.id] = (degree[b.id] ?: 0) + 1
    }

    val alphaDecay = 1.0 - 0.001.pow(1.0 / TICKS)
    var alpha = 1.0
    val repulsionStrength = REPULSION * min(1.0, ROOMY_NODES.toDouble() / nodes.size)

    repeat(TICKS) {
        alpha += (0.0 - alpha) * alphaDecay

        // 1. Link force (d3-force link approximation)
        for ((source, target) in edgePairs) {
            var dx = target.x + target.vx - source.x - source.vx
            var dy = target.y + target.vy - source.y - source.vy
            if (dx == 0.0 && dy == 0.0) {
                dx = 1e-6
                dy = 1e-6
            }
            val dist = hypot(dx, dy)
            val desired = LINK_DISTANCE + source.radius + target.radius
            val degA = max(1, degree[source.id] ?: 1)
            val degB = max(1, degree[target.id] ?: 1)
            val strength = 1.0 / min(degA, degB)
            val bias = degA.toDouble() / (degA + degB)
            val l = (dist - desired) / dist * alpha * strength
            dx *= l
            dy *= l
            target.vx -= dx * bias
            target.vy -= dy * bias
            source.vx += dx * (1.0 - bias)
            source.vy += dy * (1.0 - bias)
        }

        // 2. Pairwise repulsion + overlap clearance
        for (i in nodes.indices) {
            val a = nodes[i]
            for (j in i + 1 until nodes.size) {
                val b = nodes[j]
                val dx = b.x - a.x
                val dy = b.y - a.y
                val sq = dx * dx + dy * dy
                val squared = if (sq == 0.0) 1.0 else sq
                val clear = a.radius + b.radius + NODE_CLEARANCE
                val overlapPush = if (squared < clear * clear) (clear / sqrt(squared) - 1.0) * 0.25 else 0.0
                val push = (repulsionStrength * alpha) / squared + overlapPush
                a.vx -= dx * push
                a.vy -= dy * push
                b.vx += dx * push
                b.vy += dy * push
            }
        }

        // 3. Edge clearance
        for ((a, b) in edgePairs) {
            val dx = b.x - a.x
            val dy = b.y - a.y
            val sq = dx * dx + dy * dy
            val squared = if (sq == 0.0) 1.0 else sq
            val abLen = hypot(dx, dy).let { if (it == 0.0) 1.0 else it }
            for (node in nodes) {
                if (node === a || node === b) continue
                val t = (((node.x - a.x) * dx + (node.y - a.y) * dy) / squared).coerceIn(0.0, 1.0)
                val px = node.x - a.x - t * dx
                val py = node.y - a.y - t * dy
                val distance = hypot(px, py)
                val push = max(0.0, node.radius + 12.0 - distance) * 0.5
                if (push == 0.0) continue
                val ux = if (distance > 0.001) px / distance else -dy / abLen
                val uy = if (distance > 0.001) py / distance else dx / abLen
                node.vx += ux * push
                node.vy += uy * push
                a.vx -= ux * push * (1.0 - t)
                a.vy -= uy * push * (1.0 - t)
                b.vx -= ux * push * t
                b.vy -= uy * push * t
            }
        }

        // 4. Centering forces (forceX / forceY with strength 0.05) + velocity integration
        for (node in nodes) {
            node.vx += (0.0 - node.x) * 0.05 * alpha
            node.vy += (0.0 - node.y) * 0.05 * alpha
            node.vx *= VELOCITY_DECAY
            node.vy *= VELOCITY_DECAY
            node.x += node.vx
            node.y += node.vy
        }
    }

    for (node in nodes) {
        val box = boxes[node.id]!!
        box.x = node.x
        box.y = node.y
    }
}

private fun segmentDistance(px: Double, py: Double, ax: Double, ay: Double, bx: Double, by: Double): Double {
    val dx = bx - ax
    val dy = by - ay
    val sq = dx * dx + dy * dy
    val denom = if (sq == 0.0) 1.0 else sq
    val t = (((px - ax) * dx + (py - ay) * dy) / denom).coerceIn(0.0, 1.0)
    return hypot(px - ax - t * dx, py - ay - t * dy)
}

private fun clearEdgePositions(spec: GraphSpec, boxes: Map<String, MutableBox>, isTree: Boolean) {
    val pairs = HashMap<String, Int>()
    fun pairKey(from: String, to: String) = if (from <= to) "$from\u0000$to" else "$to\u0000$from"
    for (edge in spec.edges) {
        val k = pairKey(edge.from, edge.to)
        pairs[k] = (pairs[k] ?: 0) + 1
    }

    fun requiredScale(): Double {
        var scale = 1.0
        for (edge in spec.edges) {
            val source = boxes[edge.from] ?: continue
            val target = boxes[edge.to] ?: continue
            val count = pairs[pairKey(edge.from, edge.to)] ?: 1
            for ((id, node) in boxes) {
                if (id == edge.from || id == edge.to) continue
                val distance = if (edge.from == edge.to) {
                    hypot(node.x - source.x, node.y - source.y)
                } else {
                    segmentDistance(node.x, node.y, source.x, source.y, target.x, target.y)
                }
                val envelope = (if (edge.from == edge.to) {
                    source.width / 2.0 + LOOP_SIZE + (count - 1) * LOOP_STACK
                } else {
                    (count - 1) * PARALLEL_GAP / 2.0
                }) + if (spec.directed) ARROW_HALF_WIDTH.toDouble() else 0.0
                scale = max(scale, (node.width / 2.0 + 6.1 + envelope) / max(distance, 0.0001))
            }
        }
        return scale
    }

    var scale = requiredScale()
    if (!isTree && scale > 3.0 && boxes.isNotEmpty()) {
        val maxW = max(80.0, boxes.values.maxOf { it.width })
        val radius = maxW * boxes.size / PI
        spec.nodes.forEachIndexed { i, node ->
            val angle = 2.0 * PI * i / boxes.size - PI / 2.0
            val box = boxes[node.id]!!
            box.x = cos(angle) * radius
            box.y = sin(angle) * radius
        }
        scale = requiredScale()
    }
    if (scale > 1.0) {
        for (box in boxes.values) {
            box.x *= scale
            box.y *= scale
        }
    }
    if (!isTree && scale > 1.0 && boxes.isNotEmpty()) {
        val all = boxes.values.toList()
        var best = Double.POSITIVE_INFINITY
        var bestAngle = 0.0
        for (step in 0 until 36) {
            val candidate = step * PI / 36.0
            val cosA = cos(candidate)
            val sinA = sin(candidate)
            var minX = Double.POSITIVE_INFINITY
            var maxX = Double.NEGATIVE_INFINITY
            for (box in all) {
                val rx = box.x * cosA - box.y * sinA
                minX = min(minX, rx - box.width / 2.0)
                maxX = max(maxX, rx + box.width / 2.0)
            }
            val width = maxX - minX
            if (width < best - 0.01) {
                best = width
                bestAngle = candidate
            }
        }
        val cosA = cos(bestAngle)
        val sinA = sin(bestAngle)
        for (box in all) {
            val x = box.x
            val y = box.y
            box.x = x * cosA - y * sinA
            box.y = x * sinA + y * cosA
        }
    }
}

private data class DPoint(val x: Double, val y: Double)

private fun insideNode(box: MutableBox, p: DPoint): Boolean {
    val radius = box.height / 2.0
    val dx = max(abs(p.x - box.x) - (box.width / 2.0 - radius), 0.0)
    val dy = p.y - box.y
    return dx * dx + dy * dy <= radius * radius
}

private fun bisect(aStart: Double, bStart: Double, isA: (Double) -> Boolean): Double {
    var a = aStart
    var b = bStart
    repeat(14) {
        val mid = (a + b) / 2.0
        if (isA(mid)) a = mid else b = mid
    }
    return a
}

private fun mix(a: Double, b: Double, t: Double): Double = a + (b - a) * t
private fun lerp(a: DPoint, b: DPoint, t: Double): DPoint = DPoint(mix(a.x, b.x, t), mix(a.y, b.y, t))
private fun quadratic(a: DPoint, c: DPoint, b: DPoint): (Double) -> DPoint = { t ->
    lerp(lerp(a, c, t), lerp(c, b, t), t)
}
private fun cubic(a: DPoint, c: DPoint, d: DPoint, b: DPoint): (Double) -> DPoint = { t ->
    val q = quadratic(a, c, d)(t)
    lerp(q, quadratic(c, d, b)(t), t)
}

private data class DrawnEdge(
    val points: List<DPoint>,
    val arrow: List<DPoint>?,
    val curve: (Double) -> DPoint,
)

private fun drawEdge(
    curve: (Double) -> DPoint,
    source: MutableBox,
    target: MutableBox,
    segments: Int,
    directed: Boolean,
): DrawnEdge {
    val mid = curve(0.5)
    val start = if (insideNode(source, mid)) 0.5 else bisect(0.0, 0.5) { t -> insideNode(source, curve(t)) }
    val end = if (insideNode(target, mid)) 0.5 else bisect(1.0, 0.5) { t -> insideNode(target, curve(t)) }
    val tip = curve(end)
    val base = if (directed) {
        bisect(end, start) { t ->
            val p = curve(t)
            hypot(p.x - tip.x, p.y - tip.y) < ARROW_LENGTH
        }
    } else {
        end
    }
    val points = List(segments + 1) { i -> curve(mix(start, base, i.toDouble() / segments)) }
    if (!directed) return DrawnEdge(points = points, arrow = null, curve = curve)

    val b = curve(base)
    val len = hypot(tip.x - b.x, tip.y - b.y).let { if (it == 0.0) 1.0 else it }
    val acrossX = ((b.y - tip.y) / len) * ARROW_HALF_WIDTH
    val acrossY = ((tip.x - b.x) / len) * ARROW_HALF_WIDTH
    val arrow = listOf(
        tip,
        DPoint(b.x + acrossX, b.y + acrossY),
        DPoint(b.x - acrossX, b.y - acrossY),
    )
    return DrawnEdge(points = points, arrow = arrow, curve = curve)
}

private fun rimDistance(box: MutableBox, ux: Double, uy: Double): Double =
    bisect(0.0, box.width + box.height) { d ->
        insideNode(box, DPoint(box.x + ux * d, box.y + uy * d))
    }

private fun boxesOverlap(a: MutableBox, b: MutableBox): Boolean =
    abs(a.x - b.x) < (a.width + b.width) / 2.0 && abs(a.y - b.y) < (a.height + b.height) / 2.0

private fun fixedFloat(n: Double): Float = (round(n * 100.0) / 100.0).toFloat()

/**
 * Deterministic layout for a [GraphSpec], in logical px at the graph's natural size.
 */
fun layoutGraph(spec: GraphSpec): GraphLayout {
    if (spec.nodes.isEmpty()) {
        return GraphLayout(
            mode = GraphLayoutMode.General,
            width = 160f,
            height = 100f,
            nodes = emptyList(),
            edges = emptyList(),
        )
    }

    val boxes = LinkedHashMap<String, MutableBox>(spec.nodes.size)
    for (node in spec.nodes) {
        val w = max(NODE_HEIGHT.toDouble(), labelWidth(node.label ?: node.id).toDouble() + NODE_PADDING)
        boxes[node.id] = MutableBox(width = w, height = NODE_HEIGHT.toDouble())
    }

    val shape = if (spec.kind == "tree") graphTreeShape(spec) else null
    when {
        shape == null -> forcePositions(spec, boxes)
        spec.edges.any { it.side != null } -> inorderPositions(spec, boxes, shape)
        else -> tidyPositions(boxes, shape)
    }
    clearEdgePositions(spec, boxes, shape != null)

    val all = boxes.values.toList()
    val centre = DPoint(
        x = all.sumOf { it.x } / all.size,
        y = all.sumOf { it.y } / all.size,
    )
    val ordinal = spec.nodes.mapIndexed { idx, node -> node.id to idx }.toMap()
    fun pairKey(from: String, to: String): String {
        val fi = ordinal[from] ?: 0
        val ti = ordinal[to] ?: 0
        return if (fi <= ti) "$fi:$ti" else "$ti:$fi"
    }
    val total = HashMap<String, Int>()
    for (edge in spec.edges) {
        val k = pairKey(edge.from, edge.to)
        total[k] = (total[k] ?: 0) + 1
    }
    val seen = HashMap<String, Int>()

    val drawn = spec.edges.map { edge ->
        val key = pairKey(edge.from, edge.to)
        val nth = seen[key] ?: 0
        seen[key] = nth + 1
        val source = boxes[edge.from] ?: boxes.values.first()
        val target = boxes[edge.to] ?: boxes.values.first()

        if (edge.from == edge.to) {
            val away = if (hypot(source.x - centre.x, source.y - centre.y) > 1.0) {
                atan2(source.y - centre.y, source.x - centre.x)
            } else {
                -PI / 2.0
            }
            val reach = rimDistance(source, cos(away), sin(away)) + LOOP_SIZE + nth * LOOP_STACK
            val handle = reach / (0.75 * cos(LOOP_SPREAD))
            fun toward(angle: Double) = DPoint(source.x + cos(angle) * handle, source.y + sin(angle) * handle)
            val srcPt = DPoint(source.x, source.y)
            val curve = cubic(srcPt, toward(away - LOOP_SPREAD), toward(away + LOOP_SPREAD), srcPt)
            drawEdge(curve, source, source, 24, spec.directed)
        } else {
            val count = total[key] ?: 1
            val fi = ordinal[edge.from] ?: 0
            val ti = ordinal[edge.to] ?: 0
            val (a, b) = if (fi <= ti) source to target else target to source
            val length = hypot(b.x - a.x, b.y - a.y).let { if (it == 0.0) 1.0 else it }
            val offset = (nth - (count - 1) / 2.0) * PARALLEL_GAP * 2.0
            val srcPt = DPoint(source.x, source.y)
            val tgtPt = DPoint(target.x, target.y)
            val middle = lerp(srcPt, tgtPt, 0.5)
            val control = DPoint(
                x = middle.x + ((a.y - b.y) / length) * offset,
                y = middle.y + ((b.x - a.x) / length) * offset,
            )
            val curve = quadratic(srcPt, control, tgtPt)
            drawEdge(curve, source, target, if (count > 1) 16 else 1, spec.directed)
        }
    }

    val taken = ArrayList<MutableBox>(all.size + drawn.size).apply { addAll(all) }
    val labels = drawn.mapIndexed { i, edge ->
        val text = formatGraphEdgeText(spec.edges[i])
        val labelW = edgeLabelWidth(text).toDouble()
        val labelH = EDGE_LABEL_HEIGHT.toDouble()
        val spots = LABEL_SPOTS.map { t ->
            val p = edge.curve(t.toDouble())
            MutableBox(x = p.x, y = p.y, width = labelW, height = labelH)
        }
        if (text.isNullOrEmpty()) {
            spots.first()
        } else {
            val clashes = spots.map { spot -> taken.count { box -> boxesOverlap(box, spot) } }
            val minClashes = clashes.min()
            val along = spots[clashes.indexOf(minClashes)]
            val best = if (minClashes == 0 || spec.edges[i].weight != null) {
                along
            } else {
                val center = spots.first()
                var found: MutableBox? = null
                outer@ for (step in 1..LABEL_STEPS_ASIDE) {
                    val dy = step * (labelH + EDGE_LABEL_GAP)
                    val dx = step * (labelW + EDGE_LABEL_GAP)
                    val candidates = listOf(
                        MutableBox(center.x, center.y - dy, labelW, labelH),
                        MutableBox(center.x, center.y + dy, labelW, labelH),
                        MutableBox(center.x - dx, center.y, labelW, labelH),
                        MutableBox(center.x + dx, center.y, labelW, labelH),
                    )
                    for (cand in candidates) {
                        if (taken.none { box -> boxesOverlap(box, cand) }) {
                            found = cand
                            break@outer
                        }
                    }
                }
                found ?: along
            }
            taken.add(best)
            best
        }
    }

    val extents = ArrayList<MutableBox>()
    extents.addAll(all)
    labels.forEachIndexed { i, box ->
        if (!formatGraphEdgeText(spec.edges[i]).isNullOrEmpty()) extents.add(box)
    }
    for (edge in drawn) {
        for (p in edge.points) extents.add(MutableBox(p.x, p.y, 0.0, 0.0))
        edge.arrow?.forEach { p -> extents.add(MutableBox(p.x, p.y, 0.0, 0.0)) }
    }

    val left = extents.minOf { it.x - it.width / 2.0 } - MARGIN
    val top = extents.minOf { it.y - it.height / 2.0 } - MARGIN
    val right = extents.maxOf { it.x + it.width / 2.0 } + MARGIN
    val bottom = extents.maxOf { it.y + it.height / 2.0 } + MARGIN
    val shiftX = -left
    val shiftY = -top

    return GraphLayout(
        mode = if (shape != null) GraphLayoutMode.Tree else GraphLayoutMode.General,
        width = ceil(right - left).toFloat().coerceAtLeast(1f),
        height = ceil(bottom - top).toFloat().coerceAtLeast(1f),
        nodes = spec.nodes.map { node ->
            val box = boxes[node.id]!!
            LaidOutGraphNode(
                id = node.id,
                x = fixedFloat(box.x + shiftX),
                y = fixedFloat(box.y + shiftY),
                width = box.width.toFloat(),
                height = box.height.toFloat(),
            )
        },
        edges = drawn.mapIndexed { i, edge ->
            val label = labels[i]
            LaidOutGraphEdge(
                points = edge.points.map { p -> CanvasPoint(fixedFloat(p.x + shiftX), fixedFloat(p.y + shiftY)) },
                arrow = edge.arrow?.map { p -> CanvasPoint(fixedFloat(p.x + shiftX), fixedFloat(p.y + shiftY)) },
                label = CanvasBox(
                    x = fixedFloat(label.x + shiftX),
                    y = fixedFloat(label.y + shiftY),
                    width = label.width.toFloat(),
                    height = label.height.toFloat(),
                ),
            )
        },
    )
}
