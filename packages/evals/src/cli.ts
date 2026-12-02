import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createProviderCatalog, reasoningEfforts, type ReasoningEffort } from "@mivra/server/eval-runtime";
import { selectCases } from "./cases/index.js";
import { buildMatrixReport, formatDiff, formatMatrix } from "./report.js";
import { runMatrix, type RunnerOptions } from "./runner.js";
import type { MatrixReport, TrialResult } from "./types.js";

/**
 * `pnpm eval:bench`: runs the Tier 1 cases against each model and prints them side by side (issue #168).
 * Live models are called with the keys in the environment (OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY) and
 * cost money; `mock:reference` and `mock:silent` are scripted and free.
 */

const USAGE = `Usage: pnpm eval:bench --models <id,id,...> [options]

  --models <ids>          Models as "<provider>:<model-id>" (e.g. openrouter:anthropic/claude-sonnet-5.5), comma-separated.
                          mock:reference and mock:silent are scripted models that need no key.
  --tier <n>              Case tier to run (default 1; only Tier 1 exists yet).
  --effort <level>        Reasoning effort for every model: ${reasoningEfforts.join(", ")} or default (default).
  --trials <k>            Runs of each case per model (default 1).
  --cases <prefixes>      Only cases whose id starts with one of these, comma-separated (e.g. grounding/,memory/goal).
  --max-budget-usd <n>    Stop starting trials once this much has been spent (from usage_records). A call with no
                          known cost also stops the run, since the spend can't be counted: price it with --price.
  --price <id=in/out>     A price in US dollars per million tokens for a model the catalog doesn't price. Repeatable.
  --json                  Print the full report as JSON instead of the table.
  --out <file>            Also save the full JSON report to a file (a baseline for --diff).
  --diff <baseline.json>  Compare with a saved report.
  --list                  List the cases and exit.`;

export interface CliOptions {
  tier: number;
  models: string[];
  effort: ReasoningEffort | null;
  trials: number;
  cases: string[];
  maxBudgetUsd: number | null;
  prices: Record<string, { input: number; output: number }>;
  json: boolean;
  out?: string;
  diff?: string;
  list: boolean;
}

/** Parses the arguments, or returns the reason they're wrong. */
export function parseArgs(argv: string[]): CliOptions | { error: string } | { help: true } {
  const options: CliOptions = { tier: 1, models: [], effort: null, trials: 1, cases: [], maxBudgetUsd: null, prices: {}, json: false, list: false };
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
      else if (arg === "--tier") options.tier = Number(value());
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
      else if (arg === "--list") options.list = true;
      else return { error: `Unknown argument ${arg}` };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  if (!Number.isInteger(options.tier) || options.tier < 0) return { error: "--tier must be a whole number" };
  if (!Number.isInteger(options.trials) || options.trials < 1) return { error: "--trials must be at least 1" };
  if (options.maxBudgetUsd !== null && !(options.maxBudgetUsd >= 0)) return { error: "--max-budget-usd must be a number of dollars" };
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
  /** Clock and commit, fixed in tests. */
  now?: () => Date;
  sha?: () => string;
}

/** The `eval:bench` command. Returns the exit code: 0, or 1 when a trial failed to run, 2 for bad arguments. */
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
  const cases = selectCases(parsed.tier, parsed.cases);
  if (parsed.list) {
    deps.out(`${cases.map((c) => `${c.id.padEnd(48)} ${c.title}`).join("\n")}\n`);
    return 0;
  }
  if (cases.length === 0) {
    deps.err(`No Tier ${parsed.tier} cases match.\n`);
    return 2;
  }
  const baseline = parsed.diff ? (JSON.parse(readFileSync(resolve(deps.cwd, parsed.diff), "utf8")) as MatrixReport) : undefined;
  const live = parsed.models.some((m) => !m.startsWith("mock:"));
  const env = process.env;
  const runner: RunnerOptions = {
    // Published prices come from the providers' model lists, as in the app.
    ...(live ? { catalog: createProviderCatalog({ keys: { ...(env.OPENROUTER_API_KEY ? { openrouter: env.OPENROUTER_API_KEY } : {}), ...(env.ANTHROPIC_API_KEY ? { anthropic: env.ANTHROPIC_API_KEY } : {}), ...(env.OPENAI_API_KEY ? { openai: env.OPENAI_API_KEY } : {}) } }) } : {}),
    prices: parsed.prices,
    ...deps.runner,
  };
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
    onTrial: (t: TrialResult) => {
      done++;
      const mark = t.status === "skipped" ? "skip" : t.pass ? "pass" : "FAIL";
      deps.err(`[${done}/${total}] ${mark} ${t.model} ${t.caseId}${t.status === "skipped" ? "" : ` (${t.latencyMs} ms)`}\n`);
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
  });
  if (parsed.out) writeFileSync(resolve(deps.cwd, parsed.out), `${JSON.stringify(report, null, 2)}\n`);
  if (parsed.json) deps.out(`${JSON.stringify(report, null, 2)}\n`);
  else deps.out(`${formatMatrix(report)}\n${baseline ? `\n${formatDiff(baseline, report)}\n` : ""}`);
  return trials.some((t) => t.status === "failed") ? 1 : 0;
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
