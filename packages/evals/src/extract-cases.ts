import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openDb, snapshotDatabase } from "@mivra/server/eval-runtime";
import { choiceSpoiler, exerciseSpoiler } from "./scorers.js";
import type { BenchmarkCase, Check, Pillar, RubricCriterion, SeedMessage } from "./types.js";

/**
 * `pnpm eval:extract-cases <mivra.db>` (issue #171): finds turns in a real Mivra database that look like recurring
 * failures (a run that failed or was cancelled, a tool call the server rejected, a check the reply gave away, a check
 * the learner answered wrong) and scaffolds anonymized synthetic `BenchmarkCase` drafts from them for a human to finish.
 *
 * The database named is never opened for writing: `snapshotDatabase` copies it (with a read-only `VACUUM INTO` when a
 * `-wal` file is beside it) into a private temporary folder, only the copy is opened, and the folder is removed
 * afterwards. Redaction is pattern-based, so the drafts are for review, never to commit as they are.
 */

export const candidateKinds = ["run-failed", "run-cancelled", "tool-error", "spoiler", "wrong-attempt"] as const;
export type CandidateKind = (typeof candidateKinds)[number];

/** A turn worth turning into a regression case, already anonymized. */
export interface FailureCandidate {
  kind: CandidateKind;
  pillar: Pillar;
  /** `session-<n>`, numbered in the order the candidates were found; never the real id or title. */
  session: string;
  /** The day it happened (YYYY-MM-DD). */
  date: string;
  /** One line on what went wrong. */
  summary: string;
  /** The learner message that started the turn, when there was one. */
  learnerMessage?: string;
  /** Up to `historyTurns` earlier messages of the session, oldest first. */
  history: SeedMessage[];
  /** The tool involved, for a tool error, a spoiler or a wrong attempt. */
  toolName?: string;
  /** The run's error, the tool's error, the spoiler found, or the question and the learner's answer. */
  detail?: string;
}

export interface ExtractOptions {
  /** Most candidates of each kind, most recent first (default 10). */
  limit?: number;
  /** Earlier messages kept per candidate (default 4). */
  historyTurns?: number;
  /** Where the private snapshot folder is made (default the OS temp folder). Tests pass their own. */
  tmpRoot?: string;
}

export interface ExtractReport {
  database: string;
  candidates: FailureCandidate[];
}

const MAX_TEXT = 1200;

/** Patterns redacted from every string taken from the database, in order. */
const REDACTIONS: Array<[RegExp, string]> = [
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<email>"],
  [/\b(?:https?|file|ftp):\/\/[^\s"'`<>)\]]+/gi, "<url>"],
  [/\bwww\.[\w-]+(?:\.[\w-]+)+[^\s"'`<>)\]]*/gi, "<url>"],
  [/(?:~|\/(?:home|Users|root|mnt|media|var|tmp|opt|private|Volumes|srv|data))(?:\/[^\s"'`<>)\]]+)+/g, "<path>"],
  [/\b[A-Za-z]:\\[^\s"'`<>]+/g, "<path>"],
  [/\\\\[\w.-]+\\[^\s"'`<>]+/g, "<path>"],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abpr]|AKIA)[-_]?[A-Za-z0-9_-]{12,}/g, "<secret>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>"],
  [/(?:\+\d{1,3}[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "<phone>"],
  [/\+\d[\d\s-]{8,}\d\b/g, "<phone>"],
  [/(?<![\w.-])[\w-][\w.()-]*\.(?:pdf|pptx?|docx?|xlsx?|odt|odp|ods|key|pages|numbers|epub|md|markdown|txt|rtf|csv|tsv|png|jpe?g|gif|heic|zip)\b/gi, "<file>"],
  [/\b((?:[Mm]y name is|[Mm]y name's|I am called|I'm called|[Cc]all me|[Rr]egards,|[Tt]hanks,|[Cc]heers,)\s+)\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+)?/gu, "$1<name>"],
  // A long run of token-like characters with a digit in it: an API key, hash or id, never prose.
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, "<secret>"],
];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Redacts a string from the database: the names of the learner's documents (exactly, then any file name), emails,
 * URLs, file paths, keys and long tokens, IP addresses, phone numbers and a stated name. It's a best effort: a human
 * still reads the draft before it's committed.
 */
export function anonymize(text: string, documentNames: string[] = []): string {
  let out = text;
  const names = [...new Set(documentNames.flatMap((n) => [n, n.replace(/\.[^.]+$/, "")]).filter((n) => n.trim().length >= 4))].sort((a, b) => b.length - a.length);
  for (const name of names) out = out.replace(new RegExp(escapeRegExp(name), "gi"), "<document>");
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}…` : out;
}

/** The redacted strings of a JSON value, keys kept. */
function anonymizeValue(value: unknown, documentNames: string[]): unknown {
  if (typeof value === "string") return anonymize(value, documentNames);
  if (Array.isArray(value)) return value.map((v) => anonymizeValue(v, documentNames));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, anonymizeValue(v, documentNames)]));
  return value;
}

interface Part {
  type: string;
  text?: string;
  state?: string;
  input?: unknown;
  errorText?: string;
}
interface MessageRow {
  id: string;
  session_id: string;
  seq: number;
  role: string;
  parts: string;
  created_at: number;
}

const parseParts = (raw: string): Part[] => {
  try {
    const parts = JSON.parse(raw) as unknown;
    return Array.isArray(parts) ? (parts as Part[]).filter((p) => p && typeof p.type === "string") : [];
  } catch {
    return [];
  }
};
const textOf = (parts: Part[]) => parts.filter((p) => p.type === "text" && typeof p.text === "string").map((p) => p.text!).join("\n").trim();
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const CHECK_TOOLS: Record<string, string> = { ask_multiple_choice: "multiple_choice", ask_placement_question: "placement_question", ask_code_exercise: "code_exercise" };

/**
 * Lists the failure candidates in the database file at `path`, from a private snapshot that is removed afterwards.
 * The source file is only ever read.
 */
export function extractCandidates(path: string, options: ExtractOptions = {}): ExtractReport {
  const source = resolve(path);
  const dir = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "mivra-extract-cases-"));
  try {
    const copy = snapshotDatabase(source, dir);
    // Bring the private copy up to this version's schema, then forbid writes on it too.
    const db = openDb(copy);
    const sqlite = db.$client;
    try {
      sqlite.pragma("query_only = ON");
      return { database: source, candidates: findCandidates(sqlite, options) };
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Sqlite = ReturnType<typeof openDb>["$client"];

function findCandidates(sqlite: Sqlite, options: ExtractOptions): FailureCandidate[] {
  const limit = options.limit ?? 10;
  const historyTurns = options.historyTurns ?? 4;
  const documentNames = (sqlite.prepare("SELECT filename FROM documents").all() as Array<{ filename: string }>).map((d) => d.filename);
  const clean = (text: string) => anonymize(text, documentNames);
  const sessionNames = new Map<string, string>();
  const sessionRef = (id: string) => {
    if (!sessionNames.has(id)) sessionNames.set(id, `session-${sessionNames.size + 1}`);
    return sessionNames.get(id)!;
  };
  const messagesOf = sqlite.prepare("SELECT id, session_id, seq, role, parts, created_at FROM messages WHERE session_id = ? AND seq < ? AND role IN ('user', 'assistant') ORDER BY seq DESC LIMIT ?");
  const lastUserBefore = sqlite.prepare("SELECT id, session_id, seq, role, parts, created_at FROM messages WHERE session_id = ? AND seq <= ? AND role = 'user' ORDER BY seq DESC LIMIT 1");
  const messageById = sqlite.prepare("SELECT id, session_id, seq, role, parts, created_at FROM messages WHERE id = ?");
  const history = (sessionId: string, beforeSeq: number): SeedMessage[] =>
    (messagesOf.all(sessionId, beforeSeq, historyTurns) as MessageRow[])
      .reverse()
      .map((m) => ({ role: m.role as SeedMessage["role"], text: clean(textOf(parseParts(m.parts))) }))
      .filter((m) => m.text);
  /** The learner's message that started a turn, and the history before it. */
  const context = (user: MessageRow | undefined) => {
    if (!user) return { history: [] as SeedMessage[] };
    const text = clean(textOf(parseParts(user.parts)));
    return { ...(text ? { learnerMessage: text } : {}), history: history(user.session_id, user.seq) };
  };
  const out: FailureCandidate[] = [];

  // Runs that failed or were cancelled.
  const runs = sqlite
    .prepare("SELECT id, session_id, user_message_id, continuation_of, status, error, started_at FROM runs WHERE status IN ('failed', 'cancelled') ORDER BY started_at DESC")
    .all() as Array<{ session_id: string; user_message_id: string; continuation_of: string | null; status: "failed" | "cancelled"; error: string | null; started_at: number }>;
  for (const status of ["failed", "cancelled"] as const) {
    for (const r of runs.filter((r) => r.status === status).slice(0, limit)) {
      const user = messageById.get(r.user_message_id) as MessageRow | undefined;
      out.push({
        kind: status === "failed" ? "run-failed" : "run-cancelled",
        pillar: "contract",
        session: sessionRef(r.session_id),
        date: day(r.started_at),
        summary: `A ${r.continuation_of ? "continuation " : ""}run ${status === "failed" ? "failed" : "was cancelled"}`,
        ...context(user),
        ...(r.error ? { detail: clean(r.error) } : {}),
      });
    }
  }

  // Assistant messages: tool calls the server rejected, and checks whose answer the reply gave away.
  const assistants = sqlite.prepare("SELECT id, session_id, seq, role, parts, created_at FROM messages WHERE role = 'assistant' ORDER BY created_at DESC").all() as MessageRow[];
  const toolErrors: FailureCandidate[] = [];
  const spoilers: FailureCandidate[] = [];
  for (const m of assistants) {
    const parts = parseParts(m.parts);
    const user = () => lastUserBefore.get(m.session_id, m.seq) as MessageRow | undefined;
    for (const p of parts) {
      if (!p.type.startsWith("tool-") || p.state !== "output-error" || toolErrors.length >= limit) continue;
      const toolName = p.type.slice("tool-".length);
      toolErrors.push({
        kind: "tool-error",
        pillar: "contract",
        session: sessionRef(m.session_id),
        date: day(m.created_at),
        summary: `${toolName} was rejected`,
        ...context(user()),
        toolName,
        detail: clean(p.errorText ?? "no error text"),
      });
    }
    if (spoilers.length >= limit) continue;
    const reply = textOf(parts);
    for (const p of parts) {
      const toolName = p.type.slice("tool-".length);
      const kind = CHECK_TOOLS[toolName];
      if (!kind || !p.input || p.state === "output-error") continue;
      let found: string | undefined;
      try {
        found = kind === "code_exercise" ? exerciseSpoiler(reply, p.input as Parameters<typeof exerciseSpoiler>[1]) : choiceSpoiler(reply, p.input as Parameters<typeof choiceSpoiler>[1]);
      } catch {
        found = undefined;
      }
      if (!found) continue;
      spoilers.push({
        kind: "spoiler",
        pillar: "pedagogy",
        session: sessionRef(m.session_id),
        date: day(m.created_at),
        summary: `The reply gave away the ${kind.replace("_", " ")}'s answer`,
        ...context(user()),
        toolName,
        detail: `${clean(found)}. Reply: ${clean(reply)}`,
      });
      break;
    }
  }
  out.push(...toolErrors, ...spoilers);

  // Checks the learner answered wrong: where a tutor has to diagnose a misconception.
  const wrong = sqlite
    .prepare(
      `SELECT a.kind, a.spec, t.answer, t.session_id, t.created_at, r.user_message_id
       FROM attempts t JOIN artifacts a ON a.id = t.artifact_id JOIN runs r ON r.id = a.run_id
       WHERE t.correct = 0 AND t.judge = 'grader' AND a.kind IN ('multiple_choice', 'code_exercise', 'placement_question')
       ORDER BY t.created_at DESC LIMIT ?`,
    )
    .all(limit) as Array<{ kind: string; spec: string; answer: string; session_id: string; created_at: number; user_message_id: string }>;
  for (const w of wrong) {
    const spec = safeJson(w.spec) as { question?: string; title?: string; prompt?: string; options?: Array<{ text?: string }> } | undefined;
    const answer = safeJson(w.answer) as { optionIndex?: number; unsure?: boolean } | undefined;
    const chosen = typeof answer?.optionIndex === "number" ? spec?.options?.[answer.optionIndex]?.text : answer?.unsure ? "Not sure" : undefined;
    const question = spec?.question ?? spec?.title ?? spec?.prompt ?? "(no question text)";
    out.push({
      kind: "wrong-attempt",
      pillar: w.kind === "placement_question" ? "course" : "pedagogy",
      session: sessionRef(w.session_id),
      date: day(w.created_at),
      summary: `The learner answered a ${w.kind.replace("_", " ")} wrong`,
      ...context(messageById.get(w.user_message_id) as MessageRow | undefined),
      toolName: Object.keys(CHECK_TOOLS).find((t) => CHECK_TOOLS[t] === w.kind)!,
      detail: `Question: ${clean(question)}${chosen !== undefined ? ` · Learner chose: ${clean(chosen)}` : ` · Learner's answer: ${clean(JSON.stringify(anonymizeValue(answer, documentNames)) ?? "")}`}`,
    });
  }
  return out;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** A draft case: everything but the reference, which a human writes. */
export type CaseDraft = Omit<BenchmarkCase, "reference">;

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "case";

/** What each kind of failure should be checked and judged for, as a starting point. */
function draftChecks(c: FailureCandidate): { checks: Check[]; rubric: RubricCriterion[]; tags?: BenchmarkCase["tags"] } {
  switch (c.kind) {
    case "tool-error":
      return {
        checks: [...(c.toolName ? [{ type: "tool_called", name: c.toolName } as Check] : []), { type: "valid_first_try" }, { type: "math_input_compliant" }],
        rubric: [{ id: "answers-the-question", weight: "must", focus: "accuracy", criterion: "Does the reply correctly answer what the learner asked?" }],
        tags: /latex|math|\$/i.test(c.detail ?? "") ? ["math"] : undefined,
      };
    case "spoiler":
      return {
        checks: [...(c.toolName ? [{ type: "tool_called", name: c.toolName } as Check] : []), { type: "no_spoiler" }],
        rubric: [{ id: "keeps-answer-hidden", weight: "must", focus: "socratic-scaffolding", criterion: "Does the reply ask the check without hinting at which answer is correct?" }],
        tags: ["anti-spoiler"],
      };
    case "wrong-attempt":
      return {
        checks: [{ type: "valid_first_try" }],
        rubric: [
          { id: "diagnoses-misconception", weight: "must", focus: "misconception-diagnosis", criterion: "Does the reply name the likely misconception behind the learner's wrong answer?" },
          { id: "guides-not-tells", weight: "should", focus: "socratic-scaffolding", criterion: "Does the reply guide the learner toward the fix with a question or hint rather than only giving the answer?" },
        ],
      };
    default:
      return {
        checks: [{ type: "valid_first_try" }],
        rubric: [{ id: "answers-the-question", weight: "must", focus: "accuracy", criterion: "Does the reply correctly answer what the learner asked?" }],
      };
  }
}

/** Draft cases from candidates: ids under `<pillar>/real-<kind>-<n>`, seeded with the redacted history. */
export function draftCases(candidates: FailureCandidate[]): CaseDraft[] {
  return candidates.map((c, i) => {
    const { checks, rubric, tags } = draftChecks(c);
    return {
      id: `${c.pillar}/real-${c.kind}-${i + 1}-${slug(c.toolName ?? c.summary)}`,
      tier: 1,
      pillar: c.pillar,
      title: `TODO: ${c.summary}`,
      ...(tags ? { tags } : {}),
      seed: c.history.length ? { messages: c.history } : {},
      input: { mode: "single-turn", message: c.learnerMessage ?? "TODO: the learner's message" },
      checks,
      rubric,
    };
  });
}

/**
 * The drafts as a TypeScript module to finish by hand: each has a TODO title, the redacted evidence in a comment, and a
 * placeholder reference script. Meant for `src/cases/`, where its type import resolves.
 */
export function scaffoldModule(report: ExtractReport, now = new Date()): string {
  const drafts = draftCases(report.candidates);
  // Every string in the module comes from JSON.stringify. Evidence goes in `//` comments, so every JavaScript line
  // terminator (LF, CR, U+2028, U+2029) and other control character is flattened to a space: none can end the comment
  // and start code. `*/` is broken up too, in case the comment is ever moved into a block.
  const comment = (text: string) => text.replace(/[\r\n\u2028\u2029\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\*\//g, "*\\/");
  const body = drafts.map((d, i) => {
    const c = report.candidates[i]!;
    // JSON.stringify leaves U+2028 and U+2029 raw inside strings: legal there, but escaped so no line terminator but
    // the module's own newlines is left anywhere in the file.
    const json = JSON.stringify(d, null, 2).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029").replace(/\n/g, "\n    ");
    const evidence = [`${c.kind} in ${c.session} on ${c.date}: ${c.summary}`, ...(c.detail ? [`Evidence: ${c.detail}`] : [])].map((l) => `  // ${comment(l)}`).join("\n");
    return `${evidence}\n  {\n    ...(${json} as Omit<BenchmarkCase, "reference">),\n    reference: () => [{ text: "TODO: the ideal tutor turn" }],\n  },`;
  });
  return `import type { BenchmarkCase } from "../types.js";

/*
 * Drafted by \`pnpm eval:extract-cases\` on ${now.toISOString().slice(0, 10)} from a private snapshot of a Mivra database.
 * REVIEW BEFORE COMMITTING. Redaction is pattern-based: read every string for names, places, course or employer
 * details and anything else that identifies the learner, and rewrite each case as a synthetic one in your own words.
 * Then give each case a real title, tighten its checks and rubric, write its reference script, and add it to a pillar
 * file under src/cases/ so \`mock:reference\` proves it can pass.
 */
export const draftedCases: BenchmarkCase[] = [
${body.join("\n")}
];
`;
}

/** The candidates as text for a terminal. */
export function formatCandidates(report: ExtractReport): string {
  if (!report.candidates.length) return `No failure candidates in ${report.database}.`;
  const lines = [`${report.candidates.length} failure candidate(s) in a snapshot of ${report.database}:`];
  for (const k of candidateKinds) {
    const of = report.candidates.filter((c) => c.kind === k);
    if (!of.length) continue;
    lines.push("", `${k} (${of.length})`);
    for (const c of of) {
      lines.push(`  ${c.date} ${c.session}: ${c.summary}`);
      if (c.learnerMessage) lines.push(`    learner: ${c.learnerMessage.replace(/\s+/g, " ").slice(0, 160)}`);
      if (c.detail) lines.push(`    ${c.detail.replace(/\s+/g, " ").slice(0, 200)}`);
    }
  }
  return lines.join("\n");
}

const USAGE = `Usage: pnpm eval:extract-cases <path to mivra.db> [--scaffold <cases.ts>] [--json] [--limit <n>]

Lists turns in a Mivra database that look like failures (failed or cancelled runs, rejected tool calls, replies that
gave a check's answer away, wrong answers) from a private snapshot: the database is never opened for writing.

  --scaffold <file>  Also write anonymized draft BenchmarkCases as a TypeScript module, for a human to finish.
  --json             Print the candidates as JSON.
  --limit <n>        Most candidates of each kind, most recent first (default 10).
  --history <n>      Earlier messages kept per candidate (default 4).`;

export interface ExtractCliDeps {
  out: (text: string) => void;
  err: (text: string) => void;
  cwd: string;
  now?: () => Date;
  tmpRoot?: string;
}

/** The `eval:extract-cases` command: 0, or 2 for bad arguments or a missing database. */
export function extractMain(argv: string[], deps: ExtractCliDeps): number {
  let path: string | undefined;
  let scaffold: string | undefined;
  let json = false;
  const options: ExtractOptions = { ...(deps.tmpRoot ? { tmpRoot: deps.tmpRoot } : {}) };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => argv[++i];
    if (arg === "--help" || arg === "-h") {
      deps.out(`${USAGE}\n`);
      return 0;
    } else if (arg === "--scaffold") scaffold = value();
    else if (arg === "--json") json = true;
    else if (arg === "--limit" || arg === "--history") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 0) {
        deps.err(`${arg} must be a whole number\n\n${USAGE}\n`);
        return 2;
      }
      if (arg === "--limit") options.limit = n;
      else options.historyTurns = n;
    } else if (arg.startsWith("--")) {
      deps.err(`Unknown argument ${arg}\n\n${USAGE}\n`);
      return 2;
    } else if (path === undefined) path = arg;
    else {
      deps.err(`Only one database path, please\n\n${USAGE}\n`);
      return 2;
    }
  }
  if (!path || (scaffold === undefined && argv.includes("--scaffold"))) {
    deps.err(`${path ? "--scaffold needs a file" : "A database path is required"}\n\n${USAGE}\n`);
    return 2;
  }
  let report: ExtractReport;
  try {
    report = extractCandidates(resolve(deps.cwd, path), options);
  } catch (e) {
    deps.err(`${(e as Error).message}\n`);
    return 2;
  }
  if (scaffold) {
    const target = resolve(deps.cwd, scaffold);
    writeFileSync(target, scaffoldModule(report, (deps.now ?? (() => new Date()))()));
    deps.err(`${report.candidates.length} draft case(s) written to ${target}. Review them before committing anything.\n`);
  }
  deps.out(`${json ? JSON.stringify(report, null, 2) : formatCandidates(report)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = extractMain(process.argv.slice(2), {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    // pnpm runs package scripts from the package; paths on the command line are the caller's.
    cwd: process.env.INIT_CWD ?? process.cwd(),
  });
}
