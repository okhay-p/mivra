import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ModelMessage } from "ai";
import Database from "better-sqlite3";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { openDb, type Db } from "../db/client.js";
import * as schema from "../db/schema.js";
import { coreCourse } from "../plugins/core-course.js";
import { coreLearning } from "../plugins/core-learning.js";
import { coreMemory } from "../plugins/core-memory.js";
import { coreNotes } from "../plugins/core-notes.js";
import { coreRoadmap } from "../plugins/core-roadmap.js";
import { createCapabilityRegistry } from "../runtime/capabilities.js";
import { MAX_TRANSCRIPT_CHARS } from "../runtime/transcript-budget.js";
import { assembleTurnContext, modelConversation, systemInstructions, type TurnContextSources } from "../runtime/turn-runner.js";
import { createKnowledgeStore } from "../store/knowledge-store.js";
import { createLessonStore } from "../store/lesson-store.js";
import { createNoteStore } from "../store/note-store.js";
import { createRoadmapStore } from "../store/roadmap-store.js";
import { createSessionStore } from "../store/session-store.js";

/**
 * Context replay eval: replays every chat session's turns through the turn runner's own context assembly
 * (`assembleTurnContext`, the code path a real turn takes) and measures what each turn would send. It works on a
 * private copy of the database and never writes to the one it was given (AGENTS.md).
 *
 * Replay reads the learner's record (memories, evidence, notes, the concept graph, documents) as the database holds
 * it now, not as it was when each turn ran. So it shows what today's context would cost on yesterday's conversations,
 * and whether anything that varies per turn has leaked into the instructions (ADR-009).
 */

/** Sections a turn's context is measured by. `instructions` is the whole instructions text; the next two are part of it. */
export const SECTIONS = ["instructions", "learnerContext", "courseContext", "conceptGraph", "noteExcerpts", "documentExcerpts", "transcriptNote", "transcript"] as const;
export type Section = (typeof SECTIONS)[number];
export type SectionChars = Record<Section, number>;

/** A rough token count: about four characters a token for English text and JSON. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4);

export interface TurnMetrics {
  runId: string;
  continuation: boolean;
  /** The open lesson replayed for this run, when recorded. */
  lessonId?: string;
  /** True for legacy course runs recorded before `runs.lesson_id` existed, when the course has lessons. */
  lessonContextUnknown?: boolean;
  chars: SectionChars;
  /** Everything the model call carries: the instructions plus every message. */
  totalChars: number;
  /** The instructions were byte-identical to the previous turn's; undefined on a session's first turn. */
  instructionsStable?: boolean;
  transcript: { turns: number; droppedTurns: number; keptChars: number };
  retrieval: { notes: number; noteExcerpts: number; documentExcerpts: number; conceptEdges: number };
  /** Summed over the run's model calls, from `usage_records`; absent when none were recorded. */
  usage?: { calls: number; inputTokens: number; cacheReadTokens: number };
}

interface Rate {
  count: number;
  of: number;
  /** count / of, or null when there is nothing to divide by. */
  rate: number | null;
}

export interface Summary {
  turns: number;
  /** Characters by section, summed over turns. */
  chars: SectionChars;
  totalChars: number;
  /** Consecutive turn pairs whose instructions stayed byte-identical. */
  instructionStability: Rate;
  transcriptBudget: { budgetedTurns: number; droppedTurns: number; maxDroppedTurns: number; maxKeptChars: number; budgetChars: number };
  retrieval: {
    /** Turns that injected each kind of retrieved context. */
    notes: Rate;
    documents: Rate;
    conceptGraph: Rate;
    /** Average excerpts or edges, and characters, over the turns that injected them. */
    avgNoteExcerpts: number;
    avgNoteChars: number;
    avgDocumentExcerpts: number;
    avgDocumentChars: number;
    avgConceptEdges: number;
    avgConceptGraphChars: number;
  };
  /** Provider-reported prompt-cache reads over input tokens, across runs that recorded both. */
  cache: { runs: number; inputTokens: number; cacheReadTokens: number; rate: number | null };
  /** Legacy course turns whose open lesson selection was not recorded, so course context may be incomplete. */
  unknownLessonTurns: number;
}

export interface SessionReport extends Summary {
  sessionId: string;
  title: string;
  course: boolean;
  turnMetrics: TurnMetrics[];
}

export interface ContextReplayReport {
  database: string;
  sessions: SessionReport[];
  aggregate: Summary & { sessions: number };
}

export interface ReplayOptions {
  /** Replay only this session. */
  sessionId?: string;
  /** Replay only the most recently updated sessions, at most this many. */
  limit?: number;
}

const emptyChars = (): SectionChars => Object.fromEntries(SECTIONS.map((s) => [s, 0])) as SectionChars;
const rate = (count: number, of: number): Rate => ({ count, of, rate: of > 0 ? count / of : null });
const contentChars = (messages: ModelMessage[]) => messages.reduce((sum, m) => sum + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length), 0);
/** Data rows (one JSON object a line) inside each `<tag>` block. */
const rowsIn = (text: string | undefined, ...tags: string[]) =>
  text ? tags.reduce((sum, tag) => sum + [...text.matchAll(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`, "g"))].reduce((n, m) => n + m[1]!.split("\n").filter((l) => l.startsWith("{")).length, 0), 0) : 0;

/** The model selection a replayed turn uses: the run's own, so reasoning replays as it would have. */
const selectionOf = (run: { model: string | null; endpoint: string | null; effort: string | null }) => ({
  model: run.model ?? "replay:unknown",
  effort: null,
  ...(run.endpoint ? { endpoint: run.endpoint } : {}),
});

/** Replays every chat session in `db` and reports what each turn's context carries. Reads only. */
export async function replayContext(db: Db, options: ReplayOptions = {}): Promise<Omit<ContextReplayReport, "database">> {
  const sources: TurnContextSources = {
    store: createSessionStore(db),
    // The plugins createApp uses by default.
    registry: createCapabilityRegistry([coreLearning, coreMemory, coreCourse, coreRoadmap, coreNotes]),
    lessons: createLessonStore(db),
    roadmaps: createRoadmapStore(db),
    notes: createNoteStore(db),
    knowledge: createKnowledgeStore(db),
  };
  const { store } = sources;
  // Lesson sessions are hidden here: lesson generation assembles its context elsewhere.
  let sessions = store.listSessions();
  if (options.sessionId) sessions = sessions.filter((s) => s.id === options.sessionId);
  if (options.limit !== undefined) sessions = sessions.slice(0, options.limit);

  const reports: SessionReport[] = [];
  for (const session of sessions) {
    const runs = db.select().from(schema.runs).where(eq(schema.runs.sessionId, session.id)).orderBy(asc(schema.runs.startedAt), asc(sql`rowid`)).all();
    if (runs.length === 0) continue;
    const stored = new Map(
      db.select({ id: schema.messages.id, seq: schema.messages.seq, createdAt: schema.messages.createdAt }).from(schema.messages).where(eq(schema.messages.sessionId, session.id)).all().map((m) => [m.id, m]),
    );
    // As a turn loads it: cancelled replies left out.
    const conversation = store.loadMessages(session.id, true);
    const usage = usageByRun(db, runs.map((r) => r.id));

    const turnMetrics: TurnMetrics[] = [];
    const courseHasLessons = session.courseId !== null && (sources.lessons?.listLessons(session.courseId).length ?? 0) > 0;
    let previous: string | undefined;
    const seenUserMessages = new Set<string>();
    for (const run of runs) {
      // What the session held when the run started: everything before its reply, or, for a run that saved none,
      // everything written by the time it started.
      const reply = run.assistantMessageId ? stored.get(run.assistantMessageId) : undefined;
      const before = (m: { id: string }) => {
        const row = stored.get(m.id);
        return row !== undefined && (reply ? row.seq < reply.seq : row.createdAt.getTime() <= run.startedAt.getTime());
      };
      const history = conversation.filter(before);
      if (!history.some((m) => m.role === "user")) continue;
      // A continuation shares its learner message with the run it continues. A failed one gives up its
      // `continuationOf` claim to its retry, so the shared message is what still marks it.
      const continuation = run.continuationOf !== null || seenUserMessages.has(run.userMessageId);
      seenUserMessages.add(run.userMessageId);
      const lessonId = run.lessonId || undefined;
      const lessonContextUnknown = courseHasLessons && run.lessonId === null;
      const assembled = await assembleTurnContext(sources, modelConversation(history, sources, continuation), { sessionId: session.id, selection: selectionOf(run), lessonId });
      const instructions = systemInstructions(assembled.instructions);
      const { sections } = assembled;
      const chars: SectionChars = {
        instructions: instructions.length,
        learnerContext: sections.learnerContext?.length ?? 0,
        courseContext: sections.courseContext?.length ?? 0,
        conceptGraph: sections.conceptGraph?.length ?? 0,
        noteExcerpts: sections.noteExcerpts?.length ?? 0,
        documentExcerpts: sections.documentExcerpts?.length ?? 0,
        transcriptNote: sections.transcriptNote?.length ?? 0,
        transcript: contentChars(sections.transcript),
      };
      turnMetrics.push({
        runId: run.id,
        continuation,
        ...(lessonId ? { lessonId } : {}),
        ...(lessonContextUnknown ? { lessonContextUnknown: true } : {}),
        chars,
        totalChars: instructions.length + contentChars(assembled.messages),
        ...(previous !== undefined ? { instructionsStable: previous === instructions } : {}),
        transcript: assembled.transcript,
        retrieval: {
          notes: assembled.retrieval.noteIds.length,
          noteExcerpts: rowsIn(sections.noteExcerpts, "note_excerpts", "linked_note_excerpts"),
          documentExcerpts: rowsIn(sections.documentExcerpts, "document_excerpts"),
          conceptEdges: assembled.retrieval.conceptEdges,
        },
        ...(usage.has(run.id) ? { usage: usage.get(run.id)! } : {}),
      });
      previous = instructions;
    }
    if (turnMetrics.length === 0) continue;
    reports.push({ sessionId: session.id, title: session.title, course: session.courseId !== null, ...summarise(turnMetrics), turnMetrics });
  }
  return { sessions: reports, aggregate: { sessions: reports.length, ...summarise(reports.flatMap((r) => r.turnMetrics), reports) } };
}

/** Token usage per run, from the usage records' calls (each step and retry is one). */
function usageByRun(db: Db, runIds: string[]): Map<string, NonNullable<TurnMetrics["usage"]>> {
  const result = new Map<string, NonNullable<TurnMetrics["usage"]>>();
  if (runIds.length === 0) return result;
  const rows = db
    .select({ runId: schema.usageRecords.runId, input: schema.usageRecords.inputTokens, cacheRead: schema.usageRecords.inputCacheReadTokens })
    .from(schema.usageRecords)
    .where(inArray(schema.usageRecords.runId, runIds))
    .all();
  for (const row of rows) {
    // A call that didn't report both can't say how much was cached.
    if (row.runId === null || row.input === null || row.cacheRead === null) continue;
    const entry = result.get(row.runId) ?? { calls: 0, inputTokens: 0, cacheReadTokens: 0 };
    entry.calls += 1;
    entry.inputTokens += row.input;
    entry.cacheReadTokens += row.cacheRead;
    result.set(row.runId, entry);
  }
  return result;
}

/**
 * Totals and rates over turns. Instruction stability counts pairs within a session only, so for the aggregate each
 * session's pairs are added up rather than recounted across session boundaries.
 */
function summarise(turns: TurnMetrics[], sessions?: Summary[]): Summary {
  const chars = emptyChars();
  for (const turn of turns) for (const s of SECTIONS) chars[s] += turn.chars[s];
  const pairs = turns.filter((t) => t.instructionsStable !== undefined);
  const stability = sessions
    ? rate(sum(sessions, (s) => s.instructionStability.count), sum(sessions, (s) => s.instructionStability.of))
    : rate(pairs.filter((t) => t.instructionsStable).length, pairs.length);
  const budgeted = turns.filter((t) => t.transcript.droppedTurns > 0);
  const withNotes = turns.filter((t) => t.chars.noteExcerpts > 0);
  const withDocuments = turns.filter((t) => t.chars.documentExcerpts > 0);
  const withGraph = turns.filter((t) => t.chars.conceptGraph > 0);
  const avg = (of: TurnMetrics[], pick: (t: TurnMetrics) => number) => (of.length > 0 ? sum(of, pick) / of.length : 0);
  const used = turns.flatMap((t) => (t.usage ? [t.usage] : []));
  const input = sum(used, (u) => u.inputTokens);
  const cacheRead = sum(used, (u) => u.cacheReadTokens);
  return {
    turns: turns.length,
    chars,
    totalChars: sum(turns, (t) => t.totalChars),
    instructionStability: stability,
    transcriptBudget: {
      budgetedTurns: budgeted.length,
      droppedTurns: sum(turns, (t) => t.transcript.droppedTurns),
      maxDroppedTurns: Math.max(0, ...turns.map((t) => t.transcript.droppedTurns)),
      maxKeptChars: Math.max(0, ...turns.map((t) => t.transcript.keptChars)),
      budgetChars: MAX_TRANSCRIPT_CHARS,
    },
    retrieval: {
      notes: rate(withNotes.length, turns.length),
      documents: rate(withDocuments.length, turns.length),
      conceptGraph: rate(withGraph.length, turns.length),
      avgNoteExcerpts: avg(withNotes, (t) => t.retrieval.noteExcerpts),
      avgNoteChars: avg(withNotes, (t) => t.chars.noteExcerpts),
      avgDocumentExcerpts: avg(withDocuments, (t) => t.retrieval.documentExcerpts),
      avgDocumentChars: avg(withDocuments, (t) => t.chars.documentExcerpts),
      avgConceptEdges: avg(withGraph, (t) => t.retrieval.conceptEdges),
      avgConceptGraphChars: avg(withGraph, (t) => t.chars.conceptGraph),
    },
    cache: { runs: used.length, inputTokens: input, cacheReadTokens: cacheRead, rate: input > 0 ? cacheRead / input : null },
    unknownLessonTurns: turns.filter((t) => t.lessonContextUnknown).length,
  };
}

function sum<T>(items: T[], pick: (item: T) => number) {
  return items.reduce((total, item) => total + pick(item), 0);
}

/**
 * Copies the database at `source` into `dir` without writing to it. A database with a `-wal` file may be in use, so
 * SQLite itself copies it (read-only, `VACUUM INTO`), which takes a consistent snapshot, WAL included; like any reader,
 * it marks its read in the shared-memory `-shm` file, which holds locks, not data. Without one,
 * everything is in the main file, which is copied as bytes: opening it, even read-only, could leave `-wal` and `-shm`
 * files beside it.
 */
export function snapshotDatabase(source: string, dir: string): string {
  if (!existsSync(source) || !statSync(source).isFile()) throw new Error(`No database at ${source}`);
  // SQLite keeps the WAL beside the real file, not beside a link to it.
  source = realpathSync(source);
  const target = join(dir, "replay.db");
  if (existsSync(`${source}-wal`)) {
    const sqlite = new Database(source, { readonly: true, fileMustExist: true });
    try {
      sqlite.prepare("VACUUM INTO ?").run(target);
    } finally {
      sqlite.close();
    }
  } else copyFileSync(source, target);
  return target;
}

/**
 * Replays the database file at `path`: snapshots it into a private temporary folder, brings the copy up to this
 * version's schema there, then replays it opened read-only, so the replay itself can't write either. The original is
 * never opened for writing, and the folder is removed afterwards.
 */
export async function replayDatabaseFile(path: string, options: ReplayOptions = {}): Promise<ContextReplayReport> {
  const source = resolve(path);
  const dir = mkdtempSync(join(tmpdir(), "mivra-context-replay-"));
  try {
    const copy = snapshotDatabase(source, dir);
    // Bring the private copy up to date while it is still writable: the migrations, and the backfill the note store
    // does when it starts on a database from before note links had target keys.
    const writable = openDb(copy);
    try {
      createNoteStore(writable);
    } finally {
      writable.$client.close();
    }
    const sqlite = new Database(copy, { readonly: true, fileMustExist: true });
    try {
      const db = drizzle(sqlite, { schema }) as unknown as Db;
      return { database: source, ...(await replayContext(db, options)) };
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const percent = (r: { rate: number | null }) => (r.rate === null ? "-" : `${(r.rate * 100).toFixed(r.rate === 1 || r.rate === 0 ? 0 : 1)}%`);
const tokens = (chars: number) => estimateTokens(chars).toLocaleString("en-US");
const pad = (cells: string[], widths: number[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ");
const clipTitle = (title: string) => (title.length > 32 ? `${title.slice(0, 31)}…` : title);

/** The report as text for a terminal: a row per session, then the totals by section. */
export function formatReport(report: ContextReplayReport): string {
  const header = ["session", "turns", "avg tok/turn", "instr stable", "budgeted", "dropped max", "notes", "docs", "graph", "cache hit"];
  const rows = report.sessions.map((s) => [
    clipTitle(s.title),
    String(s.turns),
    tokens(s.turns > 0 ? s.totalChars / s.turns : 0),
    percent(s.instructionStability),
    String(s.transcriptBudget.budgetedTurns),
    String(s.transcriptBudget.maxDroppedTurns),
    percent(s.retrieval.notes),
    percent(s.retrieval.documents),
    percent(s.retrieval.conceptGraph),
    percent(s.cache),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const a = report.aggregate;
  const sectionRows = SECTIONS.map((s) => [s === "learnerContext" || s === "courseContext" ? `  of which ${s}` : s, tokens(a.chars[s]), tokens(a.turns > 0 ? a.chars[s] / a.turns : 0)]);
  const sectionWidths = [0, 1, 2].map((i) => Math.max(["section", "total tok", "avg tok/turn"][i]!.length, ...sectionRows.map((r) => r[i]!.length)));
  const lines = [
    `Context replay of ${report.database}`,
    `${a.sessions} sessions, ${a.turns} turns. Tokens are estimated at 4 characters each.`,
    "",
    pad(header, widths),
    ...rows.map((r) => pad(r, widths)),
    "",
    pad(["section", "total tok", "avg tok/turn"], sectionWidths),
    ...sectionRows.map((r) => pad(r, sectionWidths)),
    "",
    `Instruction prefix stable: ${percent(a.instructionStability)} (${a.instructionStability.count} of ${a.instructionStability.of} consecutive turn pairs)`,
    `Transcript budget: ${a.transcriptBudget.budgetedTurns} turns dropped older turns (${a.transcriptBudget.droppedTurns} dropped in all, at most ${a.transcriptBudget.maxDroppedTurns} at once); largest replayed transcript ${a.transcriptBudget.maxKeptChars.toLocaleString("en-US")} of ${a.transcriptBudget.budgetChars.toLocaleString("en-US")} chars`,
    `Retrieval: notes on ${percent(a.retrieval.notes)} of turns (avg ${a.retrieval.avgNoteExcerpts.toFixed(1)} excerpts, ${tokens(a.retrieval.avgNoteChars)} tok); documents on ${percent(a.retrieval.documents)} (avg ${a.retrieval.avgDocumentExcerpts.toFixed(1)} excerpts, ${tokens(a.retrieval.avgDocumentChars)} tok); concept graph on ${percent(a.retrieval.conceptGraph)} (avg ${a.retrieval.avgConceptEdges.toFixed(1)} edges, ${tokens(a.retrieval.avgConceptGraphChars)} tok)`,
    a.cache.rate === null
      ? "Provider cache: no recorded usage with cache counts"
      : `Provider cache: ${percent(a.cache)} of ${a.cache.inputTokens.toLocaleString("en-US")} input tokens read from cache, over ${a.cache.runs} runs`,
    ...(a.unknownLessonTurns > 0
      ? [`Incomplete lesson context: ${a.unknownLessonTurns} legacy course ${a.unknownLessonTurns === 1 ? "turn did" : "turns did"} not record which lesson was open`]
      : []),
  ];
  return lines.join("\n");
}

const USAGE = "Usage: pnpm eval:context <path to mivra.db> [--json] [--session <id>] [--limit <n>]";

/** The `eval:context` command. Returns the exit code. */
export async function main(argv: string[], out: (text: string) => void = (t) => process.stdout.write(t), cwd = process.env.INIT_CWD ?? process.cwd()): Promise<number> {
  let path: string | undefined;
  let json = false;
  const options: ReplayOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") json = true;
    else if (arg === "--session" && argv[i + 1]) options.sessionId = argv[++i];
    else if (arg === "--limit" && /^\d+$/.test(argv[i + 1] ?? "")) options.limit = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      out(`${USAGE}\n`);
      return 0;
    } else if (!arg.startsWith("-") && path === undefined) path = arg;
    else {
      out(`${USAGE}\n`);
      return 2;
    }
  }
  if (!path) {
    out(`${USAGE}\n`);
    return 2;
  }
  const report = await replayDatabaseFile(resolve(cwd, path), options);
  out(json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);
  return 0;
}
