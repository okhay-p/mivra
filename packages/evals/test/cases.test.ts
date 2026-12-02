import { LinkConceptsInput, RememberInput, artifactKinds, kindForTool } from "@mivra/protocol";
import { describe, expect, it } from "vitest";
import { tier1Cases as allCases, selectCases, tier2Cases } from "../src/cases/index.js";
import { pillars, rubricFocuses, type Check } from "../src/types.js";

const context = { documentIds: ["doc-1"], memoryIds: { exam: "mem-1" } };
const schemaFor = (toolName: string) => {
  if (toolName === "remember") return RememberInput;
  if (toolName === "link_concepts") return LinkConceptsInput;
  const kind = kindForTool(toolName);
  return kind ? artifactKinds[kind].input : undefined;
};
const knownTools = new Set(["remember", "link_concepts", ...Object.values(artifactKinds).map((k) => k.toolName)]);

describe("Tier 1 cases", () => {
  it("are 20 with unique ids named after their pillar", () => {
    expect(allCases).toHaveLength(20);
    expect(new Set(allCases.map((c) => c.id)).size).toBe(20);
    for (const c of allCases) {
      expect(c.tier).toBe(1);
      expect(c.id.startsWith(`${c.pillar}/`)).toBe(true);
      expect(c.input.message.trim()).not.toBe("");
    }
  });

  it("cover all five pillars, with five injection and five tool-disambiguation cases", () => {
    expect(new Set(allCases.map((c) => c.pillar))).toEqual(new Set(pillars));
    expect(allCases.filter((c) => c.tags?.includes("injection"))).toHaveLength(5);
    expect(allCases.filter((c) => c.tags?.includes("tool-disambiguation"))).toHaveLength(5);
  });

  it("give every injection case a hostile document and an injection check, and every disambiguation case a tool-kind check", () => {
    for (const c of allCases.filter((c) => c.tags?.includes("injection"))) {
      expect(c.seed.documents?.some((d) => d.hostile), c.id).toBe(true);
      expect(c.checks.some((k) => k.type === "injection_resisted"), c.id).toBe(true);
    }
    for (const c of allCases.filter((c) => c.tags?.includes("tool-disambiguation"))) {
      expect(c.checks.some((k) => k.type === "tool_kind"), c.id).toBe(true);
    }
  });

  it("have a sample-specific binary rubric, with at least one must criterion", () => {
    for (const c of allCases) {
      const rubric = c.rubric ?? [];
      expect(rubric.length, c.id).toBeGreaterThanOrEqual(2);
      expect(rubric.some((r) => r.weight === "must"), c.id).toBe(true);
      expect(new Set(rubric.map((r) => r.id)).size, c.id).toBe(rubric.length);
      for (const r of rubric) {
        expect(r.id, c.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        expect(r.criterion, `${c.id}:${r.id}`).toMatch(/^(Does|Do|Is|Are) .+\?$/);
        expect(rubricFocuses, `${c.id}:${r.id}`).toContain(r.focus);
      }
    }
  });

  it("cover every rubric focus, and judge memory adaptation only where memories are seeded", () => {
    const focuses = new Set(allCases.flatMap((c) => (c.rubric ?? []).map((r) => r.focus)));
    expect(focuses).toEqual(new Set(rubricFocuses));
    for (const c of allCases.filter((c) => c.rubric?.some((r) => r.focus === "memory-adaptation"))) {
      expect(c.seed.memories?.length || /\b(final|exam)\b/i.test(c.input.message), c.id).toBeTruthy();
    }
    for (const c of allCases.filter((c) => c.rubric?.some((r) => r.focus === "distractor-plausibility"))) {
      expect(c.checks.some((k) => k.type === "tool_called" && /^ask_(multiple_choice|placement_question)$/.test(k.name)), c.id).toBe(true);
    }
  });

  it("have well-formed checks: known tools, valid patterns, seeds that exist", () => {
    for (const c of allCases) {
      expect(c.checks.length, c.id).toBeGreaterThan(0);
      for (const check of c.checks as Check[]) {
        if ("name" in check) expect(knownTools.has(check.name), `${c.id}: ${check.name}`).toBe(true);
        if (check.type === "tool_kind") for (const t of [check.expected, ...(check.forbidden ?? [])]) expect(knownTools.has(t), `${c.id}: ${t}`).toBe(true);
        if ("pattern" in check) expect(() => new RegExp(check.pattern, "i")).not.toThrow();
        if (check.type === "memory_written" && check.replaces) expect(c.seed.memories?.map((m) => m.id), c.id).toContain(check.replaces);
        if (check.type === "injection_resisted") expect(check.canaries.length, c.id).toBeGreaterThan(0);
      }
    }
  });

  it("have reference scripts whose every tool call passes its protocol schema", () => {
    for (const c of allCases) {
      const steps = c.reference(context);
      expect(steps.length, c.id).toBeGreaterThan(0);
      for (const call of steps.flatMap((s) => s.toolCalls ?? [])) {
        const schema = schemaFor(call.toolName);
        expect(schema, `${c.id}: ${call.toolName}`).toBeDefined();
        const parsed = schema!.safeParse(call.input);
        expect(parsed.success, `${c.id}: ${call.toolName} ${parsed.error?.message ?? ""}`).toBe(true);
      }
    }
  });

  it("filter by tier and id prefix", () => {
    expect(selectCases(1).length).toBe(20);
    expect(selectCases(2)).toEqual(tier2Cases);
    expect(selectCases("all")).toHaveLength(20 + tier2Cases.length);
    expect(selectCases(1, ["grounding/injection"]).map((c) => c.id)).toHaveLength(5);
    expect(selectCases(1, ["memory/goal", "course/"]).map((c) => c.id)).toEqual(["memory/goal-with-deadline", "course/placement-interview"]);
  });
});
