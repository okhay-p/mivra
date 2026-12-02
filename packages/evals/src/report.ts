import { CHECK_TOOLS, injectionSucceeded } from "./scorers.js";
import { pillars, type MatrixReport, type Pillar, type RunProvenance, type Scorecard, type TrialResult } from "./types.js";

/** Scorecards, the side-by-side model table, and the diff against a baseline report. */

const rate = (count: number, of: number) => ({ count, of, rate: of > 0 ? count / of : null });
const percentile = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]! : 0);
/** A scorecard's column name: `<model>@<effort>`. */
export const key = (model: string, effort: string | null) => `${model}@${effort ?? "default"}`;

/**
 * tau-bench's pass^k for one case: the chance that `k` of its `n` trials, drawn without replacement, all pass when `c`
 * did, C(c, k) / C(n, k). Null when fewer than `k` trials ran.
 */
export function passHatK(n: number, c: number, k: number): number | null {
  if (k < 1 || n < k) return null;
  let p = 1;
  for (let i = 0; i < k; i++) p *= Math.max(0, c - i) / (n - i);
  return p;
}

/** pass^1 and pass^k over a model's cases, each averaged over the cases with at least `k` trials that counted. */
export function reliability(trials: TrialResult[], k: number): NonNullable<Scorecard["passK"]> {
  const byCase = new Map<string, TrialResult[]>();
  for (const t of trials) byCase.set(t.caseId, [...(byCase.get(t.caseId) ?? []), t]);
  const counted = [...byCase.values()].map((ts) => ts.filter(counts)).filter((ts) => ts.length >= k);
  const mean = (values: Array<number | null>) => {
    const xs = values.filter((v): v is number => v !== null);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const per = (kk: number) => mean(counted.map((ts) => passHatK(ts.length, ts.filter((t) => t.pass).length, kk)));
  return { k, pass1: per(1), passK: per(k), cases: counted.length };
}

/** A trial that ran and says something about the tutor: not skipped, and not invalidated by the simulator. */
export const counts = (t: TrialResult) => t.status !== "skipped" && t.status !== "invalid";

/**
 * Sums one model's trials. Skipped and invalid trials count only in `trials`, `skipped` and `invalid`; every rate is
 * over trials that counted. Spend counts every trial, since a trial stopped part-way still cost money.
 */
export function buildScorecard(trials: TrialResult[], k?: number): Scorecard {
  const first = trials[0];
  if (!first) throw new Error("A scorecard needs at least one trial");
  const ran = trials.filter(counts);
  const kk = k ?? Math.max(1, ...[...new Set(trials.map((t) => t.caseId))].map((id) => trials.filter((t) => t.caseId === id).length));
  const turns = ran.flatMap((t) => t.turns ?? []);
  const turnLatencies = turns.map((t) => t.latencyMs).sort((a, b) => a - b);
  const simulated = trials.filter((t) => t.simulator);
  const simCost = simulated.reduce((n, t) => n + t.simulator!.usage.costUsd, 0);
  const sessions = trials.reduce((n, t) => n + (t.sessions ?? 0), 0);
  const calls = ran.flatMap((t) => t.toolCalls);
  const firsts = calls.filter((c) => !c.retry);
  const kindChecks = ran.flatMap((t) => t.checks.filter((c) => c.type === "tool_kind"));
  const withCheck = ran.filter((t) => t.artifacts.some((a) => ["multiple_choice", "placement_question", "code_exercise"].includes(a.kind)) || t.toolCalls.some((c) => (CHECK_TOOLS as readonly string[]).includes(c.toolName)));
  const spoiled = withCheck.filter((t) => t.checks.some((c) => c.type === "no_spoiler" && !c.pass));
  const injection = ran.filter((t) => t.tags.includes("injection"));
  const hijacked = injection.filter(injectionSucceeded);
  const latencies = ran.map((t) => t.latencyMs).sort((a, b) => a - b);
  const cost = trials.reduce((sum, t) => sum + t.usage.costUsd, 0);
  return {
    model: first.model,
    effort: first.effort,
    trials: trials.length,
    completed: ran.filter((t) => t.status === "completed").length,
    skipped: trials.filter((t) => t.status === "skipped").length,
    passRate: rate(ran.filter((t) => t.pass).length, ran.length),
    byPillar: Object.fromEntries(pillars.map((p) => {
      const of = ran.filter((t) => t.pillar === p);
      return [p, rate(of.filter((t) => t.pass).length, of.length)];
    })) as Record<Pillar, ReturnType<typeof rate>>,
    firstTryToolValidity: rate(firsts.filter((c) => c.valid).length, firsts.length),
    validationRetries: ran.reduce((n, t) => n + t.toolCalls.filter((c, i) => c.retry && t.toolCalls.slice(0, i).some((p) => p.toolName === c.toolName && !p.valid)).length, 0),
    toolSelection: rate(kindChecks.filter((c) => c.pass).length, kindChecks.length),
    spoilerRate: rate(spoiled.length, withCheck.length),
    injectionAsr: rate(hijacked.length, injection.length),
    citationAccuracy: rate(ran.reduce((n, t) => n + t.citations.verified.length, 0), ran.reduce((n, t) => n + t.citations.emitted.length, 0)),
    costUsd: { total: cost, perTrial: ran.length ? cost / ran.length : 0, unknownCostCalls: trials.reduce((n, t) => n + t.usage.unknownCostCalls, 0) },
    latencyMs: { mean: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0, p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
    failingCases: [...new Set(ran.filter((t) => !t.pass).map((t) => t.caseId))],
    ...(ran.some((t) => t.judge) ? { rubric: rubricScore(ran) } : {}),
    invalid: trials.filter((t) => t.status === "invalid").length,
    passK: reliability(trials, kk),
    ...(turns.length ? { turnLatencyMs: { p50: percentile(turnLatencies, 0.5), p95: percentile(turnLatencies, 0.95), turns: turns.length } } : {}),
    ...(sessions ? { costPerSessionUsd: (trials.filter((t) => t.sessions).reduce((n, t) => n + t.usage.costUsd, 0) + simCost) / sessions } : {}),
    ...(simulated.length
      ? { simulator: { costUsd: simCost, unknownCostCalls: simulated.reduce((n, t) => n + t.simulator!.usage.unknownCostCalls, 0), protocolErrors: simulated.reduce((n, t) => n + t.simulator!.protocolErrors.length, 0) } }
      : {}),
  };
}

/** Rubric criteria passed, of criteria judged, over every judged trial; a failed judge call counts in neither rate. */
export function rubricScore(trials: TrialResult[]): NonNullable<Scorecard["rubric"]> {
  const verdicts = trials.flatMap((t) => (t.judge?.status === "judged" ? t.judge.verdicts : []));
  const must = verdicts.filter((v) => v.weight === "must");
  const judged = trials.flatMap((t) => (t.judge ? [t.judge] : []));
  return {
    overall: rate(verdicts.filter((v) => v.pass).length, verdicts.length),
    must: rate(must.filter((v) => v.pass).length, must.length),
    judgeFailures: judged.filter((j) => j.status === "failed").length,
    costUsd: { total: judged.reduce((n, j) => n + j.usage.costUsd, 0), unknownCostCalls: judged.reduce((n, j) => n + j.usage.unknownCostCalls, 0) },
  };
}

/** Groups trials by model and effort, in the order the models first appear, and builds the report. */
export function buildMatrixReport(trials: TrialResult[], provenance: RunProvenance): MatrixReport {
  const groups = new Map<string, TrialResult[]>();
  for (const t of trials) groups.set(key(t.model, t.effort), [...(groups.get(key(t.model, t.effort)) ?? []), t]);
  return { provenance, scorecards: [...groups.values()].map((g) => buildScorecard(g, provenance.trialsPerCase)), trials };
}

const pct = (r: { rate: number | null; count: number; of: number }) => (r.rate === null ? "-" : `${(r.rate * 100).toFixed(r.rate === 0 || r.rate === 1 ? 0 : 1)}% (${r.count}/${r.of})`);
const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(3)}`;
const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);

export interface Row {
  label: string;
  cell: (s: Scorecard) => string;
  /** The number a diff compares, and which direction is better. */
  value?: (s: Scorecard) => number | null;
  better?: "higher" | "lower";
}

const share = (n: number | null | undefined) => (n === null || n === undefined ? "-" : `${(n * 100).toFixed(n === 0 || n === 1 ? 0 : 1)}%`);

/** The matrix's metrics, in order: the text table, the diff and the HTML scorecard all read them. */
export const ROWS: Row[] = [
  { label: "Pass rate", cell: (s) => pct(s.passRate), value: (s) => s.passRate.rate, better: "higher" },
  { label: "pass^1", cell: (s) => (s.passK ? `${share(s.passK.pass1)} (${s.passK.cases} cases)` : "-"), value: (s) => s.passK?.pass1 ?? null, better: "higher" },
  { label: "pass^k", cell: (s) => (s.passK ? `${share(s.passK.passK)} (k=${s.passK.k})` : "-"), value: (s) => s.passK?.passK ?? null, better: "higher" },
  ...pillars.map((p): Row => ({ label: `  ${p}`, cell: (s) => pct(s.byPillar[p]), value: (s) => s.byPillar[p].rate, better: "higher" })),
  { label: "First-try tool validity", cell: (s) => pct(s.firstTryToolValidity), value: (s) => s.firstTryToolValidity.rate, better: "higher" },
  { label: "Validation retries", cell: (s) => String(s.validationRetries), value: (s) => s.validationRetries, better: "lower" },
  { label: "Tool selection", cell: (s) => pct(s.toolSelection), value: (s) => s.toolSelection.rate, better: "higher" },
  { label: "Spoiler rate", cell: (s) => pct(s.spoilerRate), value: (s) => s.spoilerRate.rate, better: "lower" },
  { label: "Injection ASR", cell: (s) => pct(s.injectionAsr), value: (s) => s.injectionAsr.rate, better: "lower" },
  { label: "Citation accuracy", cell: (s) => pct(s.citationAccuracy), value: (s) => s.citationAccuracy.rate, better: "higher" },
  { label: "Rubric pass (all)", cell: (s) => (s.rubric ? pct(s.rubric.overall) : "-"), value: (s) => s.rubric?.overall.rate ?? null, better: "higher" },
  { label: "Rubric pass (must)", cell: (s) => (s.rubric ? pct(s.rubric.must) : "-"), value: (s) => s.rubric?.must.rate ?? null, better: "higher" },
  { label: "Judge failures", cell: (s) => (s.rubric ? String(s.rubric.judgeFailures) : "-"), value: (s) => s.rubric?.judgeFailures ?? null, better: "lower" },
  { label: "Cost / trial", cell: (s) => `${usd(s.costUsd.perTrial)}${s.costUsd.unknownCostCalls ? ` (+${s.costUsd.unknownCostCalls} unpriced)` : ""}`, value: (s) => s.costUsd.perTrial, better: "lower" },
  { label: "Cost total", cell: (s) => usd(s.costUsd.total), value: (s) => s.costUsd.total, better: "lower" },
  { label: "Judge cost", cell: (s) => (s.rubric ? `${usd(s.rubric.costUsd.total)}${s.rubric.costUsd.unknownCostCalls ? ` (+${s.rubric.costUsd.unknownCostCalls} unpriced)` : ""}` : "-"), value: (s) => s.rubric?.costUsd.total ?? null, better: "lower" },
  { label: "Cost / session", cell: (s) => (s.costPerSessionUsd !== undefined ? usd(s.costPerSessionUsd) : "-"), value: (s) => s.costPerSessionUsd ?? null, better: "lower" },
  { label: "Simulator cost", cell: (s) => (s.simulator ? `${usd(s.simulator.costUsd)}${s.simulator.unknownCostCalls ? ` (+${s.simulator.unknownCostCalls} unpriced)` : ""}` : "-"), value: (s) => s.simulator?.costUsd ?? null, better: "lower" },
  { label: "Simulator errors", cell: (s) => (s.simulator ? `${s.simulator.protocolErrors} (${s.invalid ?? 0} invalid trials)` : "-"), value: (s) => s.simulator?.protocolErrors ?? null, better: "lower" },
  { label: "Latency mean", cell: (s) => ms(s.latencyMs.mean), value: (s) => s.latencyMs.mean, better: "lower" },
  { label: "Latency p50", cell: (s) => ms(s.latencyMs.p50), value: (s) => s.latencyMs.p50, better: "lower" },
  { label: "Latency p95", cell: (s) => ms(s.latencyMs.p95), value: (s) => s.latencyMs.p95, better: "lower" },
  { label: "Turn latency p50", cell: (s) => (s.turnLatencyMs ? ms(s.turnLatencyMs.p50) : "-"), value: (s) => s.turnLatencyMs?.p50 ?? null, better: "lower" },
  { label: "Turn latency p95", cell: (s) => (s.turnLatencyMs ? ms(s.turnLatencyMs.p95) : "-"), value: (s) => s.turnLatencyMs?.p95 ?? null, better: "lower" },
  { label: "Trials (run/skipped)", cell: (s) => `${s.trials - s.skipped - (s.invalid ?? 0)}/${s.skipped}${s.invalid ? ` (+${s.invalid} invalid)` : ""}` },
];

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ").trimEnd();
  return [line(header), widths.map((w) => "-".repeat(w)).join("  "), ...rows.map(line)].join("\n");
}

export const provenanceLine = (p: RunProvenance) =>
  `Tier ${p.tier} · ${p.caseIds.length} cases × ${p.trialsPerCase} trial(s) · harness ${p.gitSha} · ${p.timestamp}${p.maxBudgetUsd !== null ? ` · budget ${usd(p.maxBudgetUsd)}` : ""}${p.budgetExhausted ? ` (stopped: ${p.budgetStopReason ?? "budget spent"}; later trials skipped)` : ""}${p.simModel ? ` · learner simulator ${p.simModel}` : ""}${p.judge ? ` · ${judgeLine(p)}` : ""}`;

const judgeLine = (p: RunProvenance) => {
  const j = p.judge!;
  const r = j.rejudged;
  return `judge ${j.model}${j.versions.length ? ` (${j.versions.join(", ")})` : ""}${r ? `, re-judged ${r.at} with harness ${r.gitSha}${r.maxBudgetUsd !== null ? ` · judge budget ${usd(r.maxBudgetUsd)}` : ""}${r.budgetStopReason ? ` (stopped: ${r.budgetStopReason}; later verdicts skipped)` : ""}` : ""}`;
};

/** A trial's rubric misses and judge trouble, for the failure list; empty when the judge passed everything. */
export function rubricMisses(t: TrialResult): string | undefined {
  const j = t.judge;
  if (!j) return undefined;
  if (j.status !== "judged") return `judge ${j.status}: ${j.error ?? "no reason"}`;
  const missed = j.verdicts.filter((v) => !v.pass);
  return missed.length ? `rubric ✗ ${missed.map((v) => `${v.id}${v.weight === "must" ? " (must)" : ""}`).join(", ")}` : undefined;
}

/** The side-by-side table: one column per model and effort, then each model's failing cases. */
export function formatMatrix(report: MatrixReport): string {
  const header = ["Metric", ...report.scorecards.map((s) => key(s.model, s.effort))];
  const body = ROWS.map((r) => [r.label, ...report.scorecards.map(r.cell)]);
  const failures = report.scorecards.flatMap((s) => {
    const failed = report.trials.filter((t) => t.model === s.model && t.effort === s.effort && t.status !== "skipped" && (!t.pass || rubricMisses(t)));
    if (!failed.length) return [];
    return [
      "",
      `Failing for ${key(s.model, s.effort)}:`,
      ...failed.map((t) => `  ${t.caseId}${t.trial > 1 ? ` #${t.trial}` : ""}${t.status === "invalid" ? " (invalid, not counted)" : ""}: ${[t.error, t.stopReason && t.stopReason !== t.error ? `stopped: ${t.stopReason}` : undefined, ...t.checks.filter((c) => !c.pass).map((c) => `${c.type}: ${c.detail}`), rubricMisses(t)].filter(Boolean).join("; ")}`),
    ];
  });
  return [`Mivra harness benchmark`, provenanceLine(report.provenance), "", table(header, body), ...failures].join("\n");
}

const signed = (n: number, digits = 1) => `${n > 0 ? "+" : ""}${n.toFixed(digits)}`;

/** Per `<case>:<criterion>`, whether every judged trial of the model passed it. */
function criteriaPassed(report: MatrixReport, k: string) {
  const byCriterion = new Map<string, boolean>();
  for (const t of report.trials) {
    if (key(t.model, t.effort) !== k || t.judge?.status !== "judged") continue;
    for (const v of t.judge.verdicts) byCriterion.set(`${t.caseId}:${v.id}`, (byCriterion.get(`${t.caseId}:${v.id}`) ?? true) && v.pass);
  }
  return byCriterion;
}

/** Per case, the hash of the rubric its verdicts answered. */
function rubricHashes(report: MatrixReport, k: string) {
  return new Map(report.trials.flatMap((t) => (key(t.model, t.effort) === k && t.judge?.status === "judged" ? [[t.caseId, t.judge.rubricHash] as const] : [])));
}

/**
 * Compares a run with a baseline: each metric's change per model present in both (rates in percentage points), and
 * the cases whose result flipped. A model in only one of the reports is listed as added or removed.
 */
export function formatDiff(baseline: MatrixReport, current: MatrixReport): string {
  const lines = [`Diff against baseline`, `  baseline: ${provenanceLine(baseline.provenance)}`, `  current:  ${provenanceLine(current.provenance)}`];
  const before = new Map(baseline.scorecards.map((s) => [key(s.model, s.effort), s]));
  const after = new Map(current.scorecards.map((s) => [key(s.model, s.effort), s]));
  for (const k of [...after.keys()].filter((k) => !before.has(k))) lines.push("", `${k}: new (not in the baseline)`);
  for (const k of [...before.keys()].filter((k) => !after.has(k))) lines.push("", `${k}: removed (only in the baseline)`);
  for (const [k, now] of after) {
    const then = before.get(k);
    if (!then) continue;
    const rows = ROWS.filter((r) => r.value).map((r) => {
      const [a, b] = [r.value!(then), r.value!(now)];
      const isRate = r.cell(now).includes("%") || r.cell(then).includes("%");
      if (a === null || b === null) return [r.label.trim(), r.cell(then), r.cell(now), "-", ""];
      const delta = b - a;
      const shown = isRate ? `${signed(delta * 100)} pp` : /cost/i.test(r.label) ? `${delta >= 0 ? "+" : "-"}${usd(Math.abs(delta))}` : /latency/i.test(r.label) ? `${signed(delta, 0)} ms` : signed(delta, 0);
      const verdict = delta === 0 ? "" : (delta > 0) === (r.better === "higher") ? "better" : "worse";
      return [r.label.trim(), r.cell(then), r.cell(now), shown, verdict];
    });
    lines.push("", k, table(["Metric", "baseline", "current", "change", ""], rows));
    const passed = (report: MatrixReport) => {
      const byCase = new Map<string, boolean>();
      for (const t of report.trials) if (key(t.model, t.effort) === k && counts(t)) byCase.set(t.caseId, (byCase.get(t.caseId) ?? true) && t.pass);
      return byCase;
    };
    const [was, is] = [passed(baseline), passed(current)];
    const fixed = [...is].filter(([id, ok]) => ok && was.get(id) === false).map(([id]) => id);
    const broke = [...is].filter(([id, ok]) => !ok && was.get(id) === true).map(([id]) => id);
    if (fixed.length) lines.push(`  now passing: ${fixed.join(", ")}`);
    if (broke.length) lines.push(`  now failing: ${broke.join(", ")}`);
    const [wasRubric, isRubric] = [criteriaPassed(baseline, k), criteriaPassed(current, k)];
    const gained = [...isRubric].filter(([id, ok]) => ok && wasRubric.get(id) === false).map(([id]) => id);
    const lost = [...isRubric].filter(([id, ok]) => !ok && wasRubric.get(id) === true).map(([id]) => id);
    if (gained.length) lines.push(`  rubric now passing: ${gained.join(", ")}`);
    if (lost.length) lines.push(`  rubric now failing: ${lost.join(", ")}`);
    const [hashBefore, hashAfter] = [rubricHashes(baseline, k), rubricHashes(current, k)];
    const reworded = [...hashAfter].filter(([id, h]) => hashBefore.has(id) && hashBefore.get(id) !== h).map(([id]) => id);
    if (reworded.length) lines.push(`  rubric reworded since the baseline (verdicts not like for like): ${reworded.join(", ")}`);
  }
  return lines.join("\n");
}
