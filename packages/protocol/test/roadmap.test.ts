import { describe, expect, it } from "vitest";
import {
  COURSE_KINDS,
  CourseKind,
  CreateCourseDirect,
  CreateMemoryInput,
  CreateRoadmapDirect,
  CreateRoadmapInput,
  PLACEMENT_DEPTHS,
  PatchRoadmapNode,
  PlacementDepth,
  ROADMAP_MAX_NODES,
  ROADMAP_MIN_NODES,
  RoadmapAssertion,
  RoadmapDerivedStatus,
  RoadmapPlacementSummary,
  RoadmapView,
  StartRoadmap,
} from "../src/index.js";

const makeNode = (i: number) => ({
  nodeKey: `node-${i}`,
  title: `Course Slice ${i}`,
  goal: `Learn focused topic ${i}`,
  suggestedKind: (i % 2 === 0 ? "project" : "lessons") as "lessons" | "project",
  conceptKeys: [`concept ${i}`],
});

const validSummary = {
  background: "Comfortable with Python scripting; new to C and OS internals.",
  targetDepth: "Working proficiency with systems fundamentals",
  preferredLanguage: "C",
};

describe("roadmap protocol schemas", () => {
  it("adds inherit to PlacementDepth without adding roadmap to CourseKind", () => {
    expect(PLACEMENT_DEPTHS).toContain("inherit");
    expect(PlacementDepth.parse("inherit")).toBe("inherit");
    expect(COURSE_KINDS).toEqual(["lessons", "project"]);
    expect(CourseKind.safeParse("roadmap").success).toBe(false);
  });

  it("validates StartRoadmap and rejects inherit or empty goals", () => {
    expect(StartRoadmap.parse({ goal: "Systems programming" })).toEqual({ goal: "Systems programming" });
    expect(StartRoadmap.parse({ goal: "Systems programming", placementDepth: "thorough" })).toEqual({
      goal: "Systems programming",
      placementDepth: "thorough",
    });
    expect(StartRoadmap.safeParse({ goal: "   " }).success).toBe(false);
    expect(StartRoadmap.safeParse({ goal: "Systems", placementDepth: "inherit" }).success).toBe(false);
    expect(StartRoadmap.safeParse({}).success).toBe(false);
  });

  it("validates CreateRoadmapInput bounds and rejects empty objects", () => {
    expect(CreateRoadmapInput.safeParse({}).success).toBe(false);

    const fourNodes = Array.from({ length: ROADMAP_MIN_NODES }, (_, i) => makeNode(i + 1));
    const parsed = CreateRoadmapInput.parse({
      title: "Systems Programming",
      placementSummary: validSummary,
      nodes: fourNodes,
      edges: [{ fromNodeKey: "node-1", toNodeKey: "node-2" }],
    });
    expect(parsed.nodes).toHaveLength(4);
    expect(parsed.title).toBe("Systems Programming");

    // Too few nodes (3) and too many nodes (16) are rejected.
    expect(
      CreateRoadmapInput.safeParse({
        placementSummary: validSummary,
        nodes: Array.from({ length: ROADMAP_MIN_NODES - 1 }, (_, i) => makeNode(i + 1)),
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      CreateRoadmapInput.safeParse({
        placementSummary: validSummary,
        nodes: Array.from({ length: ROADMAP_MAX_NODES + 1 }, (_, i) => makeNode(i + 1)),
        edges: [],
      }).success,
    ).toBe(false);

    // Invalid nodeKey slug rejected.
    expect(
      CreateRoadmapInput.safeParse({
        placementSummary: validSummary,
        nodes: [{ ...makeNode(1), nodeKey: "Bad Key!" }, makeNode(2), makeNode(3), makeNode(4)],
        edges: [],
      }).success,
    ).toBe(false);

    // Overlong title falls back to undefined rather than failing roadmap creation.
    const longTitle = CreateRoadmapInput.parse({
      title: "x".repeat(120),
      placementSummary: validSummary,
      nodes: fourNodes,
      edges: [],
    });
    expect(longTitle.title).toBeUndefined();
  });

  it("validates RoadmapAssertion, RoadmapDerivedStatus, RoadmapPlacementSummary, and PatchRoadmapNode", () => {
    expect(RoadmapAssertion.parse("skipped")).toBe("skipped");
    expect(RoadmapAssertion.parse("known")).toBe("known");
    expect(RoadmapAssertion.parse(null)).toBeNull();
    expect(RoadmapAssertion.safeParse("done").success).toBe(false);

    expect(RoadmapDerivedStatus.parse("not_started")).toBe("not_started");
    expect(RoadmapDerivedStatus.parse("in_progress")).toBe("in_progress");
    expect(RoadmapDerivedStatus.parse("done")).toBe("done");
    expect(RoadmapDerivedStatus.safeParse("known").success).toBe(false);

    const summary = RoadmapPlacementSummary.parse({ ...validSummary, date: "2026-12-05T00:00:00.000Z" });
    expect(summary.date).toBe("2026-12-05T00:00:00.000Z");
    expect(RoadmapPlacementSummary.safeParse({ ...validSummary, date: "not-a-date" }).success).toBe(false);

    expect(PatchRoadmapNode.safeParse({}).success).toBe(false);
    expect(PatchRoadmapNode.parse({ assertion: "known" })).toEqual({ assertion: "known" });
    expect(PatchRoadmapNode.parse({ assertion: null })).toEqual({ assertion: null });
    expect(PatchRoadmapNode.parse({ courseId: "course-1" })).toEqual({ courseId: "course-1" });
    expect(PatchRoadmapNode.parse({ courseId: null })).toEqual({ courseId: null });
  });

  it("validates RoadmapView strictly", () => {
    const view = RoadmapView.parse({
      id: "r1",
      sessionId: "s1",
      title: "Systems Programming",
      goal: "Learn systems programming",
      status: "active",
      placementDepth: "quick",
      placementSummary: { ...validSummary, date: "2026-12-05T00:00:00.000Z" },
      placementCompletedAt: "2026-12-05T00:00:00.000Z",
      activeVersion: 1,
      interviewMessageId: "m1",
      change: null,
      nodes: [
        {
          id: "n1",
          nodeKey: "c-memory",
          title: "Pointers & memory in C",
          goal: "Master pointers and manual memory management",
          suggestedKind: "lessons",
          conceptKeys: ["pointers"],
          conceptState: {
            pointers: { status: "practicing", attempts: 1, correct: 1, incorrect: 0, unsure: 0, modelJudged: 0, modelApproved: 0 },
          },
          assertion: null,
          status: "not_started",
          course: null,
        },
      ],
      edges: [],
      createdAt: "2026-12-05T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
    });
    expect(view.nodes[0]?.conceptState.pointers?.status).toBe("practicing");
  });

  it("rejects empty objects for direct authoring schemas (ADR-006, ADR-021)", () => {
    expect(CreateCourseDirect.safeParse({}).success).toBe(false);
    expect(CreateRoadmapDirect.safeParse({}).success).toBe(false);
    expect(CreateMemoryInput.safeParse({}).success).toBe(false);
    expect(CreateMemoryInput.safeParse({ kind: "misconception", text: "Missing concept" }).success).toBe(false);
    expect(CreateMemoryInput.safeParse({ kind: "goal", text: "Learn Rust", authoredBy: "hermes\x1b[31m" }).success).toBe(false);
    expect(CreateMemoryInput.parse({ kind: "known", text: "Uses Rust daily", concept: "ownership", authoredBy: "hermes" }).authoredBy).toBe("hermes");
  });
});
