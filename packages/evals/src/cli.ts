import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createProviderCatalog, reasoningEfforts, type ReasoningEffort } from "@mivra/server/eval-runtime";
import { allCases, selectCases } from "./cases/index.js";
import { chatGptTokenFor, liveKeys, sharedChatGptSession } from "./keys.js";
import { defaultJudgeModel, judgeProvenance, rejudgeTrials, unpinnedReason, type JudgeOptions } from "./judge.js";
import { buildMatrixReport, formatDiff, formatMatrix, rubricMisses } from "./report.js";
import { renderHtmlScorecard } from "./scorecard-html.js";
import { DEFAULT_SIM_MODEL, MOCK_SIMULATORS, type SimulatorOptions } from "./learner-sim.js";
import { runMatrix, type RunnerOptions } from "./runner.js";
import type { MatrixReport, TrialResult } from "./types.js";

/**
 * `pnpm eval:bench`: runs the Tier 1 cases (one turn each) or the Tier 2 simulated-learner cases against each model
 * and prints them side by side (issues #168, #170).
 * Live models are called with the keys in the environment (OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY,
 * GEMINI_API_KEY), else those saved with `mivra auth set` (keys.ts), and cost money; `chatgpt:<model-id>` models use
 * Mivra's ChatGPT sign-in (`mivra auth login chatgpt`, ADR-015) and are covered by the plan ($0 API spend);
 * `mock:reference` and `mock:silent` are scripted and free, as are the `mock:scripted` and `mock:sim-echo` learner
 * simulators.
 */

const USAGE = `Usage: pnpm eval:bench --models <id,id,...> [options]
       pnpm eval:bench --rejudge <run.json> [--judge-model <id>] [options]
       pnpm eval:bench --from <run.json> --html <scorecard.html> [--diff <baseline.json>]

  --models <ids>          Models as "<provider>:<model-id>" (e.g. openrouter:anthropic/claude-sonnet-5.5,
                          google:gemini-4-neon, or chatgpt:gpt-6.3-astra), comma-separated. API keys come from the
                          environment, else from ${"`"}mivra auth set${"`"}; chatgpt: models use Mivra's ChatGPT sign-in
                          (${"`"}mivra auth login chatgpt${"`"}, billed to your ChatGPT plan as $0 API spend).
                          mock:reference and mock:silent are scripted models that need no key.
  --tier <1|2|all>        Case tier to run (default 1). Tier 2 runs multi-turn simulated-learner scenarios.
  --effort <level>        Reasoning effort for every model: ${reasoningEfforts.join(", ")} or default (default).
  --trials <k>            Independent runs of each case per model (default 1). The table reports pass^1 and pass^k.
  --cases <prefixes>      Only cases whose id starts with one of these, comma-separated (e.g. grounding/,memory/goal).
  --max-budget-usd <n>    Stop starting trials once this much has been spent (from usage_records). A call with no
                          known cost also stops the run, since the spend can't be counted: price it with --price.
  --price <id=in/out>     A price in US dollars per million tokens for a model the catalog doesn't price. Repeatable.
  --json                  Print the full report as JSON instead of the table.
  --out <file>            Also save the full JSON report to a file (a baseline for --diff).
  --diff <baseline.json>  Compare with a saved report.
  --html <file>           Also write a self-contained HTML scorecard: the matrix and a per-case drill-down of every
                          model's trials side by side (transcripts, tool calls, DB diffs, checks, judge evidence).
  --from <run.json>       Show a saved report (table, --json, --html, --diff) without running anything.
  --judge-model <id>      The pinned rubric judge (default: ${"`"}mock:judge-yes${"`"} when every model is scripted, else the first
                          of ${"`"}openrouter:anthropic/claude-sonnet-5.5${"`"}, ${"`"}openrouter:openai/gpt-6.1-sol${"`"} from another family
                          than the models under test). mock:judge-yes and mock:judge-no are scripted judges.
  --no-judge              Skip the rubric judge.
  --judge-timeout-ms <n>  How long one judge call may take (default 120000).
  --rejudge <run.json>    Re-judge a saved report's transcripts against today's rubrics, without running the tutor
                          again. Only judge calls count toward --max-budget-usd.
  --sim-model <id>        Tier 2's learner simulator: mock:scripted (default; the script's messages as written),
                          mock:sim-echo (the same through the model code path), or a live "<provider>:<model-id>"
                          that writes the learner's messages in character. Its calls count toward --max-budget-usd.
  --sim-timeout-ms <n>    How long one simulator call may take (default 60000).
  --turn-timeout-ms <n>   How long one tutor turn may take (default 300000).
  --trial-timeout-ms <n>  How long one Tier 2 trial may take (default 1800000).
  --list                  List the cases and exit.`;

export interface CliOptions {
  tier: number | "all";
  models: string[];
  effort: ReasoningEffort | null;
  trials: number;
  cases: string[];
  maxBudgetUsd: number | null;
  prices: Record<string, { input: number; output: number }>;
  json: boolean;
  out?: string;
  diff?: string;
  html?: string;
  from?: string;
  list: boolean;
  judgeModel?: string;
  judge: boolean;
  judgeTimeoutMs: number;
  rejudge?: string;
  simModel: string;
  simTimeoutMs: number;
  turnTimeoutMs: number;
  trialTimeoutMs: number;
}

/** Parses the arguments, or returns the reason they're wrong. */
export function parseArgs(argv: string[]): CliOptions | { error: string } | { help: true } {
  const options: CliOptions = { tier: 1, models: [], effort: null, trials: 1, cases: [], maxBudgetUsd: null, prices: {}, json: false, list: false, judge: true, judgeTimeoutMs: 120_000, simModel: DEFAULT_SIM_MODEL, simTimeoutMs: 60_000, turnTimeoutMs: 300_000, trialTimeoutMs: 1_800_000 };
  const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${arg} needs a value`);
      return v;
    };
    try {
      if (arg === "--help" || arg === "-h") return { help: true };
      else if (arg === "--models") options.models = list(value());
      else if (arg === "--tier") {
        const v = value();
        options.tier = v === "all" ? "all" : Number(v);
      }
      else if (arg === "--effort") {
        const v = value();
        if (v !== "default" && !(reasoningEfforts as readonly string[]).includes(v)) return { error: `Unknown effort "${v}"` };
        options.effort = v === "default" ? null : (v as ReasoningEffort);
      } else if (arg === "--trials") options.trials = Number(value());
      else if (arg === "--cases") options.cases = list(value());
      else if (arg === "--max-budget-usd") options.maxBudgetUsd = Number(value());
      else if (arg === "--price") {
        const m = /^(.+)=([\d.]+)\/([\d.]+)$/.exec(value());
        if (!m) return { error: "--price takes <model id>=<input>/<output>, in dollars per million tokens" };
        options.prices[m[1]!] = { input: Number(m[2]), output: Number(m[3]) };
      } else if (arg === "--json") options.json = true;
      else if (arg === "--out") options.out = value();
      else if (arg === "--diff") options.diff = value();
      else if (arg === "--html") options.html = value();
      else if (arg === "--from") options.from = value();
      else if (arg === "--list") options.list = true;
      else if (arg === "--judge-model") options.judgeModel = value();
      else if (arg === "--no-judge") options.judge = false;
      else if (arg === "--judge-timeout-ms") options.judgeTimeoutMs = Number(value());
      else if (arg === "--rejudge") options.rejudge = value();
      else if (arg === "--sim-model") options.simModel = value();
      else if (arg === "--sim-timeout-ms") options.simTimeoutMs = Number(value());
      else if (arg === "--turn-timeout-ms") options.turnTimeoutMs = Number(value());
      else if (arg === "--trial-timeout-ms") options.trialTimeoutMs = Number(value());
      else return { error: `Unknown argument ${arg}` };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  if (options.tier !== "all" && (!Number.isInteger(options.tier) || options.tier < 0)) return { error: "--tier must be a whole number or all" };
  for (const [flag, ms] of [["--sim-timeout-ms", options.simTimeoutMs], ["--turn-timeout-ms", options.turnTimeoutMs], ["--trial-timeout-ms", options.trialTimeoutMs]] as const) {
    if (!Number.isInteger(ms) || ms < 1) return { error: `${flag} must be a whole number of milliseconds` };
  }
  if (options.simModel.startsWith("mock:") ? !(MOCK_SIMULATORS as readonly string[]).includes(options.simModel) : !/^[^:]+:.+/.test(options.simModel)) {
    return { error: `--sim-model: "${options.simModel}" isn't ${MOCK_SIMULATORS.join(", ")} or a "<provider>:<model-id>"` };
  }
  if (!Number.isInteger(options.trials) || options.trials < 1) return { error: "--trials must be at least 1" };
  if (options.maxBudgetUsd !== null && !(options.maxBudgetUsd >= 0)) return { error: "--max-budget-usd must be a number of dollars" };
  if (!Number.isInteger(options.judgeTimeoutMs) || options.judgeTimeoutMs < 1) return { error: "--judge-timeout-ms must be a whole number of milliseconds" };
  if (options.judgeModel !== undefined) {
    const reason = unpinnedReason(options.judgeModel);
    if (reason) return { error: `--judge-model: ${reason}` };
  }
  if (options.from !== undefined) {
    if (options.rejudge !== undefined) return { error: "--from shows a saved report and --rejudge re-scores one; use one of them" };
    if (options.models.length) return { error: "--from shows a saved report; leave out --models" };
    return options;
  }
  if (options.rejudge !== undefined) {
    if (!options.judge) return { error: "--rejudge needs the judge; leave out --no-judge" };
    if (options.models.length) return { error: "--rejudge re-scores a saved run; leave out --models" };
    return options;
  }
  if (!options.list && options.models.length === 0) return { error: "--models is required" };
  return options;
}

/** The harness commit, marked dirty when the tree has changes: a report is only comparable with the code that made it. */
export function gitSha(cwd = process.cwd()): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).trim() !== "";
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return "unknown";
  }
}

export interface CliDeps {
  out: (text: string) => void;
  err: (text: string) => void;
  cwd: string;
  runner?: RunnerOptions;
  /** Learner simulator overrides; tests pass scripted ones. */
  simulator?: SimulatorOptions;
  /** Resolves judge models; tests pass scripted ones. */
  resolveJudge?: JudgeOptions["resolveModel"];
  /** Clock and commit, fixed in tests. */
  now?: () => Date;
  sha?: () => string;
}

/**
 * The `eval:bench` command. Returns the exit code: 0, or 1 when a trial or a judge call failed to run or the learner
 * simulator invalidated a trial, 2 for bad arguments.
 */
export async function main(argv: string[], deps: CliDeps): Promise<number> {
  const parsed = parseArgs(argv);
  if ("help" in parsed) {
    deps.out(`${USAGE}\n`);
    return 0;
  }
  if ("error" in parsed) {
    deps.err(`${parsed.error}\n\n${USAGE}\n`);
    return 2;
  }
  if (parsed.from !== undefined) {
    const saved = readReport(deps.cwd, parsed.from);
    emit(saved, parsed, parsed.diff ? readReport(deps.cwd, parsed.diff) : undefined, deps);
    return 0;
  }
  if (parsed.rejudge !== undefined) return rejudge(parsed, parsed.rejudge, deps);
  const cases = selectCases(parsed.tier, parsed.cases);
  if (parsed.list) {
    deps.out(`${cases.map((c) => `${parsed.tier === "all" ? `T${c.tier} ` : ""}${c.id.padEnd(48)} ${c.title}`).join("\n")}\n`);
    return 0;
  }
  if (cases.length === 0) {
    deps.err(`No Tier ${parsed.tier} cases match.\n`);
    return 2;
  }
  const baseline = parsed.diff ? readReport(deps.cwd, parsed.diff) : undefined;
  const judge = parsed.judge ? judgeOptions(parsed, parsed.models, deps) : undefined;
  const simulated = cases.some((c) => c.tier === 2);
  const live = [...parsed.models, ...(judge ? [judge.model] : []), ...(simulated ? [parsed.simModel] : [])].some((m) => !m.startsWith("mock:"));
  const runner: RunnerOptions = {
    ...(live ? { catalog: liveCatalog() } : {}),
    prices: parsed.prices,
    turnTimeoutMs: parsed.turnTimeoutMs,
    ...deps.runner,
  };
  const simulator: SimulatorOptions = {
    simModel: parsed.simModel,
    simTimeoutMs: parsed.simTimeoutMs,
    trialTimeoutMs: parsed.trialTimeoutMs,
    ...deps.simulator,
  };
  if (judge && runner.catalog) judge.catalog = runner.catalog;
  const started = (deps.now ?? (() => new Date()))();
  const total = cases.length * parsed.models.length * parsed.trials;
  let done = 0;
  const { trials, budgetExhausted, budgetStopReason } = await runMatrix({
    ...runner,
    cases,
    models: parsed.models,
    effort: parsed.effort,
    trials: parsed.trials,
    maxBudgetUsd: parsed.maxBudgetUsd,
    ...(judge ? { judge } : {}),
    ...(simulated ? { simulator } : {}),
    onTrial: (t: TrialResult) => {
      done++;
      const mark = t.status === "skipped" ? "skip" : t.status === "invalid" ? "INVALID" : t.pass ? "pass" : "FAIL";
      deps.err(`[${done}/${total}] ${mark} ${t.model} ${t.caseId}${t.status === "skipped" ? "" : ` (${t.latencyMs} ms)`}${judgeMark(t)}\n`);
    },
  });
  const report = buildMatrixReport(trials, {
    gitSha: (deps.sha ?? (() => gitSha(deps.cwd)))(),
    timestamp: started.toISOString(),
    tier: parsed.tier,
    trialsPerCase: parsed.trials,
    maxBudgetUsd: parsed.maxBudgetUsd,
    budgetExhausted,
    ...(budgetStopReason ? { budgetStopReason } : {}),
    caseIds: cases.map((c) => c.id),
    ...(judge ? { judge: judgeProvenance(judge, trials) } : {}),
    ...(simulated ? { simModel: parsed.simModel } : {}),
  });
  emit(report, parsed, baseline, deps);
  return trials.some((t) => t.status === "failed" || t.status === "invalid" || t.judge?.status === "failed") ? 1 : 0;
}

/** Published prices come from the providers' model lists, as in the app, for the providers with a key or ChatGPT sign-in. */
export function liveCatalog(keys = liveKeys(), chatgpt = sharedChatGptSession()) {
  return createProviderCatalog({
    keys,
    ...(chatgpt.signature() ? { chatgpt: { token: chatGptTokenFor(chatgpt) } } : {}),
  });
}

function readReport(cwd: string, path: string): MatrixReport {
  const report = JSON.parse(readFileSync(resolve(cwd, path), "utf8")) as MatrixReport;
  if (!report || !Array.isArray(report.trials) || !report.provenance) throw new Error(`${path} isn't an eval:bench report (saved with --out)`);
  return report;
}

/** The judge for a run: the pinned --judge-model, or the default for the models under test. */
function judgeOptions(parsed: CliOptions, modelsUnderTest: string[], deps: CliDeps, saved?: string): JudgeOptions {
  let model = parsed.judgeModel ?? saved;
  if (!model) {
    const chosen = defaultJudgeModel(modelsUnderTest);
    if (chosen.note) deps.err(`${chosen.note}\n`);
    model = chosen.model;
  }
  return { model, prices: parsed.prices, timeoutMs: parsed.judgeTimeoutMs, ...(deps.resolveJudge ? { resolveModel: deps.resolveJudge } : {}) };
}

const judgeMark = (t: TrialResult) => {
  const j = t.judge;
  if (!j) return "";
  if (j.status !== "judged") return ` · judge ${j.status}`;
  return ` · rubric ${j.verdicts.filter((v) => v.pass).length}/${j.verdicts.length}`;
};

function emit(report: MatrixReport, parsed: CliOptions, baseline: MatrixReport | undefined, deps: CliDeps) {
  if (parsed.out) writeFileSync(resolve(deps.cwd, parsed.out), `${JSON.stringify(report, null, 2)}\n`);
  if (parsed.html) {
    writeFileSync(resolve(deps.cwd, parsed.html), renderHtmlScorecard(report));
    deps.err(`HTML scorecard written to ${resolve(deps.cwd, parsed.html)}\n`);
  }
  if (parsed.json) deps.out(`${JSON.stringify(report, null, 2)}\n`);
  else deps.out(`${formatMatrix(report)}\n${baseline ? `\n${formatDiff(baseline, report)}\n` : ""}`);
}

/**
 * `--rejudge <run.json>`: judges a saved run's transcripts again with today's rubrics (and the given or saved judge),
 * keeping every tutor result as it was. Returns 1 when a judge call failed.
 */
async function rejudge(parsed: CliOptions, path: string, deps: CliDeps): Promise<number> {
  const saved = readReport(deps.cwd, path);
  const baseline = parsed.diff ? readReport(deps.cwd, parsed.diff) : undefined;
  const judge = judgeOptions(parsed, [...new Set(saved.trials.map((t) => t.model))], deps, saved.provenance.judge?.model);
  if (!judge.model.startsWith("mock:")) judge.catalog = deps.runner?.catalog ?? liveCatalog();
  const total = saved.trials.length;
  let done = 0;
  const { trials, provenance } = await rejudgeTrials(saved, {
    cases: allCases,
    judge,
    maxBudgetUsd: parsed.maxBudgetUsd,
    from: path,
    gitSha: (deps.sha ?? (() => gitSha(deps.cwd)))(),
    now: (deps.now ?? (() => new Date()))(),
    onTrial: (t) => {
      done++;
      if (t.judge) deps.err(`[${done}/${total}] ${t.model} ${t.caseId}${judgeMark(t)}${rubricMisses(t) ? ` (${rubricMisses(t)})` : ""}\n`);
    },
  });
  const report = buildMatrixReport(trials, { ...saved.provenance, judge: provenance });
  emit(report, parsed, baseline, deps);
  return trials.some((t) => t.judge?.status === "failed") ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    // pnpm runs package scripts from the package; paths on the command line are the caller's.
    cwd: process.env.INIT_CWD ?? process.cwd(),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
