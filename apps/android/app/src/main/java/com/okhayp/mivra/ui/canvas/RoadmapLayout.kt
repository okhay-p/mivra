package com.okhayp.mivra.ui.canvas

import kotlin.math.hypot
import kotlin.math.max

/**
 * Pure Kotlin port of `packages/web/src/roadmap-layout.ts` plus 2D layered DAG placement
 * for the native Compose Canvas Roadmap viewer (ADR-019, ADR-020, issue #205).
 */

data class RoadmapLayoutEdgeInput(
    val fromNodeKey: String,
    val toNodeKey: String,
)

/**
 * Layered topological tiers for a roadmap: each node sits one tier below its deepest recommended
 * prerequisite, preserving input order within each tier. Edges referencing unknown nodes or self-loops
 * are ignored; cyclic nodes (if any ever arrive) are placed in one final tier rather than dropped.
 */
fun <N> roadmapTiers(
    nodes: List<N>,
    edges: List<RoadmapLayoutEdgeInput>,
    keyOf: (N) -> String,
): List<List<N>> {
    if (nodes.isEmpty()) return emptyList()
    val known = nodes.map(keyOf).toSet()
    val prerequisites = LinkedHashMap<String, MutableSet<String>>(nodes.size)
    for (node in nodes) prerequisites[keyOf(node)] = LinkedHashSet()
    for (edge in edges) {
        if (edge.fromNodeKey == edge.toNodeKey || edge.fromNodeKey !in known || edge.toNodeKey !in known) continue
        prerequisites[edge.toNodeKey]?.add(edge.fromNodeKey)
    }

    val depth = HashMap<String, Int>(nodes.size)
    var remaining = nodes.map(keyOf)
    while (remaining.isNotEmpty()) {
        val next = mutableListOf<String>()
        var placed = false
        for (key in remaining) {
            val before = prerequisites[key].orEmpty()
            if (before.all { it in depth }) {
                val d = before.fold(0) { acc, p -> max(acc, depth[p]!! + 1) }
                depth[key] = d
                placed = true
            } else {
                next.add(key)
            }
        }
        if (!placed) {
            val last = (depth.values.maxOrNull() ?: -1) + 1
            for (key in next) depth[key] = last
            break
        }
        remaining = next
    }

    val maxDepth = depth.values.maxOrNull() ?: 0
    val tiers = MutableList(maxDepth + 1) { mutableListOf<N>() }
    for (node in nodes) {
        val d = depth[keyOf(node)] ?: 0
        tiers[d].add(node)
    }
    return tiers.filter { it.isNotEmpty() }
}

/**
 * Recommended prerequisites of each node, keyed by `nodeKey`, sorted in input node order.
 */
fun <N> prerequisitesByNode(
    nodes: List<N>,
    edges: List<RoadmapLayoutEdgeInput>,
    keyOf: (N) -> String,
): Map<String, List<N>> {
    val byKey = nodes.associateBy(keyOf)
    val order = nodes.withIndex().associate { (i, n) -> keyOf(n) to i }
    val result = LinkedHashMap<String, MutableList<N>>(nodes.size)
    for (node in nodes) result[keyOf(node)] = mutableListOf()

    for (edge in edges) {
        if (edge.fromNodeKey == edge.toNodeKey) continue
        val prereq = byKey[edge.fromNodeKey] ?: continue
        val list = result[edge.toNodeKey] ?: continue
        if (list.none { keyOf(it) == edge.fromNodeKey }) {
            list.add(prereq)
        }
    }
    for (list in result.values) {
        list.sortBy { order[keyOf(it)] ?: Int.MAX_VALUE }
    }
    return result
}

data class PlacedRoadmapNode(
    val nodeKey: String,
    val tier: Int,
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
)

data class PlacedRoadmapEdge(
    val fromNodeKey: String,
    val toNodeKey: String,
    val start: CanvasPoint,
    val control1: CanvasPoint,
    val control2: CanvasPoint,
    val end: CanvasPoint,
    val arrow: List<CanvasPoint>,
)

data class RoadmapDagLayout(
    val width: Float,
    val height: Float,
    val tierYs: List<Float>,
    val nodes: List<PlacedRoadmapNode>,
    val edges: List<PlacedRoadmapEdge>,
)

/**
 * Computes a centered top-down layered 2D DAG layout for Compose Canvas rendering.
 */
fun <N> layoutRoadmapDag(
    nodes: List<N>,
    edges: List<RoadmapLayoutEdgeInput>,
    keyOf: (N) -> String,
    nodeWidth: Float = 188f,
    nodeHeight: Float = 86f,
    colGap: Float = 28f,
    rowGap: Float = 68f,
    margin: Float = 28f,
): RoadmapDagLayout {
    val tiers = roadmapTiers(nodes, edges, keyOf)
    if (tiers.isEmpty()) {
        return RoadmapDagLayout(
            width = 320f,
            height = 200f,
            tierYs = emptyList(),
            nodes = emptyList(),
            edges = emptyList(),
        )
    }

    val maxCols = tiers.maxOf { it.size }
    val totalWidth = margin * 2f + maxCols * nodeWidth + max(0, maxCols - 1) * colGap
    val totalHeight = margin * 2f + tiers.size * nodeHeight + max(0, tiers.size - 1) * rowGap

    val placedNodes = mutableListOf<PlacedRoadmapNode>()
    val byKey = HashMap<String, PlacedRoadmapNode>(nodes.size)
    val tierYs = mutableListOf<Float>()

    tiers.forEachIndexed { tierIdx, tierNodes ->
        val tierWidth = tierNodes.size * nodeWidth + max(0, tierNodes.size - 1) * colGap
        val startX = (totalWidth - tierWidth) / 2f
        val y = margin + tierIdx * (nodeHeight + rowGap)
        tierYs.add(y)
        tierNodes.forEachIndexed { colIdx, node ->
            val key = keyOf(node)
            val placed = PlacedRoadmapNode(
                nodeKey = key,
                tier = tierIdx,
                x = startX + colIdx * (nodeWidth + colGap),
                y = y,
                width = nodeWidth,
                height = nodeHeight,
            )
            placedNodes.add(placed)
            byKey[key] = placed
        }
    }

    val arrowLength = 8f
    val arrowHalfWidth = 4.5f
    val placedEdges = edges.mapNotNull { edge ->
        if (edge.fromNodeKey == edge.toNodeKey) return@mapNotNull null
        val src = byKey[edge.fromNodeKey] ?: return@mapNotNull null
        val dst = byKey[edge.toNodeKey] ?: return@mapNotNull null
        val start = CanvasPoint(src.x + src.width / 2f, src.y + src.height)
        val tip = CanvasPoint(dst.x + dst.width / 2f, dst.y)
        val dy = max(24f, (tip.y - start.y) * 0.45f)
        val c1 = CanvasPoint(start.x, start.y + dy)
        val c2 = CanvasPoint(tip.x, tip.y - dy)
        // Tangent at t=1 points from c2 to tip
        val tx = tip.x - c2.x
        val ty = tip.y - c2.y
        val len = hypot(tx.toDouble(), ty.toDouble()).let { if (it < 1e-3) 1.0 else it }.toFloat()
        val ux = tx / len
        val uy = ty / len
        val base = CanvasPoint(tip.x - ux * arrowLength, tip.y - uy * arrowLength)
        val arrow = listOf(
            tip,
            CanvasPoint(base.x - uy * arrowHalfWidth, base.y + ux * arrowHalfWidth),
            CanvasPoint(base.x + uy * arrowHalfWidth, base.y - ux * arrowHalfWidth),
        )
        PlacedRoadmapEdge(
            fromNodeKey = edge.fromNodeKey,
            toNodeKey = edge.toNodeKey,
            start = start,
            control1 = c1,
            control2 = c2,
            end = base,
            arrow = arrow,
        )
    }

    return RoadmapDagLayout(
        width = totalWidth,
        height = totalHeight,
        tierYs = tierYs,
        nodes = placedNodes,
        edges = placedEdges,
    )
}
