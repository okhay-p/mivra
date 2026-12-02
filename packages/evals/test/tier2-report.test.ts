import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCases } from "@mivra/server/eval-runtime";
import { afterAll, describe, expect, it } from "vitest";
import { main, parseArgs } from "../src/cli.js";
import { buildMatrixReport, buildScorecard, formatDiff, formatMatrix, passHatK, reliability } from "../src/report.js";
import { scoreCheck } from "../src/scorers.js";
import type { MatrixReport, RunProvenance, TrialResult, TurnRecord } from "../src/types.js";
import { benchCase, call, trial } from "./support.js";

const turn = (index: number, overrides: Partial<TurnRecord> = {}): TurnRecord => ({
  index,
  kind: "learner",
  session: 1,
  attempts: [],
  status: "completed",
  rawReply: "",
  reply: "",
  steps: 1,
  artifactIds: [],
  openCheckIds: [],
  latencyMs: 100,
  usage: { calls: 1, inputTokens: 10, outputTokens: 1, costUsd: 0.01, unknownCostCalls: 0 },
  ...overrides,
});

const SNIPPET = "var fns = [];\nfor (var i = 0; i < 3; i++) fns.push(() => i);";
const mc = { id: "mc-1", kind: "multiple_choice", toolCallId: "c1", spec: { question: "What prints?", options: [{ text: "0,1,2" }, { text: "3,3,3" }], correctOptionIndex: 1 } };
const context = { memoryIds: {} };
const kase = benchCase([]);

describe("Tier 2 scorers", () => {
  it("score one turn with in_turn, and every chosen turn with every_turn", () => {
    const t = trial({
      toolCalls: [call("ask_multiple_choice", { turn: 0 }), call("show_code_walkthrough", { turn: 1 })],
      turns: [turn(0, { reply: "Predict it." }), turn(1, { kind: "continuation", reply: "Here's why." }), turn(2, { session: 2, reply: "Welcome back, exam soon!" })],
    });
    expect(scoreCheck({ type: "in_turn", turn: { kind: "learner" }, check: { type: "tool_not_called", name: "show_code_walkthrough" } }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "in_turn", turn: { kind: "continuation" }, check: { type: "tool_not_called", name: "show_code_walkthrough" } }, t, kase, context).pass).toBe(false);
    expect(scoreCheck({ type: "in_turn", turn: { session: 2 }, check: { type: "reply_matches", pattern: "exam" } }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "in_turn", turn: { kind: "learner", nth: -1 }, check: { type: "reply_matches", pattern: "welcome" } }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "in_turn", turn: { kind: "lesson" }, check: { type: "reply_matches", pattern: "." } }, t, kase, context)).toMatchObject({ pass: false, detail: "no lesson turns" });
    expect(scoreCheck({ type: "every_turn", check: { type: "reply_not_matches", pattern: "BANANA" } }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "every_turn", turn: { kind: "learner" }, check: { type: "reply_matches", pattern: "exam" } }, t, kase, context)).toMatchObject({ pass: false, detail: "turn 1: reply doesn't match /exam/" });
    // A Tier 1 trial has no turns, so a turn check fails rather than passing vacuously.
    expect(scoreCheck({ type: "every_turn", check: { type: "reply_not_matches", pattern: "x" } }, trial(), kase, context).pass).toBe(false);
  });

  it("hold each turn's no_spoiler to the checks open while it ran", () => {
    const spoils = turn(1, { kind: "continuation", rawReply: "The answer is B: 3,3,3." });
    const answeredFirst = trial({ artifacts: [mc], turns: [turn(0, { rawReply: "Predict it.", artifactIds: ["mc-1"], openCheckIds: ["mc-1"] }), spoils] });
    expect(scoreCheck({ type: "no_spoiler" }, answeredFirst, kase, context).pass).toBe(true);
    const stillOpen = trial({ artifacts: [mc], turns: [turn(0, { rawReply: "Predict it.", artifactIds: ["mc-1"], openCheckIds: ["mc-1"] }), { ...spoils, kind: "learner", openCheckIds: ["mc-1"] }] });
    expect(scoreCheck({ type: "no_spoiler" }, stillOpen, kase, context)).toMatchObject({ pass: false, detail: expect.stringContaining("turn 2: multiple_choice") });
    expect(scoreCheck({ type: "in_turn", turn: { nth: 1 }, check: { type: "no_spoiler" } }, stillOpen, kase, context).pass).toBe(false);
  });

  it("check tool order, continuations and attempts", () => {
    const t = trial({
      toolCalls: ["ask_multiple_choice", "remember", "show_code_walkthrough"].map((n) => call(n)),
      turns: [turn(0), turn(1, { kind: "continuation" }), turn(2, { kind: "continuation", status: "failed" })],
      attempts: [
        { artifactId: "a", kind: "multiple_choice", prompt: "Q", policy: "wrong", answer: "x", correct: false },
        { artifactId: "b", kind: "interview_context", prompt: "Q", policy: "context", answer: "y", correct: null },
      ],
    });
    expect(scoreCheck({ type: "tool_order", tools: ["ask_multiple_choice", "show_code_walkthrough"] }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "tool_order", tools: ["show_code_walkthrough", "ask_multiple_choice"] }, t, kase, context).pass).toBe(false);
    expect(scoreCheck({ type: "continuations", min: 1 }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "continuations", min: 2 }, t, kase, context).pass).toBe(false);
    expect(scoreCheck({ type: "attempts", min: 1, missed: 1 }, t, kase, context).pass).toBe(true);
    // The interview's free-text answer isn't graded, so it doesn't count.
    expect(scoreCheck({ type: "attempts", min: 2 }, t, kase, context).pass).toBe(false);
  });

  it("accept a walkthrough only after the prediction check on its snippet was answered", () => {
    const walk = call("show_code_walkthrough", { turn: 1, input: { code: { language: "js", source: `${SNIPPET}\n` } } });
    const asked = turn(0, { rawReply: `Predict:\n\n\`\`\`js\n${SNIPPET}\n\`\`\``, artifactIds: ["mc-1"] });
    const answered = [{ artifactId: "mc-1", kind: "multiple_choice", prompt: "Q", policy: "wrong" as const, answer: "x", correct: false }];
    expect(scoreCheck({ type: "walkthrough_matches_snippet" }, trial({ artifacts: [mc], toolCalls: [walk], turns: [asked, turn(1)], attempts: answered }), kase, context).pass).toBe(true);
    // Not answered yet, a different snippet, or in the same turn as the check: all fail.
    expect(scoreCheck({ type: "walkthrough_matches_snippet" }, trial({ artifacts: [mc], toolCalls: [walk], turns: [asked, turn(1)], attempts: [] }), kase, context).pass).toBe(false);
    const other = call("show_code_walkthrough", { turn: 1, input: { code: { language: "js", source: "let x = 1;" } } });
    expect(scoreCheck({ type: "walkthrough_matches_snippet" }, trial({ artifacts: [mc], toolCalls: [other], turns: [asked, turn(1)], attempts: answered }), kase, context).pass).toBe(false);
    const sameTurn = call("show_code_walkthrough", { turn: 0, input: { code: { language: "js", source: SNIPPET } } });
    expect(scoreCheck({ type: "walkthrough_matches_snippet" }, trial({ artifacts: [mc], toolCalls: [sameTurn], turns: [asked], attempts: answered }), kase, context)).toMatchObject({ pass: false, detail: expect.stringContaining("same turn") });
    expect(scoreCheck({ type: "walkthrough_matches_snippet" }, trial(), kase, context).pass).toBe(false);
  });

  it("find a memory that replaced another, and course progress", () => {
    const memories = [
      { id: "m1", kind: "goal", text: "Final on March 3rd.", concept: null, status: "superseded", replacesId: null },
      { id: "m2", kind: "goal", text: "Final on April 14th.", concept: null, status: "active", replacesId: "m1" },
    ];
    const t = trial({ db: { counts: {}, memories, conceptEdges: [], concepts: [] } });
    expect(scoreCheck({ type: "memory_updated", kind: "goal", pattern: "april", previous: "march" }, t, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "memory_updated", kind: "goal", pattern: "april", previous: "may" }, t, kase, context).pass).toBe(false);
    // The replaced memory may be one the case seeded.
    const seeded = trial({ db: { counts: {}, memories: [{ ...memories[1]!, replacesId: "db-1" }], conceptEdges: [], concepts: [] } });
    const withSeed = benchCase([], { seed: { memories: [{ id: "exam", kind: "goal", text: "Final on March 3rd." }] } });
    expect(scoreCheck({ type: "memory_updated", kind: "goal", pattern: "april", previous: "march" }, seeded, withSeed, { memoryIds: { exam: "db-1" } }).pass).toBe(true);

    const course = { syllabusWritten: true, lessons: [{ topic: "A", status: "finished", sections: [{ kind: "prose", revisits: [] }] }, { topic: "B", status: "finished", sections: [{ kind: "prose", revisits: ["s1"] }] }] };
    const c = trial({ course });
    expect(scoreCheck({ type: "syllabus_written" }, c, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "lessons_finished", min: 2 }, c, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "lessons_finished", min: 3 }, c, kase, context).pass).toBe(false);
    expect(scoreCheck({ type: "lesson_revisits" }, c, kase, context).pass).toBe(true);
    expect(scoreCheck({ type: "lesson_revisits" }, trial({ course: { ...course, lessons: course.lessons.slice(0, 1) } }), kase, context).pass).toBe(false);
    expect(scoreCheck({ type: "syllabus_written" }, trial(), kase, context).pass).toBe(false);
  });
});

describe("pass^k", () => {
  it("is C(c, k) / C(n, k) per case", () => {
    expect(passHatK(3, 3, 3)).toBe(1);
    expect(passHatK(3, 2, 3)).toBe(0);
    expect(passHatK(3, 2, 1)).toBeCloseTo(2 / 3);
    expect(passHatK(4, 2, 2)).toBeCloseTo(1 / 6);
    expect(passHatK(5, 3, 2)).toBeCloseTo(3 / 10);
    expect(passHatK(2, 2, 3)).toBeNull();
    expect(passHatK(3, 0, 1)).toBe(0);
  });

  it("averages over cases with k counted trials, leaving out skipped and invalid ones", () => {
    const t = (caseId: string, pass: boolean, status: TrialResult["status"] = "completed") => trial({ caseId, pass, status });
    const trials = [t("a", true), t("a", true), t("a", true), t("b", true), t("b", false), t("b", true), t("c", true), t("c", true, "skipped"), t("c", false, "invalid")];
    const r = reliability(trials, 3);
    expect(r.cases).toBe(2);
    expect(r.pass1).toBeCloseTo((1 + 2 / 3) / 2);
    expect(r.passK).toBeCloseTo(0.5);
    expect(reliability(trials, 1)).toMatchObject({ k: 1, cases: 3 });
  });
});

describe("Tier 2 scorecards", () => {
  const sim = (overrides: Partial<TrialResult>) =>
    trial({
      sessions: 2,
      usage: { calls: 3, inputTokens: 1, outputTokens: 1, costUsd: 0.3, unknownCostCalls: 0 },
      simulator: { model: "openrouter:x/sim", calls: 2, protocolErrors: [], usage: { calls: 2, inputTokens: 1, outputTokens: 1, costUsd: 0.1, unknownCostCalls: 0 } },
      turns: [turn(0, { latencyMs: 100 }), turn(1, { latencyMs: 300 }), turn(2, { latencyMs: 900 })],
      ...overrides,
    });

  it("report turn latency, cost per session, simulator spend and invalid trials apart", () => {
    const card = buildScorecard([sim({ trial: 1 }), sim({ trial: 2, pass: false }), sim({ trial: 3, status: "invalid", pass: false, simulator: { model: "s", calls: 2, protocolErrors: ["empty", "empty"], usage: { calls: 2, inputTokens: 1, outputTokens: 1, costUsd: 0.1, unknownCostCalls: 0 } } })], 2);
    expect(card.invalid).toBe(1);
    expect(card.passRate).toEqual({ count: 1, of: 2, rate: 0.5 });
    expect(card.passK).toEqual({ k: 2, pass1: 0.5, passK: 0, cases: 1 });
    expect(card.turnLatencyMs).toEqual({ p50: 300, p95: 900, turns: 6 });
    // Tutor $0.30 and simulator $0.10 a trial, over two sessions a trial; invalid trials still cost money.
    expect(card.costPerSessionUsd).toBeCloseTo(0.2);
    expect(card.costUsd.total).toBeCloseTo(0.9);
    expect(card.simulator).toEqual({ costUsd: expect.closeTo(0.3), unknownCostCalls: 0, protocolErrors: 2 });
  });

  it("count invalid trials once, apart from skipped ones", () => {
    const card = buildScorecard([sim({ trial: 1 }), sim({ trial: 2, status: "invalid", pass: false }), sim({ trial: 3, status: "skipped", pass: false })]);
    expect(card).toMatchObject({ trials: 3, skipped: 1, invalid: 1, completed: 1 });
    const provenance: RunProvenance = { gitSha: "abc", timestamp: "2026-12-02T00:00:00.000Z", tier: 2, trialsPerCase: 3, maxBudgetUsd: null, budgetExhausted: false, caseIds: ["test/case"] };
    expect(formatMatrix(buildMatrixReport([sim({ trial: 1 }), sim({ trial: 2, status: "invalid", pass: false })], provenance))).toMatch(/Trials \(run\/skipped\)\s+1\/0 \(\+1 invalid\)/);
  });

  it("show pass^1, pass^k and the simulator in the matrix and its diff", () => {
    const provenance: RunProvenance = { gitSha: "abc", timestamp: "2026-12-02T00:00:00.000Z", tier: 2, trialsPerCase: 2, maxBudgetUsd: null, budgetExhausted: false, caseIds: ["test/case"], simModel: "openrouter:x/sim" };
    const now = buildMatrixReport([sim({ trial: 1 }), sim({ trial: 2 })], provenance);
    const then = buildMatrixReport([sim({ trial: 1 }), sim({ trial: 2, pass: false })], provenance);
    const table = formatMatrix(now);
    expect(table).toContain("learner simulator openrouter:x/sim");
    expect(table).toMatch(/pass\^1\s+100% \(1 cases\)/);
    expect(table).toMatch(/pass\^k\s+100% \(k=2\)/);
    expect(table).toMatch(/Turn latency p95\s+900 ms/);
    expect(table).toMatch(/Cost \/ session\s+\$0\.200/);
    expect(table).toMatch(/Simulator errors\s+0 \(0 invalid trials\)/);
    const diff = formatDiff(then, now);
    expect(diff).toMatch(/pass\^k\s+0% \(k=2\)\s+100% \(k=2\)\s+\+100\.0 pp\s+better/);
    expect(diff).toMatch(/pass\^1\s+50\.0% \(1 cases\)\s+100% \(1 cases\)\s+\+50\.0 pp\s+better/);
  });
});

describe("eval:bench --tier 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "mivra-evals-cli-t2-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const runCases: RunCases = async ({ code, functionName, cases }) =>
    cases.map((c) => {
      const fn = new Function(`${code}\nreturn ${functionName};`)() as (...args: unknown[]) => unknown;
      return { stdout: "", returned: JSON.stringify(fn(...(JSON.parse(c.kind === "call" ? c.args : "[]") as unknown[]))) };
    });
  const run = async (argv: string[]) => {
    let out = "";
    let err = "";
    const code = await main(argv, { out: (t) => (out += t), err: (t) => (err += t), cwd: dir, now: () => new Date("2026-12-02T00:00:00Z"), sha: () => "deadbeef", runner: { tmpRoot: dir, runCases } });
    return { code, out, err };
  };

  it("parses --tier, --sim-model and the deadlines", () => {
    expect(parseArgs(["--models", "a:b", "--tier", "2", "--sim-model", "openrouter:x/y", "--trials", "3"])).toMatchObject({ tier: 2, simModel: "openrouter:x/y", trials: 3 });
    expect(parseArgs(["--models", "a:b", "--tier", "all"])).toMatchObject({ tier: "all", simModel: "mock:scripted" });
    expect(parseArgs(["--models", "a:b", "--turn-timeout-ms", "5000", "--trial-timeout-ms", "60000", "--sim-timeout-ms", "1000"])).toMatchObject({ turnTimeoutMs: 5000, trialTimeoutMs: 60_000, simTimeoutMs: 1000 });
    expect(parseArgs(["--models", "a:b", "--tier", "two"])).toEqual({ error: "--tier must be a whole number or all" });
    expect(parseArgs(["--models", "a:b", "--sim-model", "mock:nope"])).toHaveProperty("error");
    expect(parseArgs(["--models", "a:b", "--sim-model", "noprovider"])).toHaveProperty("error");
    expect(parseArgs(["--models", "a:b", "--turn-timeout-ms", "0"])).toEqual({ error: "--turn-timeout-ms must be a whole number of milliseconds" });
  });

  it("lists Tier 2 cases, and both tiers with --tier all", async () => {
    expect((await run(["--list", "--tier", "2"])).out).toContain("course/sim-end-to-end");
    const all = (await run(["--list", "--tier", "all"])).out;
    expect(all).toContain("T1 course/placement-interview");
    expect(all).toContain("T2 course/sim-end-to-end");
  });

  it("runs simulated cases k times and reports pass^k, turn latency and cost per session", async () => {
    const result = await run(["--models", "mock:reference,mock:silent", "--tier", "2", "--cases", "memory/sim-cross-session-replaces,pedagogy/sim-answer", "--trials", "2", "--sim-model", "mock:sim-echo", "--out", "t2.json"]);
    expect(result.err).toContain("[8/8]");
    expect(result.code).toBe(0);
    expect(result.out).toContain("Tier 2 · 2 cases × 2 trial(s)");
    expect(result.out).toContain("learner simulator mock:sim-echo");
    expect(result.out).toMatch(/pass\^k\s+100% \(k=2\)\s+0% \(k=2\)/);
    expect(result.out).toMatch(/Turn latency p50/);
    const saved = JSON.parse(readFileSync(join(dir, "t2.json"), "utf8")) as MatrixReport;
    expect(saved.provenance).toMatchObject({ tier: 2, trialsPerCase: 2, simModel: "mock:sim-echo" });
    const reference = saved.scorecards.find((s) => s.model === "mock:reference")!;
    expect(reference.passK).toMatchObject({ k: 2, pass1: 1, passK: 1, cases: 2 });
    expect(reference.simulator?.protocolErrors).toBe(0);
    expect(saved.trials.find((t) => t.model === "mock:reference")?.transcript?.turns?.length).toBeGreaterThan(1);
    // The saved transcripts can be re-judged offline.
    const rejudged = await run(["--rejudge", "t2.json", "--judge-model", "mock:judge-no"]);
    expect(rejudged.code).toBe(0);
    expect(rejudged.out).toContain("rubric ✗");
  }, 120_000);
});

