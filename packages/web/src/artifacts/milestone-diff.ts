import { normaliseOutput, type ArtifactView, type MilestoneCaseResult } from "@mivra/protocol";

export type MilestoneView = Extract<ArtifactView, { kind: "project_milestone" }>;

export interface DiffLine {
  kind: "same" | "expected" | "actual";
  text: string;
}

/** Upper bound on LCS DP table cells so large program outputs never stall the browser. */
const MAX_LCS_CELLS = 40_000;

const splitLines = (text: string): string[] => (text === "" ? [] : text.split("\n"));

/**
 * Line-by-line expected-vs-actual diff after `normaliseOutput` (matching the server grader). Uses LCS for
 * typical outputs and falls back to common-prefix/suffix comparison when outputs are very large.
 */
export function diffOutputLines(expected: string, actual: string): DiffLine[] {
  const exp = splitLines(normaliseOutput(expected));
  const act = splitLines(normaliseOutput(actual));
  if (exp.length === 0 && act.length === 0) return [];

  // Trim shared prefix and suffix first to keep the DP small and fast.
  let prefix = 0;
  while (prefix < exp.length && prefix < act.length && exp[prefix] === act[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < exp.length - prefix &&
    suffix < act.length - prefix &&
    exp[exp.length - 1 - suffix] === act[act.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midExp = exp.slice(prefix, exp.length - suffix);
  const midAct = act.slice(prefix, act.length - suffix);

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) out.push({ kind: "same", text: exp[i]! });

  if (midExp.length === 0) {
    for (const line of midAct) out.push({ kind: "actual", text: line });
  } else if (midAct.length === 0) {
    for (const line of midExp) out.push({ kind: "expected", text: line });
  } else if (midExp.length * midAct.length <= MAX_LCS_CELLS) {
    const m = midExp.length;
    const n = midAct.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * width + j] =
          midExp[i] === midAct[j]
            ? dp[(i + 1) * width + (j + 1)]! + 1
            : Math.max(dp[(i + 1) * width + j]!, dp[i * width + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midExp[i] === midAct[j]) {
        out.push({ kind: "same", text: midExp[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        out.push({ kind: "expected", text: midExp[i]! });
        i++;
      } else {
        out.push({ kind: "actual", text: midAct[j]! });
        j++;
      }
    }
    while (i < m) out.push({ kind: "expected", text: midExp[i++]! });
    while (j < n) out.push({ kind: "actual", text: midAct[j++]! });
  } else {
    for (const line of midExp) out.push({ kind: "expected", text: line });
    for (const line of midAct) out.push({ kind: "actual", text: line });
  }

  for (let i = exp.length - suffix; i < exp.length; i++) out.push({ kind: "same", text: exp[i]! });
  return out;
}

const MAX_PROMPT_EXCERPT_CHARS = 160;
const MAX_PROMPT_CASES = 3;

const clipInline = (text: string, max = MAX_PROMPT_EXCERPT_CHARS): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "(nothing)";
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

const ERROR_SUMMARY: Record<NonNullable<MilestoneCaseResult["error"]>, string> = {
  timeout: "timed out",
  output_limit: "exceeded the output limit",
  start_failed: "command failed to start",
  no_run_output_command: "missing --run-output command",
};

const REVIEW_LABELS = [
  ["noHardCodedOutputs", "Computes its output"],
  ["concept", "Shows the milestone's concept"],
  ["quality", "Code quality"],
] as const;

/**
 * Builds a concise, structured prompt for the course tutor drawer asking for a small in-browser JS/Python
 * `code_exercise` practice drill targeting a failed milestone's concept and failure mode.
 */
export function buildPracticePrompt(view: MilestoneView): string {
  const { spec, latestAttempt, latestReview } = view;
  const failures: string[] = [];

  const grade = latestAttempt?.grade;
  const results = latestAttempt?.answer.results;
  if (grade && !grade.correct) {
    for (let i = 0; i < grade.cases.length && failures.length < MAX_PROMPT_CASES; i++) {
      const graded = grade.cases[i]!;
      if (graded.passed) continue;
      const testCase = spec.cases[graded.case ?? i];
      if (!testCase || testCase.withdrawn) continue;
      const result = results?.[i];
      if (!result) {
        failures.push(`- Case "${testCase.name}" failed`);
      } else if (result.error) {
        failures.push(`- Case "${testCase.name}": ${ERROR_SUMMARY[result.error]}`);
      } else {
        const exitNote = result.exitCode !== 0 && result.exitCode !== null ? ` (exit code ${result.exitCode})` : "";
        failures.push(
          `- Case "${testCase.name}"${exitNote}: expected "${clipInline(testCase.expected)}", got "${clipInline(result.stdout)}"`,
        );
      }
    }
  }

  if (latestReview && !latestReview.review.approved) {
    for (const [key, label] of REVIEW_LABELS) {
      if (!latestReview.review[key].passed) {
        failures.push(`- Code review (${label}): ${clipInline(latestReview.review[key].note, 200)}`);
      }
    }
  }

  const lines = [
    `I'm stuck on milestone "${spec.title}" (concept: ${spec.concept}). Give me a small, focused in-browser JavaScript or Python practice drill (code_exercise) to practise this concept and the failure mode below, without giving away the milestone solution.`,
  ];
  if (failures.length > 0) {
    lines.push("", "What failed:", ...failures);
  }
  return lines.join("\n");
}
