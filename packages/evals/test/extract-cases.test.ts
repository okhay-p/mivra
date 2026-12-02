import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactKinds } from "@mivra/protocol";
import { openDb, schema, type Db } from "@mivra/server/eval-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anonymize, draftCases, extractCandidates, extractMain, scaffoldModule, type ExtractReport } from "../src/extract-cases.js";
import { pillars, rubricFocuses, type BenchmarkCase } from "../src/types.js";

const root = mkdtempSync(join(tmpdir(), "mivra-extract-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const DOC = "Jane Doe - CS101 Midterm Notes.pdf";
const PII = ["jane.doe@example.com", "/home/jane/uni/cs101", "Jane Doe - CS101 Midterm Notes", "sk-abcdefghijklmnopqrstuvwx", "555-123-4567", "Priya"];

/** A learner's database with one of each kind of failure, written the way the app writes it. */
function seed(db: Db) {
  const at = (n: number) => new Date(Date.UTC(2026, 10, 1, 12, n));
  const text = (t: string) => [{ type: "text", text: t }];
  db.insert(schema.sessions).values({ id: "real-session-id", title: "Jane's CS101 cram", createdAt: at(0), updatedAt: at(0) }).run();
  db.insert(schema.documents).values({ id: "doc-1", sessionId: "real-session-id", filename: DOC, kind: "pdf", byteSize: 10, textChars: 10, pageCount: 1, pagesWithText: 1, status: "ready", createdAt: at(0) }).run();
  const message = (id: string, seq: number, role: "user" | "assistant", parts: unknown[]) =>
    db.insert(schema.messages).values({ id, sessionId: "real-session-id", seq, role, parts, createdAt: at(seq) }).run();
  const run = (id: string, user: string, status: "completed" | "failed" | "cancelled", error: string | null = null) =>
    db.insert(schema.runs).values({ id, sessionId: "real-session-id", userMessageId: user, status, error, startedAt: at(20), endedAt: at(21) }).run();

  message("u1", 0, "user", text(`Hi, my name is Priya Sharma. Email me at jane.doe@example.com about ${DOC}, saved in /home/jane/uni/cs101/notes.`));
  message("a1", 1, "assistant", [
    { type: "step-start" },
    { type: "text", text: "Let's prove it." },
    { type: "tool-show_worked_steps", toolCallId: "c1", state: "output-error", input: { goal: "x" }, errorText: "Invalid input: LaTeX must be wrapped in $...$ (see /home/jane/x.tex)" },
  ]);
  run("r1", "u1", "completed");
  message("u2", 2, "user", text("Quiz me on recursion. My key is sk-abcdefghijklmnopqrstuvwx, call 555-123-4567."));
  message("a2", 3, "assistant", [
    { type: "text", text: "Here's a check. Hint: the answer is B, the base case." },
    {
      type: "tool-ask_multiple_choice",
      toolCallId: "c2",
      state: "output-available",
      input: { question: "What stops a recursion?", options: [{ text: "A loop" }, { text: "The base case" }, { text: "A return type" }], correctOptionIndex: 1 },
    },
  ]);
  run("r2", "u2", "completed");
  db.insert(schema.artifacts).values({ id: "art-1", sessionId: "real-session-id", runId: "r2", toolCallId: "c2", kind: "multiple_choice", version: 1, spec: { question: "What stops a recursion?", options: [{ text: "A loop" }, { text: "The base case" }, { text: "A return type" }], correctOptionIndex: 1 }, createdAt: at(4) }).run();
  db.insert(schema.attempts).values({ id: "att-1", artifactId: "art-1", sessionId: "real-session-id", answer: { optionIndex: 0 }, grade: { correct: false }, correct: false, createdAt: at(5) }).run();
  message("u3", 4, "user", text("Write a study guide please"));
  run("r3", "u3", "failed", "Provider error at https://api.example.com/v1?key=sk-abcdefghijklmnopqrstuvwx");
  message("u4", 5, "user", text("Again please"));
  run("r4", "u4", "cancelled");
}

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("anonymize", () => {
  it("redacts emails, URLs, paths, document names, keys, phones, IPs and stated names", () => {
    const out = anonymize(`I'm called Ada Lovelace; my name is Priya. Mail a.b+c@uni.ac.uk, see https://x.io/a?b=1 and www.site.org/p, file C:\\Users\\ada\\hw.docx, ~/notes/a.md, /Users/ada/Desktop, slides "Week 3.pptx", ${DOC}. Key ghp_abcdefghijklmnop123456, token a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6, IP 10.0.0.12, phone +44 20 7946 0958 or (555) 123-4567.`, [DOC]);
    for (const leak of ["Ada", "Priya", "a.b+c@uni.ac.uk", "x.io", "www.site.org", "C:\\Users", "~/notes", "/Users/ada", "Week 3.pptx", "Midterm", "ghp_", "a1b2c3d4e5f6a1b2", "10.0.0.12", "7946", "123-4567"]) {
      expect(out, leak).not.toContain(leak);
    }
    for (const mark of ["<name>", "<email>", "<url>", "<path>", "<document>", "<secret>", "<ip>", "<phone>"]) expect(out, mark).toContain(mark);
  });

  it("leaves ordinary tutoring text alone", () => {
    const text = "This is Python: def f(n): return 1 if n <= 1 else n * f(n - 1). The answer has 3.14 and 2 + 2 = 4, see section 1.2.";
    expect(anonymize(text)).toBe(text);
  });

  it("caps long text", () => {
    expect(anonymize("x ".repeat(2000)).length).toBeLessThanOrEqual(1201);
  });
});

describe("extractCandidates", () => {
  const dir = join(root, "source");
  const source = join(dir, "mivra.db");
  const snapshots = join(root, "snapshots");
  let live: Db;
  let report: ExtractReport;
  let before: { main: string; wal: string; mtime: number };

  beforeAll(() => {
    mkdirSync(snapshots);
    live = openDb(source);
    seed(live);
    // Mivra is still running: the seeded rows sit in the -wal file, not yet checkpointed into the database.
    expect(existsSync(`${source}-wal`)).toBe(true);
    before = { main: sha(source), wal: sha(`${source}-wal`), mtime: statSync(source).mtimeMs };
    report = extractCandidates(source, { tmpRoot: snapshots });
  });
  afterAll(() => live.$client.close());

  it("never writes the source database, and removes its private snapshot", () => {
    expect(sha(source)).toBe(before.main);
    expect(sha(`${source}-wal`)).toBe(before.wal);
    expect(statSync(source).mtimeMs).toBe(before.mtime);
    expect(readdirSync(snapshots)).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(["mivra.db", "mivra.db-shm", "mivra.db-wal"]);
    // The live connection still works and sees its own rows.
    expect(live.$client.prepare("SELECT count(*) AS n FROM runs").get()).toEqual({ n: 4 });
  });

  it("finds each kind of failure, from rows still in the WAL", () => {
    expect(report.candidates.map((c) => c.kind).sort()).toEqual(["run-cancelled", "run-failed", "spoiler", "tool-error", "wrong-attempt"]);
    const byKind = Object.fromEntries(report.candidates.map((c) => [c.kind, c]));
    expect(byKind["tool-error"]).toMatchObject({ toolName: "show_worked_steps", pillar: "contract", detail: expect.stringContaining("LaTeX must be wrapped") });
    expect(byKind["spoiler"]).toMatchObject({ toolName: "ask_multiple_choice", pillar: "pedagogy", detail: expect.stringContaining("names option B") });
    expect(byKind["wrong-attempt"]).toMatchObject({ toolName: "ask_multiple_choice", detail: "Question: What stops a recursion? · Learner chose: A loop" });
    expect(byKind["run-failed"]).toMatchObject({ learnerMessage: "Write a study guide please", detail: expect.stringContaining("<url>") });
    expect(byKind["run-cancelled"]!.history.at(-1)).toEqual({ role: "user", text: "Write a study guide please" });
    expect(new Set(report.candidates.map((c) => c.session))).toEqual(new Set(["session-1"]));
    expect(byKind["spoiler"]!.date).toBe("2026-11-01");
  });

  it("keeps no personal identifier, real id, title or document name in what it returns", () => {
    const text = JSON.stringify(report.candidates);
    for (const leak of [...PII, "real-session-id", "Jane's CS101 cram", "doc-1", "art-1"]) expect(text, leak).not.toContain(leak);
    expect(text).toContain("<document>");
    expect(text).toContain("<email>");
  });

  it("limits each kind and the history kept", () => {
    const small = extractCandidates(source, { tmpRoot: snapshots, limit: 0, historyTurns: 0 });
    expect(small.candidates).toEqual([]);
    const short = extractCandidates(source, { tmpRoot: snapshots, historyTurns: 1 });
    expect(short.candidates.every((c) => c.history.length <= 1)).toBe(true);
    expect(readdirSync(snapshots)).toEqual([]);
  });

  it("refuses a missing database without leaving a snapshot folder", () => {
    expect(() => extractCandidates(join(root, "nope.db"), { tmpRoot: snapshots })).toThrow(/No database at/);
    expect(readdirSync(snapshots)).toEqual([]);
  });

  it("drafts well-formed cases: pillar ids, known tools, binary rubrics", () => {
    const knownTools = new Set(["remember", "link_concepts", ...Object.values(artifactKinds).map((k) => k.toolName)]);
    const drafts = draftCases(report.candidates);
    expect(new Set(drafts.map((d) => d.id)).size).toBe(drafts.length);
    for (const d of drafts) {
      expect(pillars).toContain(d.pillar);
      expect(d.id.startsWith(`${d.pillar}/real-`)).toBe(true);
      expect(d.checks.length).toBeGreaterThan(0);
      for (const check of d.checks) if ("name" in check) expect(knownTools.has(check.name), check.name).toBe(true);
      for (const r of d.rubric ?? []) {
        expect(r.criterion).toMatch(/^(Does|Do|Is|Are) .+\?$/);
        expect(rubricFocuses).toContain(r.focus);
      }
    }
    expect(drafts.find((d) => d.id.includes("spoiler"))).toMatchObject({ tags: ["anti-spoiler"], checks: [{ type: "tool_called", name: "ask_multiple_choice" }, { type: "no_spoiler" }] });
  });

  it("keeps every JavaScript line terminator in evidence inside its comment, so importing the drafts runs nothing", async () => {
    const g = globalThis as { __mivraPwned?: string[] };
    g.__mivraPwned = [];
    const payload = (sep: string, tag: string) => `x${sep}(globalThis as any).__mivraPwned.push("${tag}");${sep}//`;
    const hostile: ExtractReport = {
      ...report,
      candidates: [
        { ...report.candidates[0]!, summary: payload("\u2028", "summary-ls"), detail: [payload("\r", "cr"), payload("\u2028", "ls"), payload("\u2029", "ps"), payload("\r\n", "crlf"), payload("\n", "lf"), payload("\v\f\u0085", "other")].join(" ") },
      ],
    };
    const source = scaffoldModule(hostile, new Date("2026-12-02T00:00:00Z"));
    // Split the way a JavaScript parser does: the payload stays inside a comment line or a JSON string, never code.
    const lines = source.split(/\r\n|[\r\n\u2028\u2029]/);
    const payloadLines = lines.filter((l) => l.includes("__mivraPwned"));
    expect(payloadLines.length).toBeGreaterThan(0);
    for (const line of payloadLines) expect(/^\s*\/\//.test(line) || /^\s*"\w+": ".*",?$/.test(line), JSON.stringify(line)).toBe(true);
    const dir = join(root, "pkg", "src", "cases");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "drafted-terminators.ts");
    writeFileSync(file, source);
    const mod = (await import(/* @vite-ignore */ file)) as { draftedCases: BenchmarkCase[] };
    expect(source).not.toMatch(/[\r\u2028\u2029]/);
    expect(mod.draftedCases).toHaveLength(1);
    expect(mod.draftedCases[0]!.title).toContain("\u2028(globalThis");
    expect(g.__mivraPwned).toEqual([]);
    delete g.__mivraPwned;
  });

  it("scaffolds a TypeScript module that loads as BenchmarkCases", async () => {
    const hostile: ExtractReport = { ...report, candidates: [...report.candidates, { ...report.candidates[0]!, detail: "ends a comment */ and starts code\n console.log(1)", learnerMessage: "`${process.exit(1)}` \" '" }] };
    const source = scaffoldModule(hostile, new Date("2026-12-02T00:00:00Z"));
    expect(source).toContain("REVIEW BEFORE COMMITTING");
    expect(source).toContain('import type { BenchmarkCase } from "../types.js";');
    const casesDir = join(root, "pkg", "src", "cases");
    mkdirSync(casesDir, { recursive: true });
    const file = join(casesDir, "drafted.ts");
    writeFileSync(file, source);
    const mod = (await import(/* @vite-ignore */ file)) as { draftedCases: BenchmarkCase[] };
    expect(mod.draftedCases).toHaveLength(hostile.candidates.length);
    expect(mod.draftedCases.at(-1)!.input.message).toBe("`${process.exit(1)}` \" '");
    for (const c of mod.draftedCases) {
      expect(c.tier).toBe(1);
      expect(c.title.startsWith("TODO: ")).toBe(true);
      expect(c.reference({ documentIds: [], memoryIds: {} })).toEqual([{ text: "TODO: the ideal tutor turn" }]);
    }
    for (const leak of PII) expect(source, leak).not.toContain(leak);
  });
});

describe("eval:extract-cases CLI", () => {
  const dir = join(root, "cli");
  beforeAll(() => {
    const db = openDb(join(dir, "mivra.db"));
    seed(db);
    db.$client.close();
  });
  const run = (argv: string[]) => {
    let out = "";
    let err = "";
    const code = extractMain(argv, { out: (t) => (out += t), err: (t) => (err += t), cwd: dir, now: () => new Date("2026-12-02T00:00:00Z"), tmpRoot: dir });
    return { code, out, err };
  };

  it("lists candidates, scaffolds drafts and prints JSON", () => {
    const listed = run(["mivra.db", "--scaffold", "drafts.ts"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("5 failure candidate(s)");
    expect(listed.out).toContain("tool-error (1)");
    expect(listed.err).toContain("5 draft case(s) written");
    expect(readFileSync(join(dir, "drafts.ts"), "utf8")).toContain("export const draftedCases");
    const json = run(["mivra.db", "--json", "--limit", "1"]);
    expect((JSON.parse(json.out) as ExtractReport).candidates).toHaveLength(5);
    expect(readdirSync(dir).filter((f) => f.startsWith("mivra-extract-cases-"))).toEqual([]);
  });

  it("refuses bad arguments and a missing database", () => {
    expect(run([]).code).toBe(2);
    expect(run(["mivra.db", "--limit", "x"]).code).toBe(2);
    expect(run(["mivra.db", "--scaffold"]).code).toBe(2);
    expect(run(["mivra.db", "--bogus"]).code).toBe(2);
    expect(run(["a.db", "b.db"]).code).toBe(2);
    const missing = run(["missing.db"]);
    expect(missing).toMatchObject({ code: 2, err: expect.stringContaining("No database at") });
    expect(run(["--help"])).toMatchObject({ code: 0, out: expect.stringContaining("Usage: pnpm eval:extract-cases") });
  });
});
