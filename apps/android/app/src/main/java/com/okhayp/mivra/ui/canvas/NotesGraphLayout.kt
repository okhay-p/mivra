package com.okhayp.mivra.ui.canvas

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Pure Kotlin port of `packages/web/src/notes-graph-layout.ts` (ADR-014, ADR-020, issue #205).
 */

private const val MAX_TICKS = 220
private const val MIN_TICKS = 70
private const val TICK_BUDGET = 40_000
private const val COLLIDE_SHARE = 0.35
private const val NOTES_MARGIN = 40f
private const val LABEL_ROOM = 14f
private const val CHARGE_DISTANCE_MAX = 250.0
private const val CHARGE_DISTANCE_MAX_SQ = CHARGE_DISTANCE_MAX * CHARGE_DISTANCE_MAX
private const val VELOCITY_DECAY = 0.6
private val GOLDEN_ANGLE = PI * (3.0 - sqrt(5.0))
private const val INITIAL_RADIUS = 10.0

data class NotesGraphNodeInput(
    val id: String,
    val kind: String,
)

data class NotesGraphEdgeInput(
    val from: String,
    val to: String,
)

data class PlacedNotesGraphNode(
    val id: String,
    val x: Float,
    val y: Float,
    val radius: Float,
)

data class NotesGraphLayout(
    val width: Float,
    val height: Float,
    val nodes: List<PlacedNotesGraphNode>,
    val edges: List<Pair<Int, Int>>,
)

/**
 * Node radius by kind and connection degree (matching `nodeRadius` in `notes-graph-layout.ts`).
 */
fun notesGraphNodeRadius(kind: String, degree: Int): Float = when (kind) {
    "note" -> 5f + min(7f, sqrt(degree.toFloat()) * 1.4f)
    "ghost" -> 4f
    else -> 5f + min(5f, sqrt(degree.toFloat()))
}

private class SeededRandom(seed: Long = 1L) {
    private var state: Long = seed and 0xFFFFFFFFL
    fun nextDouble(): Double {
        state = (state * 1_664_525L + 1_013_904_223L) and 0xFFFFFFFFL
        return state.toDouble() / 4_294_967_296.0
    }
}

private class NotesSimNode(
    val index: Int,
    val radius: Double,
    var x: Double,
    var y: Double,
    var vx: Double = 0.0,
    var vy: Double = 0.0,
)

/**
 * Deterministic force-directed layout for a notes/concept graph view.
 * Uses a bounded tick budget so even large views stay fast on mobile CPUs.
 */
fun layoutNotesGraph(
    nodesInput: List<NotesGraphNodeInput>,
    edgesInput: List<NotesGraphEdgeInput>,
): NotesGraphLayout {
    val indexOf = HashMap<String, Int>(nodesInput.size)
    nodesInput.forEachIndexed { i, node -> indexOf[node.id] = i }

    val edges = mutableListOf<Pair<Int, Int>>()
    val degree = IntArray(nodesInput.size)
    for (edge in edgesInput) {
        val a = indexOf[edge.from]
        val b = indexOf[edge.to]
        if (a != null && b != null && a != b) {
            edges.add(a to b)
            degree[a]++
            degree[b]++
        }
    }

    val simNodes = nodesInput.mapIndexed { idx, node ->
        val r = INITIAL_RADIUS * sqrt(0.5 + idx)
        val angle = idx * GOLDEN_ANGLE
        NotesSimNode(
            index = idx,
            radius = notesGraphNodeRadius(node.kind, degree[idx]).toDouble(),
            x = r * cos(angle),
            y = r * sin(angle),
        )
    }

    if (simNodes.isNotEmpty()) {
        val n = simNodes.size
        val rng = SeededRandom(1L)
        val crowd = min(1.0, 60.0 / n)
        val ticks = min(MAX_TICKS.toDouble(), max(MIN_TICKS.toDouble(), TICK_BUDGET.toDouble() / n)).roundToInt()
        val settled = (ticks * (1.0 - COLLIDE_SHARE)).roundToInt()
        val alphaDecay = 1.0 - 0.001.pow(1.0 / ticks)
        val chargeStrength = -90.0 - 120.0 * crowd
        var alpha = 1.0

        fun jiggle(): Double = (rng.nextDouble() - 0.5) * 1e-6

        // For large graphs, limit pairwise repulsion via spatial grid bucketing at CHARGE_DISTANCE_MAX.
        val useGrid = n > 120
        val cellSize = CHARGE_DISTANCE_MAX

        fun step(withCollide: Boolean) {
            alpha += (0.0 - alpha) * alphaDecay

            // 1. Link springs
            for ((aIdx, bIdx) in edges) {
                val source = simNodes[aIdx]
                val target = simNodes[bIdx]
                var dx = target.x + target.vx - source.x - source.vx
                var dy = target.y + target.vy - source.y - source.vy
                if (dx == 0.0) dx = jiggle()
                if (dy == 0.0) dy = jiggle()
                val dist = hypot(dx, dy)
                val desired = 26.0 + source.radius + target.radius
                val degA = max(1, degree[aIdx])
                val degB = max(1, degree[bIdx])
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

            // 2. Bounded charge repulsion
            if (!useGrid) {
                for (i in 0 until n) {
                    val a = simNodes[i]
                    for (j in i + 1 until n) {
                        val b = simNodes[j]
                        var dx = b.x - a.x
                        var dy = b.y - a.y
                        var l = dx * dx + dy * dy
                        if (l >= CHARGE_DISTANCE_MAX_SQ) continue
                        if (l == 0.0) {
                            dx = jiggle()
                            dy = jiggle()
                            l = dx * dx + dy * dy
                        }
                        if (l < 1.0) l = sqrt(l)
                        val w = chargeStrength * alpha / l
                        a.vx += dx * w
                        a.vy += dy * w
                        b.vx -= dx * w
                        b.vy -= dy * w
                    }
                }
            } else {
                val grid = HashMap<Long, MutableList<NotesSimNode>>(n)
                fun cellKey(cx: Int, cy: Int): Long = (cx.toLong() shl 32) xor (cy.toLong() and 0xFFFFFFFFL)
                for (node in simNodes) {
                    val cx = kotlin.math.floor(node.x / cellSize).toInt()
                    val cy = kotlin.math.floor(node.y / cellSize).toInt()
                    grid.getOrPut(cellKey(cx, cy)) { mutableListOf() }.add(node)
                }
                for (a in simNodes) {
                    val cx = kotlin.math.floor(a.x / cellSize).toInt()
                    val cy = kotlin.math.floor(a.y / cellSize).toInt()
                    for (ox in -1..1) {
                        for (oy in -1..1) {
                            val bucket = grid[cellKey(cx + ox, cy + oy)] ?: continue
                            for (b in bucket) {
                                if (b.index <= a.index) continue
                                var dx = b.x - a.x
                                var dy = b.y - a.y
                                var l = dx * dx + dy * dy
                                if (l >= CHARGE_DISTANCE_MAX_SQ) continue
                                if (l == 0.0) {
                                    dx = jiggle()
                                    dy = jiggle()
                                    l = dx * dx + dy * dy
                                }
                                if (l < 1.0) l = sqrt(l)
                                val w = chargeStrength * alpha / l
                                a.vx += dx * w
                                a.vy += dy * w
                                b.vx -= dx * w
                                b.vy -= dy * w
                            }
                        }
                    }
                }
            }

            // 3. Centering force (strength 0.06)
            for (node in simNodes) {
                node.vx += (0.0 - node.x) * 0.06 * alpha
                node.vy += (0.0 - node.y) * 0.06 * alpha
            }

            // 4. Optional collision resolution in the final stretch
            if (withCollide) {
                for (i in 0 until n) {
                    val a = simNodes[i]
                    val ra = a.radius + LABEL_ROOM
                    for (j in i + 1 until n) {
                        val b = simNodes[j]
                        val rb = b.radius + LABEL_ROOM
                        val r = ra + rb
                        var dx = (b.x + b.vx) - (a.x + a.vx)
                        var dy = (b.y + b.vy) - (a.y + a.vy)
                        var l = dx * dx + dy * dy
                        if (l >= r * r) continue
                        if (l == 0.0) {
                            dx = jiggle()
                            dy = jiggle()
                            l = dx * dx + dy * dy
                        }
                        val dist = sqrt(l)
                        val push = (r - dist) / dist * 0.5
                        dx *= push
                        dy *= push
                        a.vx -= dx
                        a.vy -= dy
                        b.vx += dx
                        b.vy += dy
                    }
                }
            }

            // 5. Velocity integration
            for (node in simNodes) {
                node.vx *= VELOCITY_DECAY
                node.vy *= VELOCITY_DECAY
                node.x += node.vx
                node.y += node.vy
            }
        }

        repeat(settled) { step(withCollide = false) }
        repeat(ticks - settled) { step(withCollide = true) }
    }

    val minX = simNodes.minOfOrNull { it.x.toFloat() } ?: 0f
    val maxX = simNodes.maxOfOrNull { it.x.toFloat() } ?: 0f
    val minY = simNodes.minOfOrNull { it.y.toFloat() } ?: 0f
    val maxY = simNodes.maxOfOrNull { it.y.toFloat() } ?: 0f
    val left = minX - NOTES_MARGIN
    val top = minY - NOTES_MARGIN
    val width = max(200f, maxX + NOTES_MARGIN - left)
    val height = max(160f, maxY + NOTES_MARGIN + LABEL_ROOM - top)

    return NotesGraphLayout(
        width = width,
        height = height,
        nodes = simNodes.mapIndexed { idx, n ->
            PlacedNotesGraphNode(
                id = nodesInput[idx].id,
                x = n.x.toFloat() - left,
                y = n.y.toFloat() - top,
                radius = n.radius.toFloat(),
            )
        },
        edges = edges,
    )
}
