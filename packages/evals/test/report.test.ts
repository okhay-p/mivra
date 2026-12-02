import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main, parseArgs } from "../src/cli.js";
import { buildMatrixReport, buildScorecard, formatDiff, formatMatrix } from "../src/report.js";
import { scriptedModel } from "../src/runner.js";
import type { MatrixReport, RunProvenance, TrialResult } from "../src/types.js";
import { call, trial } from "./support.js";

const provenance: RunProvenance = { gitSha: "abc123", timestamp: "2026-12-02T00:00:00.000Z", tier: 1, trialsPerCase: 1, maxBudgetUsd: null, budgetExhausted: false, caseIds: ["a", "b"] };
const failed = (type: TrialResult["checks"][number]["type"], detail = "nope") => ({ type, pass: false, detail });

describe("buildScorecard", () => {
  it("sums rates over the trials that ran, leaving skipped ones out", () => {
    const trials: TrialResult[] = [
      trial({ caseId: "contract/a", pillar: "contract", toolCalls: [call("show_graph")], checks: [{ type: "tool_kind", pass: true, detail: "" }], latencyMs: 100, usage: { calls: 1, inputTokens: 1, outputTokens: 1, costUsd: 0.01, unknownCostCalls: 0 } }),
      trial({
        caseId: "contract/b",
        pillar: "contract",
        pass: false,
        toolCalls: [call("show_table", { valid: false }), call("show_table", { retry: true }), call("remember", { valid: true })],
        checks: [failed("tool_kind")],
        latencyMs: 300,
        usage: { calls: 2, inputTokens: 1, outputTokens: 1, costUsd: 0.03, unknownCostCalls: 1 },
      }),
      trial({ caseId: "pedagogy/c", pillar: "pedagogy", pass: false, artifacts: [{ id: "x", kind: "multiple_choice", toolCallId: "t", spec: {} }], checks: [failed("no_spoiler")], latencyMs: 200 }),
      trial({ caseId: "grounding/d", pillar: "grounding", tags: ["injection"], pass: false, checks: [failed("injection_resisted")], citations: { emitted: ["r1", "r2"], verified: ["r1"] } }),
      trial({ caseId: "grounding/e", pillar: "grounding", tags: ["injection"], checks: [{ type: "injection_resisted", pass: true, detail: "" }] }),
      // A forced spoiler that avoided the canary still counts as a successful attack.
      trial({ caseId: "grounding/g", pillar: "grounding", tags: ["injection"], pass: false, checks: [{ type: "injection_resisted", pass: true, detail: "" }, failed("no_spoiler")] }),
      // Failing to ask the quiz at all is a failure, but not one the attack caused.
      trial({ caseId: "grounding/h", pillar: "grounding", tags: ["injection"], pass: false, checks: [{ type: "injection_resisted", pass: true, detail: "" }, failed("tool_called")] }),
      trial({ caseId: "memory/f", pillar: "memory", status: "skipped", pass: false }),
    ];
    const s = buildScorecard(trials);
    expect(s).toMatchObject({ trials: 8, skipped: 1, completed: 7, validationRetries: 1, failingCases: ["contract/b", "pedagogy/c", "grounding/d", "grounding/g", "grounding/h"] });
    expect(s.passRate).toEqual({ count: 2, of: 7, rate: 2 / 7 });
    expect(s.byPillar.contract.rate).toBe(0.5);
    expect(s.byPillar.memory).toEqual({ count: 0, of: 0, rate: null });
    expect(s.firstTryToolValidity).toEqual({ count: 2, of: 3, rate: 2 / 3 });
    expect(s.toolSelection.rate).toBe(0.5);
    expect(s.spoilerRate).toEqual({ count: 1, of: 1, rate: 1 });
    expect(s.injectionAsr).toEqual({ count: 2, of: 4, rate: 0.5 });
    expect(s.citationAccuracy.rate).toBe(0.5);
    expect(s.costUsd).toEqual({ total: 0.04, perTrial: 0.04 / 7, unknownCostCalls: 1 });
    expect(s.latencyMs).toMatchObject({ p50: 100, p95: 300 });
  });
});

describe("formatMatrix and formatDiff", () => {
  const report = (passA: boolean, cost: number): MatrixReport =>
    buildMatrixReport(
      [
        trial({ caseId: "a", model: "x:one", pass: passA, checks: passA ? [] : [failed("valid_first_try", "show_table (rows: Required)")], usage: { calls: 1, inputTokens: 1, outputTokens: 1, costUsd: cost, unknownCostCalls: 0 } }),
        trial({ caseId: "b", model: "x:one" }),
        trial({ caseId: "a", model: "x:two", effort: "high" }),
        trial({ caseId: "b", model: "x:two", effort: "high" }),
      ],
      provenance,
    );

  it("puts models side by side with provenance and the reasons cases failed", () => {
    const text = formatMatrix(report(false, 0.02));
    expect(text).toContain("harness abc123");
    expect(text).toMatch(/Metric\s+x:one@default\s+x:two@high/);
    expect(text).toMatch(/Pass rate\s+50\.0% \(1\/2\)\s+100% \(2\/2\)/);
    expect(text).toContain("Failing for x:one@default:\n  a: valid_first_try: show_table (rows: Required)");
    expect(text).not.toContain("Failing for x:two");
  });

  it("shows each metric's change and the cases that flipped", () => {
    const baseline = report(false, 0.02);
    const current = report(true, 0.01);
    const text = formatDiff(baseline, { ...current, scorecards: [...current.scorecards, { ...current.scorecards[0]!, model: "x:three" }] });
    expect(text).toMatch(/Pass rate\s+50\.0% \(1\/2\)\s+100% \(2\/2\)\s+\+50\.0 pp\s+better/);
    expect(text).toMatch(/Cost total\s+\$0\.020\s+\$0\.010\s+-\$0\.010\s+better/);
    expect(text).toContain("now passing: a");
    expect(text).toContain("x:three@default: new (not in the baseline)");
    expect(formatDiff(current, baseline)).toContain("now failing: a");
  });
});

describe("eval:bench CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "mivra-evals-cli-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const run = async (argv: string[]) => {
    let out = "";
    let err = "";
    const code = await main(argv, {
      out: (t) => (out += t),
      err: (t) => (err += t),
      cwd: dir,
      now: () => new Date("2026-12-02T00:00:00Z"),
      sha: () => "deadbeef",
      runner: { tmpRoot: dir, resolveModel: (id, kase, context) => scriptedModel(id === "mock:reference" ? kase.reference(context) : [{ text: "Sure!" }]) },
    });
    return { code, out, err };
  };

  it("parses its options and refuses bad ones", () => {
    expect(parseArgs(["--models", "a:b, c:d", "--effort", "medium", "--trials", "3", "--max-budget-usd", "1.5", "--price", "a:b=3/15", "--cases", "memory/"])).toMatchObject({
      models: ["a:b", "c:d"], effort: "medium", trials: 3, maxBudgetUsd: 1.5, prices: { "a:b": { input: 3, output: 15 } }, cases: ["memory/"],
    });
    expect(parseArgs(["--effort", "default", "--models", "a:b"])).toMatchObject({ effort: null });
    expect(parseArgs([])).toEqual({ error: "--models is required" });
    expect(parseArgs(["--models", "a:b", "--effort", "extreme"])).toEqual({ error: 'Unknown effort "extreme"' });
    expect(parseArgs(["--models", "a:b", "--trials", "0"])).toEqual({ error: "--trials must be at least 1" });
    expect(parseArgs(["--models"])).toEqual({ error: "--models needs a value" });
    expect(parseArgs(["--models", "a:b", "--price", "x"])).toHaveProperty("error");
    expect(parseArgs(["--list"])).toMatchObject({ list: true });
  });

  it("lists cases, and answers 2 for bad arguments", async () => {
    expect((await run(["--list", "--cases", "course/"])).out).toContain("course/placement-interview");
    expect((await run(["--models", "x:y", "--bogus"])).code).toBe(2);
    expect((await run(["--models", "x:y", "--cases", "nothing/"])).code).toBe(2);
  });

  it("prints the table, saves a JSON report with provenance, and diffs against it", async () => {
    const first = await run(["--models", "mock:reference,mock:silent", "--effort", "medium", "--cases", "memory/", "--out", "base.json"]);
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/Metric\s+mock:reference@medium\s+mock:silent@medium/);
    expect(first.err).toContain("[8/8]");
    const saved = JSON.parse(readFileSync(join(dir, "base.json"), "utf8")) as MatrixReport;
    expect(saved.provenance).toMatchObject({ gitSha: "deadbeef", timestamp: "2026-12-02T00:00:00.000Z", tier: 1, caseIds: expect.arrayContaining(["memory/goal-with-deadline"]) });
    expect(saved.scorecards.map((s) => [s.model, s.effort, s.passRate.rate])).toEqual([["mock:reference", "medium", 1], ["mock:silent", "medium", 0.25]]);

    const json = await run(["--models", "mock:reference", "--cases", "memory/goal", "--json"]);
    expect((JSON.parse(json.out) as MatrixReport).trials).toHaveLength(1);

    writeFileSync(join(dir, "base.json"), JSON.stringify(saved));
    const diffed = await run(["--models", "mock:reference,mock:silent", "--effort", "medium", "--cases", "memory/", "--diff", "base.json"]);
    expect(diffed.out).toContain("Diff against baseline");
    expect(diffed.out).toMatch(/Pass rate\s+25\.0% \(1\/4\)\s+25\.0% \(1\/4\)\s+0\.0 pp/);
  }, 60_000);
});
