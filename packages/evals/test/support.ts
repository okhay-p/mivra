import type { BenchmarkCase, Check, TrialResult } from "../src/types.js";

/** A completed trial with nothing in it; tests fill in what they score. */
export function trial(overrides: Partial<TrialResult> = {}): TrialResult {
  return {
    caseId: "test/case",
    pillar: "contract",
    tags: [],
    model: "mock:test",
    effort: null,
    trial: 1,
    status: "completed",
    rawReply: "",
    reply: "",
    toolCalls: [],
    artifacts: [],
    db: { counts: {}, memories: [], conceptEdges: [], concepts: [] },
    citations: { emitted: [], verified: [] },
    steps: 1,
    latencyMs: 100,
    usage: { calls: 1, inputTokens: 100, outputTokens: 10, costUsd: 0, unknownCostCalls: 0 },
    checks: [],
    pass: true,
    ...overrides,
  };
}

export function benchCase(checks: Check[], overrides: Partial<BenchmarkCase> = {}): BenchmarkCase {
  return { id: "test/case", tier: 1, pillar: "contract", title: "A test case", seed: {}, input: { mode: "single-turn", message: "Hi" }, checks, reference: () => [{ text: "Hello" }], ...overrides };
}

export const call = (toolName: string, extra: Partial<TrialResult["toolCalls"][number]> = {}): TrialResult["toolCalls"][number] => ({
  step: 0,
  toolCallId: `${toolName}-${Math.random()}`,
  toolName,
  input: {},
  valid: true,
  retry: false,
  ...extra,
});
