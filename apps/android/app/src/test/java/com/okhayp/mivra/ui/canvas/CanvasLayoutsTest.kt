package com.okhayp.mivra.ui.canvas

import androidx.compose.ui.geometry.Offset
import com.okhayp.mivra.protocol.CompositionConnection
import com.okhayp.mivra.protocol.CompositionEntity
import com.okhayp.mivra.protocol.CompositionEntityState
import com.okhayp.mivra.protocol.CompositionGroup
import com.okhayp.mivra.protocol.CompositionPlacement
import com.okhayp.mivra.protocol.CompositionProperty
import com.okhayp.mivra.protocol.CompositionSpec
import com.okhayp.mivra.protocol.CompositionStep
import com.okhayp.mivra.protocol.GraphEdge
import com.okhayp.mivra.protocol.GraphEdgeState
import com.okhayp.mivra.protocol.GraphNode
import com.okhayp.mivra.protocol.GraphNodeState
import com.okhayp.mivra.protocol.GraphSpec
import com.okhayp.mivra.protocol.GraphStep
import com.okhayp.mivra.protocol.SetDiagramHighlight
import com.okhayp.mivra.protocol.SetDiagramRegion
import com.okhayp.mivra.protocol.SetDiagramSet
import com.okhayp.mivra.protocol.SetDiagramSpec
import com.okhayp.mivra.protocol.SetDiagramStep
import com.okhayp.mivra.ui.artifacts.applyCompositionTransformStep
import com.okhayp.mivra.ui.artifacts.settleCompositionTransformOnGestureEnd
import com.okhayp.mivra.ui.artifacts.shouldConsumeCompositionStageGesture
import com.okhayp.mivra.ui.markdown.MarkdownBlock
import com.okhayp.mivra.ui.markdown.MarkdownInline
import com.okhayp.mivra.ui.markdown.MarkdownParser
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CanvasLayoutsTest {

    // -----------------------------------------------------------------------
    // GraphLayout
    // -----------------------------------------------------------------------

    @Test
    fun `graphTreeShape detects valid directed BST and rejects cycles`() {
        val bst = GraphSpec(
            title = "BST",
            directed = true,
            kind = "tree",
            nodes = listOf(GraphNode("5"), GraphNode("3"), GraphNode("8")),
            edges = listOf(
                GraphEdge("5", "3", side = "left"),
                GraphEdge("5", "8", side = "right"),
            ),
        )
        val shape = graphTreeShape(bst)
        assertNotNull(shape)
        assertEquals("5", shape!!.root)
        assertEquals(listOf("3", "8"), shape.children["5"])

        val cyclic = bst.copy(edges = bst.edges + GraphEdge("8", "5"))
        assertNull(graphTreeShape(cyclic))
    }

    @Test
    fun `layoutGraph orders BST left child left of root and right child right of root`() {
        val bst = GraphSpec(
            title = "BST",
            directed = true,
            kind = "tree",
            nodes = listOf(GraphNode("5"), GraphNode("3"), GraphNode("8"), GraphNode("1")),
            edges = listOf(
                GraphEdge("5", "3", side = "left"),
                GraphEdge("5", "8", side = "right"),
                GraphEdge("3", "1", side = "left"),
            ),
        )
        val layout = layoutGraph(bst)
        assertEquals(GraphLayoutMode.Tree, layout.mode)
        val byId = layout.nodes.associateBy { it.id }
        assertTrue(byId["1"]!!.x < byId["3"]!!.x)
        assertTrue(byId["3"]!!.x < byId["5"]!!.x)
        assertTrue(byId["5"]!!.x < byId["8"]!!.x)
        assertTrue(byId["5"]!!.y < byId["3"]!!.y)
        assertTrue(byId["3"]!!.y < byId["1"]!!.y)
        assertTrue(layout.edges.all { it.arrow != null && it.arrow.size == 3 })
    }

    @Test
    fun `layoutGraph is deterministic for general graphs with parallel edges and self-loops`() {
        val spec = GraphSpec(
            title = "State machine",
            directed = true,
            nodes = listOf(GraphNode("A"), GraphNode("B"), GraphNode("C")),
            edges = listOf(
                GraphEdge("A", "B", label = "go"),
                GraphEdge("B", "A", label = "back"),
                GraphEdge("A", "A", label = "stay"),
                GraphEdge("B", "C", weight = 4.0),
            ),
            steps = listOf(
                GraphStep(
                    explanation = "Visit A",
                    nodeStates = listOf(GraphNodeState("A", "active")),
                    edgeStates = listOf(GraphEdgeState("A", "B", tone = "done")),
                ),
            ),
        )
        val first = layoutGraph(spec)
        val second = layoutGraph(spec)
        assertEquals(GraphLayoutMode.General, first.mode)
        assertEquals(first, second)
        assertEquals(3, first.nodes.size)
        assertEquals(4, first.edges.size)

        val stepState = graphStateAt(spec, 0)
        assertEquals("active", stepState.nodeTones["A"])
        assertEquals("done", stepState.edgeTones[0])
        assertEquals("4", formatGraphEdgeText(spec.edges[3]))
    }

    // -----------------------------------------------------------------------
    // SetDiagramGeometry
    // -----------------------------------------------------------------------

    @Test
    fun `VENN_LAYOUTS slots sit inside their own regions and border loops are non-empty`() {
        for (setCount in 1..3) {
            val layout = VENN_LAYOUTS[setCount]!!
            for (mask in regionMasks(setCount)) {
                val slot = layout.slots[mask]!!
                assertTrue(
                    "Slot for setCount=$setCount mask=$mask should lie inside its region",
                    isInRegion(layout, mask, CanvasPoint(slot.x, slot.y)),
                )
                val loops = regionBorderLoops(layout, mask)
                assertTrue("Expected non-empty border loops for setCount=$setCount mask=$mask", loops.isNotEmpty())
                assertTrue(loops.all { it.isNotEmpty() })
            }
        }
    }

    @Test
    fun `setDiagramStateAt resolves highlights by region mask`() {
        val spec = SetDiagramSpec(
            title = "Intersection",
            sets = listOf(SetDiagramSet("A", "Set A"), SetDiagramSet("B", "Set B")),
            universe = "U",
            regions = listOf(
                SetDiagramRegion(inside = listOf("A", "B"), elements = listOf(JsonPrimitive(2))),
            ),
            steps = listOf(
                SetDiagramStep(
                    explanation = "Highlight intersection",
                    highlights = listOf(SetDiagramHighlight(inside = listOf("A", "B"), tone = "done")),
                ),
            ),
        )
        assertEquals(0b11, regionMask(spec, listOf("A", "B")))
        val state = setDiagramStateAt(spec, 0)
        assertEquals("done", state.tones[0b11])
        assertEquals("Highlight intersection", state.explanation)
        assertEquals(RegionFit.Contents, chooseRegionFit(CanvasSize(80f, 40f), CanvasSize(60f, 20f), CanvasSize(20f, 16f)))
        assertEquals(RegionFit.Marker, chooseRegionFit(CanvasSize(40f, 20f), CanvasSize(60f, 20f), CanvasSize(20f, 16f)))
        assertEquals(RegionFit.Arrow, chooseRegionFit(CanvasSize(10f, 10f), CanvasSize(60f, 20f), CanvasSize(20f, 16f)))
    }

    // -----------------------------------------------------------------------
    // CompositionGeometry
    // -----------------------------------------------------------------------

    @Test
    fun `resolveCompositionStep and compositionChanges track moves, property edits, and connections`() {
        val spec = CompositionSpec(
            title = "Aliasing",
            groups = listOf(
                CompositionGroup("stack", "Stack", ordered = true),
                CompositionGroup("heap", "Heap", ordered = false),
            ),
            entities = listOf(
                CompositionEntity("a", "var a", listOf(CompositionProperty("val", JsonPrimitive(1)))),
                CompositionEntity("obj", "List", listOf(CompositionProperty("len", JsonPrimitive(2)))),
            ),
            connections = listOf(
                CompositionConnection("c1", from = "a", to = "obj", label = "ref"),
            ),
            steps = listOf(
                CompositionStep(
                    explanation = "Initial state",
                    placements = listOf(
                        CompositionPlacement("stack", listOf("a")),
                        CompositionPlacement("heap", listOf("obj")),
                    ),
                    hidden = emptyList(),
                    connections = emptyList(),
                ),
                CompositionStep(
                    explanation = "Connect and mutate",
                    placements = listOf(
                        CompositionPlacement("stack", listOf("a")),
                        CompositionPlacement("heap", listOf("obj")),
                    ),
                    hidden = emptyList(),
                    connections = listOf("c1"),
                    state = listOf(
                        CompositionEntityState("obj", listOf(CompositionProperty("len", JsonPrimitive(3)))),
                    ),
                ),
            ),
        )

        val step0Changes = compositionChanges(spec, 0)
        assertTrue(step0Changes.any { it.type == "initial" && it.text.contains("Stack holds var a") })

        val step1 = resolveCompositionStep(spec, 1)
        assertEquals(1, step1.connections.size)
        val step1Changes = compositionChanges(spec, 1)
        assertTrue(step1Changes.any { it.type == "property_changed" && it.text.contains("from 2 to 3") })
        assertTrue(step1Changes.any { it.type == "connection_added" && it.text.contains("var a \u2192 List (ref)") })
    }

    @Test
    fun `routeConnectors routes side-by-side and skips narrow viewports`() {
        val cards = mapOf(
            "a" to CanvasBox(10f, 30f, 180f, 60f),
            "b" to CanvasBox(260f, 30f, 180f, 60f),
        )
        val requests = listOf(ConnectorRequest("c1", from = "a", to = "b"))

        val narrow = routeConnectors(300f, 200f, cards, emptyList(), requests)
        assertTrue(narrow.narrow)
        assertTrue(narrow.connectors.isEmpty())

        val wide = routeConnectors(500f, 200f, cards, emptyList(), requests)
        assertFalse(wide.narrow)
        assertEquals(1, wide.connectors.size)
        val conn = wide.connectors.first()
        assertEquals("c1", conn.id)
        assertEquals(3, conn.arrow.size)
        assertEquals(4, conn.points.size)
    }

    // -----------------------------------------------------------------------
    // RoadmapLayout
    // -----------------------------------------------------------------------

    @Test
    fun `roadmapTiers places prerequisites above dependents and handles cycles safely`() {
        val nodes = listOf("intro", "memory", "threads", "shell")
        val edges = listOf(
            RoadmapLayoutEdgeInput("intro", "memory"),
            RoadmapLayoutEdgeInput("intro", "threads"),
            RoadmapLayoutEdgeInput("memory", "shell"),
            RoadmapLayoutEdgeInput("threads", "shell"),
            RoadmapLayoutEdgeInput("intro", "intro"), // self-loop ignored
            RoadmapLayoutEdgeInput("unknown", "intro"), // unknown ignored
        )
        val tiers = roadmapTiers(nodes, edges) { it }
        assertEquals(listOf(listOf("intro"), listOf("memory", "threads"), listOf("shell")), tiers)

        val prereqs = prerequisitesByNode(nodes, edges) { it }
        assertEquals(listOf("memory", "threads"), prereqs["shell"])

        val dag = layoutRoadmapDag(nodes, edges, keyOf = { it })
        assertEquals(4, dag.nodes.size)
        assertEquals(4, dag.edges.size)
        val byKey = dag.nodes.associateBy { it.nodeKey }
        assertTrue(byKey["intro"]!!.y < byKey["memory"]!!.y)
        assertTrue(byKey["memory"]!!.y < byKey["shell"]!!.y)

        // Cycle fallback: no nodes dropped
        val cyclicTiers = roadmapTiers(
            listOf("x", "y"),
            listOf(RoadmapLayoutEdgeInput("x", "y"), RoadmapLayoutEdgeInput("y", "x")),
        ) { it }
        assertEquals(1, cyclicTiers.size)
        assertEquals(listOf("x", "y"), cyclicTiers.first())
    }

    // -----------------------------------------------------------------------
    // NotesGraphLayout
    // -----------------------------------------------------------------------

    @Test
    fun `layoutNotesGraph is deterministic and handles both small and large graphs`() {
        val smallNodes = listOf(
            NotesGraphNodeInput("n1", "note"),
            NotesGraphNodeInput("c1", "concept"),
            NotesGraphNodeInput("t1", "tag"),
            NotesGraphNodeInput("g1", "ghost"),
        )
        val smallEdges = listOf(
            NotesGraphEdgeInput("n1", "c1"),
            NotesGraphEdgeInput("t1", "n1"),
            NotesGraphEdgeInput("n1", "g1"),
            NotesGraphEdgeInput("n1", "n1"), // ignored self-loop
        )
        val a = layoutNotesGraph(smallNodes, smallEdges)
        val b = layoutNotesGraph(smallNodes, smallEdges)
        assertEquals(a, b)
        assertEquals(4, a.nodes.size)
        assertEquals(3, a.edges.size)
        assertTrue(a.width >= 200f && a.height >= 160f)

        // Large graph exercises spatial grid repulsion path (>120 nodes)
        val largeNodes = List(140) { i -> NotesGraphNodeInput("n$i", if (i % 4 == 0) "concept" else "note") }
        val largeEdges = List(139) { i -> NotesGraphEdgeInput("n$i", "n${i + 1}") }
        val largeLayout = layoutNotesGraph(largeNodes, largeEdges)
        assertEquals(140, largeLayout.nodes.size)
        assertTrue(largeLayout.nodes.all { it.x.isFinite() && it.y.isFinite() })
    }

    // -----------------------------------------------------------------------
    // World-space text scaling & zoomed connector invariance (Review fixes #4 & #5)
    // -----------------------------------------------------------------------

    @Test
    fun `worldPxToSp measures to identical world pixels at mdpi, xxhdpi, and scaled fonts`() {
        val cases = listOf(
            Triple(12f, 1f, 1f), // mdpi
            Triple(12f, 3f, 1f), // xxhdpi
            Triple(12f, 3f, 1.3f), // xxhdpi + large accessibility font
            Triple(13f, 2f, 1.15f), // xhdpi
        )
        for ((worldPx, density, fontScale) in cases) {
            val sp = worldPxToSp(worldPx, density = density, fontScale = fontScale)
            val measuredPx = sp.value * density * fontScale
            assertEquals(worldPx, measuredPx, 0.01f)
        }
    }

    @Test
    fun `routeConnectors produces consistent two-group layout at 1x and 2x stage scales`() {
        val cards1x = mapOf(
            "left" to CanvasBox(10f, 40f, 190f, 70f),
            "right" to CanvasBox(280f, 40f, 190f, 70f),
        )
        val requests = listOf(ConnectorRequest("c1", from = "left", to = "right"))
        val layout1x = routeConnectors(500f, 200f, cards1x, emptyList(), requests)
        assertEquals(1, layout1x.connectors.size)

        // Stage-local coordinates remain untransformed regardless of outer 2x graphicsLayer zoom,
        // and even when boxes are scaled uniformly by 2x, routing still connects the facing edges.
        val cards2x = cards1x.mapValues { (_, b) ->
            CanvasBox(b.x * 2f, b.y * 2f, b.width * 2f, b.height * 2f)
        }
        val layout2x = routeConnectors(1000f, 400f, cards2x, emptyList(), requests)
        assertEquals(1, layout2x.connectors.size)
        val c1 = layout1x.connectors.first()
        val c2 = layout2x.connectors.first()
        assertEquals(c1.points.first().x * 2f, c2.points.first().x, 0.5f)
        assertEquals(c1.points.last().x * 2f, c2.points.last().x, 0.5f)
    }

    @Test
    fun `parseCanvasLabelSegments extracts inline TeX formulas and respects escaped dollars`() {
        assertEquals(
            listOf(CanvasLabelSegment.Math("\\alpha")),
            parseCanvasLabelSegments("\$\\alpha\$"),
        )
        assertEquals(
            listOf(
                CanvasLabelSegment.Text("Cost: "),
                CanvasLabelSegment.Math("O(n \\log n)"),
            ),
            parseCanvasLabelSegments("Cost: \$O(n \\log n)\$"),
        )
        assertEquals(
            listOf(CanvasLabelSegment.Text("Price $5")),
            parseCanvasLabelSegments("Price \\$5"),
        )
        assertEquals(
            setOf("\\alpha", "A \\cap B"),
            extractUniqueMathExpressions(listOf("\$\\alpha\$", "In \$A \\cap B\$", "plain")),
        )
    }

    @Test
    fun mathFitScaleFallsBackToMarkerWhenDenseSlotWouldOverflow() {
        // 160-unit formula in a 53-unit Venn intersection slot requires scale 0.331 < 0.35.
        val denseWithFallback = computeMathFitScale(
            totalW = 160f,
            totalH = 18f,
            maxWidth = 53f,
            maxHeight = 24f,
            hasOverflowFallback = true,
        )
        assertNull(denseWithFallback)

        // Without an overflow fallback, scale shrinks below 0.35 so drawn width never overflows maxWidth.
        val denseNoFallback = computeMathFitScale(
            totalW = 160f,
            totalH = 18f,
            maxWidth = 53f,
            maxHeight = 24f,
            hasOverflowFallback = false,
        )
        assertTrue(denseNoFallback != null && denseNoFallback * 160f <= 53.01f)

        // Moderate formula fitting above 0.35 keeps its computed scale.
        val moderate = computeMathFitScale(
            totalW = 80f,
            totalH = 18f,
            maxWidth = 53f,
            maxHeight = 24f,
            hasOverflowFallback = true,
        )
        assertTrue(moderate != null && moderate >= MIN_READABLE_MATH_SCALE && moderate * 80f <= 53.01f)

        // Extremely wide formula (>10x slot width) without fallback still fits within maxWidth.
        val extreme = computeMathFitScale(
            totalW = 1000f,
            totalH = 18f,
            maxWidth = 50f,
            maxHeight = 24f,
            hasOverflowFallback = false,
        )
        assertTrue(extreme != null && extreme * 1000f <= 50.01f)
    }

    @Test
    fun compositionMathLabelsParseInlineMathAndStageGesturePreservesVerticalScroll() {
        val spec = CompositionSpec(
            title = "Math Composition",
            groups = listOf(
                CompositionGroup(id = "g1", label = "Inputs \$X\$", ordered = false),
                CompositionGroup(id = "g2", label = "Outputs \$Y\$", ordered = false),
            ),
            entities = listOf(
                CompositionEntity(id = "e1", label = "\$x_1\$", properties = emptyList()),
                CompositionEntity(id = "e2", label = "\$y_1\$", properties = emptyList()),
            ),
            connections = listOf(
                CompositionConnection(id = "c1", from = "e1", to = "e2", label = "\$f(x_1)\$"),
            ),
            steps = listOf(
                CompositionStep(
                    explanation = "Map \$x_1\$ to \$y_1\$",
                    placements = listOf(
                        CompositionPlacement(groupId = "g1", entityIds = listOf("e1")),
                        CompositionPlacement(groupId = "g2", entityIds = listOf("e2")),
                    ),
                    hidden = emptyList(),
                    connections = listOf("c1"),
                ),
            ),
        )
        val resolved = resolveCompositionStep(spec, 0)
        val groupLabel = resolved.groups.first().label
        val entityLabel = resolved.groups.first().entities.first().label
        val ref = resolved.groups.first().entities.first().references.single()
        val refChip = "${ref.label} \u2192 ${ref.toLabel}"

        fun hasInlineMath(markdown: String, expectedTex: String): Boolean =
            MarkdownParser.parse(markdown)
                .filterIsInstance<MarkdownBlock.Paragraph>()
                .flatMap { it.inlines }
                .filterIsInstance<MarkdownInline.InlineMath>()
                .any { it.tex == expectedTex }

        assertTrue(hasInlineMath(groupLabel, "X"))
        assertTrue(hasInlineMath(entityLabel, "x_1"))
        assertTrue(hasInlineMath(refChip, "f(x_1)"))
        assertTrue(hasInlineMath(refChip, "y_1"))

        // Gesture arbitration: single-finger drag at default 1x scale must NOT be consumed.
        assertFalse(shouldConsumeCompositionStageGesture(pointerCount = 1, currentScale = 1f, currentOffset = Offset.Zero))
        // Two-finger pinch at default 1x scale MUST be consumed.
        assertTrue(shouldConsumeCompositionStageGesture(pointerCount = 2, currentScale = 1f, currentOffset = Offset.Zero))
        // Single-finger pan while zoomed or translated MUST be consumed.
        assertTrue(shouldConsumeCompositionStageGesture(pointerCount = 1, currentScale = 1.5f, currentOffset = Offset.Zero))
        assertTrue(shouldConsumeCompositionStageGesture(pointerCount = 1, currentScale = 1f, currentOffset = Offset(12f, 0f)))

        // Slow pinch: 20 consecutive 1.01x zoom deltas starting at 1x must accumulate (~1.22x)
        // instead of snapping back to 1x on every event.
        var scale = 1f
        var offset = Offset.Zero
        repeat(20) {
            val (nextScale, nextOffset) = applyCompositionTransformStep(
                scale = scale,
                offset = offset,
                zoomChange = 1.01f,
                panChange = Offset(1f, 0.5f),
            )
            scale = nextScale
            offset = nextOffset
        }
        assertTrue("Expected accumulated scale ~1.22, got $scale", scale > 1.20f)
        assertEquals(20f, offset.x, 0.01f)

        // Settling at gesture end snaps near-1x back to 1x / zero-offset, but keeps real zoom.
        val (keptScale, keptOffset) = settleCompositionTransformOnGestureEnd(scale, offset)
        assertEquals(scale, keptScale, 0.001f)
        assertEquals(offset, keptOffset)

        val (snappedScale, snappedOffset) = settleCompositionTransformOnGestureEnd(1.01f, Offset(5f, 5f))
        assertEquals(1f, snappedScale, 0.001f)
        assertEquals(Offset.Zero, snappedOffset)
    }
}
