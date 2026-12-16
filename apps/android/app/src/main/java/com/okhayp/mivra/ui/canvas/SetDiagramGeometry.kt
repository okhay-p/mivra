package com.okhayp.mivra.ui.canvas

import com.okhayp.mivra.protocol.SetDiagramSpec
import com.okhayp.mivra.protocol.TraceVariable
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * Pure Kotlin port of `packages/web/src/artifacts/set-diagram-geometry.ts` (ADR-020, issue #205).
 */

private const val VENN_WIDTH = 380f
private const val VENN_RADIUS = 100f
private const val NARROW_SCALE = 230f / VENN_WIDTH
private const val ROW_PX = 16f
const val VENN_ROW_HEIGHT = ROW_PX / NARROW_SCALE
const val VENN_FRAME_INSET = 1f
private const val FIT_TOLERANCE_PX = 0.5f

data class VennRegionSlot(
    val x: Float,
    val y: Float,
    val width: Float,
    val rows: Int,
)

data class VennLayout(
    val width: Float,
    val height: Float,
    val radius: Float,
    val circles: List<CanvasPoint>,
    val slots: Map<Int, VennRegionSlot>,
)

data class CanvasSize(
    val width: Float,
    val height: Float,
)

enum class RegionFit {
    Contents,
    Marker,
    Arrow,
}

/**
 * A single circular arc segment on a Venn circle's perimeter, ready for Compose `Path.arcTo`.
 */
data class VennArc(
    val center: CanvasPoint,
    val radius: Float,
    val from: CanvasPoint,
    val to: CanvasPoint,
    val startAngleDeg: Float,
    val sweepAngleDeg: Float,
)

data class SetDiagramStepState(
    val explanation: String,
    val tones: Map<Int, String>,
    val variables: List<TraceVariable>,
)

val VENN_LAYOUTS: Map<Int, VennLayout> = mapOf(
    1 to VennLayout(
        width = VENN_WIDTH,
        height = 320f,
        radius = VENN_RADIUS,
        circles = listOf(CanvasPoint(190f, 148f)),
        slots = mapOf(
            0b1 to VennRegionSlot(190f, 148f, 136f, 5),
            0 to VennRegionSlot(318f, 278f, 106f, 3),
        ),
    ),
    2 to VennLayout(
        width = VENN_WIDTH,
        height = 320f,
        radius = VENN_RADIUS,
        circles = listOf(
            CanvasPoint(135f, 148f),
            CanvasPoint(245f, 148f),
        ),
        slots = mapOf(
            0b01 to VennRegionSlot(104f, 148f, 76f, 5),
            0b10 to VennRegionSlot(276f, 148f, 76f, 5),
            0b11 to VennRegionSlot(190f, 148f, 53f, 3),
            0 to VennRegionSlot(318f, 288f, 106f, 2),
        ),
    ),
    3 to VennLayout(
        width = VENN_WIDTH,
        height = 410f,
        radius = VENN_RADIUS,
        circles = listOf(
            CanvasPoint(138f, 148f),
            CanvasPoint(242f, 148f),
            CanvasPoint(190f, 238f),
        ),
        slots = mapOf(
            0b001 to VennRegionSlot(100f, 116f, 76f, 2),
            0b010 to VennRegionSlot(280f, 116f, 76f, 2),
            0b100 to VennRegionSlot(190f, 280f, 124f, 2),
            0b011 to VennRegionSlot(190f, 116f, 64f, 1),
            0b101 to VennRegionSlot(124f, 220f, 53f, 1),
            0b110 to VennRegionSlot(256f, 220f, 53f, 1),
            0b111 to VennRegionSlot(190f, 172f, 53f, 2),
            0 to VennRegionSlot(318f, 366f, 106f, 3),
        ),
    ),
)

fun regionMasks(setCount: Int): List<Int> {
    if (setCount <= 0) return emptyList()
    return List(1 shl setCount) { it }
}

fun regionMask(spec: SetDiagramSpec, ids: List<String>): Int {
    val idSet = ids.toSet()
    var mask = 0
    spec.sets.forEachIndexed { i, set ->
        if (set.id in idSet) mask = mask or (1 shl i)
    }
    return mask
}

fun drawnRegionMasks(spec: SetDiagramSpec): List<Int> =
    regionMasks(spec.sets.size)
        .filter { mask -> mask != 0 || spec.universe != null }
        .sortedWith { a, b ->
            when {
                a == 0 && b == 0 -> 0
                a == 0 -> 1
                b == 0 -> -1
                else -> a.compareTo(b)
            }
        }

fun setDiagramStateAt(spec: SetDiagramSpec, stepIndex: Int): SetDiagramStepState {
    val step = spec.steps?.getOrNull(stepIndex)
    val tones = LinkedHashMap<Int, String>()
    for (highlight in step?.highlights.orEmpty()) {
        tones[regionMask(spec, highlight.inside)] = highlight.tone ?: "active"
    }
    return SetDiagramStepState(
        explanation = step?.explanation.orEmpty(),
        tones = tones,
        variables = step?.variables.orEmpty(),
    )
}

fun isInRegion(layout: VennLayout, mask: Int, point: CanvasPoint): Boolean =
    layout.circles.indices.all { i ->
        val c = layout.circles[i]
        val inside = hypot((point.x - c.x).toDouble(), (point.y - c.y).toDouble()) < layout.radius
        inside == ((mask and (1 shl i)) != 0)
    }

fun slotBox(layout: VennLayout, slot: VennRegionSlot, drawnWidth: Float): CanvasSize {
    val scale = drawnWidth / layout.width
    return CanvasSize(
        width = slot.width * scale,
        height = slot.rows * VENN_ROW_HEIGHT * scale,
    )
}

fun chooseRegionFit(box: CanvasSize, contents: CanvasSize, marker: CanvasSize): RegionFit {
    val fitsContents = contents.width <= box.width + FIT_TOLERANCE_PX &&
        contents.height <= box.height + FIT_TOLERANCE_PX
    if (fitsContents) return RegionFit.Contents
    val fitsMarker = marker.width <= box.width + FIT_TOLERANCE_PX &&
        marker.height <= box.height + FIT_TOLERANCE_PX
    return if (fitsMarker) RegionFit.Marker else RegionFit.Arrow
}

/**
 * Computes the closed circular-arc loops forming the exact boundary of a Venn region [mask].
 * For mask `0` (outside every circle), callers should prepend the universe rectangle frame and
 * draw with `PathFillType.EvenOdd`.
 */
fun regionBorderLoops(layout: VennLayout, mask: Int): List<List<VennArc>> {
    val radius = layout.radius.toDouble()
    val circles = layout.circles
    val remaining = ArrayList<VennArc>()

    circles.forEachIndexed { i, c ->
        fun at(angle: Double): CanvasPoint = CanvasPoint(
            x = (c.x + radius * cos(angle)).toFloat(),
            y = (c.y + radius * sin(angle)).toFloat(),
        )

        val crossings = mutableListOf<Double>()
        circles.forEachIndexed { j, other ->
            if (j != i) {
                val dx = (other.x - c.x).toDouble()
                val dy = (other.y - c.y).toDouble()
                val dist = hypot(dx, dy)
                val ratio = (dist / (2.0 * radius)).coerceIn(-1.0, 1.0)
                val towards = atan2(dy, dx)
                val spread = acos(ratio)
                crossings.add(towards - spread)
                crossings.add(towards + spread)
            }
        }
        val rawAngles = if (crossings.isNotEmpty()) crossings else listOf(0.0, PI)
        val angles = rawAngles
            .map { a -> ((a % (2.0 * PI)) + 2.0 * PI) % (2.0 * PI) }
            .sorted()

        angles.forEachIndexed { k, start ->
            val end = if (k + 1 < angles.size) angles[k + 1] else angles[0] + 2.0 * PI
            val mid = at((start + end) / 2.0)
            val borders = circles.indices.all { j ->
                if (j == i) {
                    true
                } else {
                    val other = circles[j]
                    val inside = hypot((mid.x - other.x).toDouble(), (mid.y - other.y).toDouble()) < radius
                    inside == ((mask and (1 shl j)) != 0)
                }
            }
            if (!borders) return@forEachIndexed
            val deltaDeg = Math.toDegrees(end - start).toFloat()
            if ((mask and (1 shl i)) != 0) {
                remaining.add(
                    VennArc(
                        center = c,
                        radius = layout.radius,
                        from = at(start),
                        to = at(end),
                        startAngleDeg = Math.toDegrees(start).toFloat(),
                        sweepAngleDeg = deltaDeg,
                    ),
                )
            } else {
                remaining.add(
                    VennArc(
                        center = c,
                        radius = layout.radius,
                        from = at(end),
                        to = at(start),
                        startAngleDeg = Math.toDegrees(end).toFloat(),
                        sweepAngleDeg = -deltaDeg,
                    ),
                )
            }
        }
    }

    val loops = mutableListOf<List<VennArc>>()
    while (remaining.isNotEmpty()) {
        val loop = mutableListOf<VennArc>()
        var current: VennArc? = remaining.removeAt(0)
        while (current != null) {
            loop.add(current)
            val target = current.to
            val nextIdx = remaining.indexOfFirst { cand ->
                hypot((cand.from.x - target.x).toDouble(), (cand.from.y - target.y).toDouble()) < 1e-3
            }
            current = if (nextIdx >= 0) remaining.removeAt(nextIdx) else null
        }
        loops.add(loop)
    }
    return loops
}
