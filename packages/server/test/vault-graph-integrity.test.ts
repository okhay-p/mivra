import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DistillationView, VaultFile } from "@mivra/protocol";
import type { UIMessage } from "ai";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type Db } from "../src/db/client.js";
import { conceptSessionEdges, conceptSessionSources, concepts, noteAliases, notes as notesTable } from "../src/db/schema.js";
import { closeSpelling, looseWords, nameIndex } from "../src/notes/distil.js";
import { importVault } from "../src/notes/vault-import.js";
import { lessonNoteContext, matchConceptKeysInText, noteContext } from "../src/runtime/note-context.js";
import { MAX_SESSION_EDGES_PER_RUN, createKnowledgeStore, type KnowledgeStore } from "../src/store/knowledge-store.js";
import { StaleSnapshot, createNoteStore, type NoteStore } from "../src/store/note-store.js";
import { createSessionStore } from "../src/store/session-store.js";

const idle = (): DistillationView => ({ status: "idle", pendingNotes: 0, groups: 0, groupsDone: 0, error: null, concepts: 0, memories: 0 });
const auth = { authorization: "Bearer t" };

async function newVault(store: NoteStore, name: string, files: VaultFile[]) {
  const outcome = await importVault(store, { name, files }, [], idle);
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.result.import.id;
}

const vaultState = (db: Db, importId: string) =>
  Object.fromEntries(
    db
      .select({ path: notesTable.path, body: notesTable.body })
      .from(notesTable)
      .where(eq(notesTable.importId, importId))
      .all()
      .map((n) => [n.path, n.body]),
  );

/** Every note's hash by id, as distillation reads them. */
const readAll = (db: Db) => new Map(db.select().from(notesTable).all().map((n) => [n.id, n.hash]));
const noteId = (db: Db, path: string) => db.select().from(notesTable).where(eq(notesTable.path, path)).get()!.id;

function startRun(db: Db, sessionId: string) {
  const sessions = createSessionStore(db);
  const message: UIMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: "hi" }] };
  return sessions.startRun(sessions.findSession(sessionId)!, message);
}

describe("overlapping vault re-imports (H2)", () => {
  it("leaves exactly the last upload when two re-imports of one vault overlap", async () => {
    const db = openDb(":memory:");
    const store = createNoteStore(db);
    const importId = await newVault(store, "Vault", [
      { path: "a.md", text: "A" },
      { path: "b.md", text: "B" },
    ]);
    // Started in the same tick: without serialising, the second compares against the notes before the first removes
    // b.md, keeps b.md as "unchanged", and the vault ends up with neither upload's notes.
    const first = importVault(store, { importId, files: [{ path: "a.md", text: "A2" }] }, [], idle);
    const second = importVault(
      store,
      {
        importId,
        files: [
          { path: "a.md", text: "A" },
          { path: "b.md", text: "B" },
          { path: "c.md", text: "C" },
        ],
      },
      [],
      idle,
    );
    const [one, two] = await Promise.all([first, second]);
    expect(one.ok && two.ok).toBe(true);
    expect(vaultState(db, importId)).toEqual({ "a.md": "A", "b.md": "B", "c.md": "C" });
    if (two.ok) expect({ added: two.result.added, updated: two.result.updated, removed: two.result.removed }).toEqual({ added: 2, updated: 1, removed: 0 });
  });

  it("keeps a large vault consistent across many overlapping re-imports", { timeout: 60_000 }, async () => {
    const db = openDb(":memory:");
    const store = createNoteStore(db);
    const files = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ path: `n${i}.md`, text: `# Note ${i}\n${tag} [[n${i + 1}]] #t${i % 7}` }));
    const importId = await newVault(store, "Big", files(400, "v0"));
    const uploads = [files(300, "v1"), files(450, "v2"), files(350, "v3")];
    const results = await Promise.all(uploads.map((upload) => importVault(store, { importId, files: upload }, [], idle)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(vaultState(db, importId)).toEqual(Object.fromEntries(uploads.at(-1)!.map((f) => [f.path, f.text])));
  });

  it("refuses to store a snapshot prepared against notes that have changed since", async () => {
    const db = openDb(":memory:");
    const store = createNoteStore(db);
    const importId = await newVault(store, "Vault", [{ path: "a.md", text: "A" }]);
    const basis = store.noteHashes(importId);
    store.replaceSnapshot(importId, { write: [], keep: [] });
    expect(() => store.replaceSnapshot(importId, { write: [], keep: ["a.md"], basis })).toThrow(StaleSnapshot);
  });
});

describe("live concept links follow their run (H3)", () => {
  it("stays pending until the run completes, and is left out of graph reads meanwhile", () => {
    const db = openDb(":memory:");
    const sessions = createSessionStore(db);
    const knowledge = createKnowledgeStore(db);
    const session = sessions.createSession("Chat");
    const runId = startRun(db, session.id);

    expect(knowledge.saveSessionEdge({ sessionId: session.id, runId, from: "Recursion", to: "Call stack", kind: "related" }).ok).toBe(true);
    expect(db.select().from(conceptSessionEdges).all().map((e) => e.status)).toEqual(["pending"]);
    expect(knowledge.conceptGraph()).toEqual({ concepts: [], edges: [] });
    expect(knowledge.conceptNeighborhood(["recursion"], 10)).toEqual([]);
    expect(knowledge.findConcepts("recursion", 10)).toEqual([]);

    sessions.finishRun(runId, session.id, "completed");
    expect(knowledge.conceptGraph().concepts.map((c) => c.name)).toEqual(["Call stack", "Recursion"]);
    expect(knowledge.conceptNeighborhood(["recursion"], 10)).toEqual([{ from: "Call stack", to: "Recursion", kind: "related" }]);
    expect(db.select().from(conceptSessionSources).all().every((r) => r.status === "active")).toBe(true);
  });

  it.each(["cancelled", "failed"] as const)("is deleted with the concepts only it supported when the run is %s", (status) => {
    const db = openDb(":memory:");
    const sessions = createSessionStore(db);
    const knowledge = createKnowledgeStore(db);
    const session = sessions.createSession("Chat");
    expect(knowledge.saveSessionEdge({ sessionId: session.id, from: "Recursion", to: "Iteration", kind: "related" }).ok).toBe(true);
    const runId = startRun(db, session.id);
    expect(knowledge.saveSessionEdge({ sessionId: session.id, runId, from: "Recursion", to: "Call stack", kind: "prerequisite" }).ok).toBe(true);

    sessions.finishRun(runId, session.id, status);
    expect(db.select({ name: concepts.name }).from(concepts).all().map((c) => c.name).sort()).toEqual(["Iteration", "Recursion"]);
    expect(knowledge.conceptGraph().edges).toHaveLength(1);
  });

  it("drops a deleted session's pending links, and pending links left by a stopped server", () => {
    const db = openDb(":memory:");
    const sessions = createSessionStore(db);
    const knowledge = createKnowledgeStore(db);
    const first = sessions.createSession("One");
    const runId = startRun(db, first.id);
    knowledge.saveSessionEdge({ sessionId: first.id, runId, from: "A", to: "Bee", kind: "related" });
    sessions.deleteSession(first.id);
    expect(db.select().from(concepts).all()).toEqual([]);

    const second = sessions.createSession("Two");
    knowledge.saveSessionEdge({ sessionId: second.id, runId: startRun(db, second.id), from: "Cee", to: "Dee", kind: "related" });
    sessions.recoverInterruptedRuns();
    expect(db.select().from(concepts).all()).toEqual([]);
    expect(db.select().from(conceptSessionEdges).all()).toEqual([]);
  });

  it(`records at most ${MAX_SESSION_EDGES_PER_RUN} links per run`, () => {
    const db = openDb(":memory:");
    const sessions = createSessionStore(db);
    const knowledge = createKnowledgeStore(db);
    const session = sessions.createSession("Chat");
    const runId = startRun(db, session.id);
    const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
    const results = names.slice(1).map((to) => knowledge.saveSessionEdge({ sessionId: session.id, runId, from: names[0]!, to, kind: "related" }));
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_SESSION_EDGES_PER_RUN);
    expect(results.at(-1)).toMatchObject({ ok: false, reason: expect.stringContaining(String(MAX_SESSION_EDGES_PER_RUN)) });
    // A new run starts with a fresh allowance.
    expect(knowledge.saveSessionEdge({ sessionId: session.id, runId: startRun2(db, sessions, session.id, runId), from: "Alpha", to: "Hotel", kind: "related" }).ok).toBe(true);
  });

  it("lets the learner delete session concepts and edges through the API, but not what notes give", async () => {
    const db = openDb(":memory:");
    const app = createApp({ db, model: () => undefined as never, security: { token: "t", allowedHosts: [] } });
    const sessions = createSessionStore(db);
    const knowledge = createKnowledgeStore(db);
    const noteStore = createNoteStore(db);
    await newVault(noteStore, "Vault", [{ path: "Recursion.md", text: "Recursion." }]);
    knowledge.saveDistilled(readAll(db), { concepts: [{ key: "recursion", name: "Recursion", noteIds: [noteId(db, "Recursion.md")] }], edges: [], memories: [] });
    const session = sessions.createSession("Chat");
    knowledge.saveSessionEdge({ sessionId: session.id, from: "Call stack", to: "Recursion", kind: "prerequisite" });
    knowledge.saveSessionEdge({ sessionId: session.id, from: "Iteration", to: "Recursion", kind: "related" });
    const id = (name: string) => db.select().from(concepts).where(eq(concepts.name, name)).get()!.id;
    const del = (path: string) => app.request(`/api/concepts${path}`, { method: "DELETE", headers: auth });

    // A related edge is found whichever way round it's named.
    const edge = await del(`/edges?from=concept:${id("Recursion")}&to=concept:${id("Iteration")}&kind=related`);
    expect(edge.status).toBe(200);
    expect(await edge.json()).toEqual({ fromNotes: false });
    expect((await del(`/edges?from=${id("Recursion")}&to=${id("Call stack")}&kind=related`)).status).toBe(404);
    // Iteration had nothing left, so it went with its edge.
    expect(knowledge.conceptGraph().concepts.map((c) => c.name)).toEqual(["Call stack", "Recursion"]);

    const recursion = id("Recursion");
    const kept = await del(`/concept:${recursion}`);
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({ deleted: false });
    // Its session edge went, and Call stack with it; Recursion stays, drawn from the note, and no longer from sessions.
    expect(knowledge.conceptGraph().concepts).toEqual([{ id: recursion, name: "Recursion", notes: [expect.any(String)], fromSessions: false }]);
    expect((await del(`/${recursion}`)).status).toBe(409);
    expect((await del("/nope")).status).toBe(404);

    knowledge.saveSessionEdge({ sessionId: session.id, from: "Heap", to: "Stack", kind: "related" });
    const gone = await del(`/${id("Heap")}`);
    expect(await gone.json()).toEqual({ deleted: true });
    // Stack's only link went with Heap, so nothing says it came from a session any more.
    expect(knowledge.conceptGraph().concepts.map((c) => c.name)).toEqual(["Recursion"]);
  });
});

function startRun2(db: Db, sessions: ReturnType<typeof createSessionStore>, sessionId: string, previous: string) {
  sessions.finishRun(previous, sessionId, "completed");
  return startRun(db, sessionId);
}

describe("fuzzy concept matching (H4)", () => {
  it.each([
    ["Synchronous", "Asynchronous"],
    ["Symmetric", "Asymmetric"],
    ["Cyclic", "Acyclic"],
    ["Encryption", "Decryption"],
    ["Serialization", "Deserialization"],
    ["Typical", "Atypical"],
    ["Deterministic", "Nondeterministic"],
    ["C++", "C#"],
    ["C", "C++"],
    ["C#", "F#"],
    ["C++ templates", "C# templates"],
  ])("keeps %s and %s apart", (a, b) => {
    expect(closeSpelling(a, b)).toBe(false);
  });

  it.each([
    ["Binary search", "binary searches"],
    ["#binary-search", "Binary search"],
    ["Recursion", "Recursoin"],
    ["C++", "c++"],
    ["Hash tables", "hash table"],
  ])("still matches %s with %s", (a, b) => {
    expect(closeSpelling(a, b)).toBe(true);
  });

  it("keeps a word's + or # ending, but not a tag's # or punctuation inside a word", () => {
    expect(looseWords("C++, C# and #recursion; a+b")).toEqual(["c++", "c#", "and", "recursion", "a", "b"]);
    const index = nameIndex([
      { key: "c++", name: "C++" },
      { key: "c", name: "C" },
    ]);
    expect(index.find("C#")).toBeUndefined();
    expect(index.find("c++")?.name).toBe("C++");
  });

  it("links C++ and C# as two concepts from a session", () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const session = createSessionStore(db).createSession("Chat");
    expect(knowledge.saveSessionEdge({ sessionId: session.id, from: "C++", to: "C#", kind: "related" })).toMatchObject({ ok: true, from: "C++", to: "C#" });
    expect(knowledge.saveSessionEdge({ sessionId: session.id, from: "Synchronous I/O", to: "Asynchronous I/O", kind: "related" }).ok).toBe(true);
    expect(knowledge.conceptGraph().concepts.map((c) => c.name).sort()).toEqual(["Asynchronous I/O", "C#", "C++", "Synchronous I/O"]);
  });
});

describe("prerequisite cycles (M4)", () => {
  it("rejects a session link closing a cycle of three", () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const session = createSessionStore(db).createSession("Chat");
    const link = (from: string, to: string) => knowledge.saveSessionEdge({ sessionId: session.id, from, to, kind: "prerequisite" });
    expect(link("Arrays", "Binary search").ok).toBe(true);
    expect(link("Binary search", "Binary search trees").ok).toBe(true);
    expect(link("Binary search trees", "Arrays")).toMatchObject({ ok: false, reason: expect.stringContaining("Contradicts") });
    // A related edge isn't an ordering, so it can close the loop.
    expect(knowledge.saveSessionEdge({ sessionId: session.id, from: "Binary search trees", to: "Arrays", kind: "related" }).ok).toBe(true);
  });

  it("rejects a distilled edge closing a cycle through note and session edges", async () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const noteStore = createNoteStore(db);
    const session = createSessionStore(db).createSession("Chat");
    await newVault(noteStore, "Vault", [{ path: "N.md", text: "Notes." }]);
    const note = noteId(db, "N.md");
    const read = readAll(db);
    const named = (...names: string[]) => names.map((name) => ({ key: name.toLowerCase(), name, noteIds: [note] }));
    knowledge.saveDistilled(read, {
      concepts: named("Alpha", "Beta", "Gamma", "Delta"),
      edges: [{ fromKey: "alpha", toKey: "beta", kind: "prerequisite", noteId: note }],
      memories: [],
    });
    expect(knowledge.saveSessionEdge({ sessionId: session.id, from: "Beta", to: "Gamma", kind: "prerequisite" }).ok).toBe(true);
    const saved = knowledge.saveDistilled(read, {
      concepts: [],
      edges: [
        { fromKey: "gamma", toKey: "delta", kind: "prerequisite", noteId: note },
        { fromKey: "delta", toKey: "alpha", kind: "prerequisite", noteId: note },
      ],
      memories: [],
    });
    // Gamma before Delta fits; Delta before Alpha would close Alpha → Beta → Gamma → Delta → Alpha.
    expect(saved.edges).toBe(1);
    expect(knowledge.conceptGraph().edges.filter((e) => e.kind === "prerequisite")).toHaveLength(3);
  });
});

/** Just enough of a KnowledgeStore for matching names. */
const nodes = (...names: string[]) => ({ conceptNodes: () => names.map((name) => ({ key: name.toLowerCase(), name })) }) as unknown as KnowledgeStore;

describe("short and symbol concept names in text (M1)", () => {
  it("doesn't read everyday words as one-letter or common-word concepts", () => {
    const knowledge = nodes("Go", "C", "R", "C++", "C#", "Recursion");
    expect(matchConceptKeysInText(knowledge, "ok, let's go")).toEqual([]);
    expect(matchConceptKeysInText(knowledge, "is it option c or option r?")).toEqual([]);
    expect(matchConceptKeysInText(knowledge, "I'm learning Go")).toEqual(["go"]);
    expect(matchConceptKeysInText(knowledge, "Is R faster than C?").sort()).toEqual(["c", "r"]);
    expect(matchConceptKeysInText(knowledge, "c++ templates and c# generics").sort()).toEqual(["c#", "c++"]);
    expect(matchConceptKeysInText(knowledge, "go")).toEqual(["go"]);
    expect(matchConceptKeysInText(knowledge, "recursion please")).toEqual(["recursion"]);
  });

  it("falls back to concept notes for a short name with no word to search", async () => {
    const db = openDb(":memory:");
    const noteStore = createNoteStore(db);
    const knowledge = createKnowledgeStore(db);
    await newVault(noteStore, "Vault", [
      { path: "Stats.md", text: "Vectors and data frames for statistics." },
      { path: "Lang.md", text: "Goroutines and channels." },
      { path: "Cpp.md", text: "Templates and the STL." },
    ]);
    knowledge.saveDistilled(readAll(db), {
      concepts: [
        { key: "r", name: "R", noteIds: [noteId(db, "Stats.md")] },
        { key: "go", name: "Go", noteIds: [noteId(db, "Lang.md")] },
        { key: "c++", name: "C++", noteIds: [noteId(db, "Cpp.md")] },
      ],
      edges: [],
      memories: [],
    });
    expect(lessonNoteContext(noteStore, { title: "R", concepts: ["R"] }, knowledge)?.noteIds).toEqual([noteId(db, "Stats.md")]);
    expect(noteContext(noteStore, "Go", knowledge)?.noteIds).toEqual([noteId(db, "Lang.md")]);
    expect(noteContext(noteStore, "let's go", knowledge)?.noteIds).toEqual([]);
    expect(noteContext(noteStore, "C++", knowledge)?.noteIds).toEqual([noteId(db, "Cpp.md")]);
    expect(noteContext(noteStore, "R", undefined)?.noteIds).toEqual([]);
  });
});

describe("note aliases are indexed (M6)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("finds link candidates by alias through note_aliases, and follows re-imports", async () => {
    const db = openDb(":memory:");
    const store = createNoteStore(db);
    const importId = await newVault(store, "Vault", [
      { path: "Induction.md", text: "---\naliases: [Proof by induction, PBI]\n---\nBase and step.\n" },
      { path: "Other.md", text: "Other." },
    ]);
    const induction = noteId(db, "Induction.md");
    expect(db.select().from(noteAliases).all().map((a) => a.aliasKey).sort()).toEqual(["pbi", "proof by induction"]);
    expect(store.linkCandidates(importId, ["proof by induction"]).map((n) => n.id)).toEqual([induction]);
    expect(store.linkCandidates(importId, ["other", "pbi"]).map((n) => n.path).sort()).toEqual(["Induction.md", "Other.md"]);

    await importVault(store, { importId, files: [{ path: "Induction.md", text: "---\naliases: [Strong induction]\n---\nNew.\n" }] }, [], idle);
    expect(store.linkCandidates(importId, ["pbi"])).toEqual([]);
    expect(store.linkCandidates(importId, ["strong induction"]).map((n) => n.id)).toEqual([induction]);
    expect(db.select().from(noteAliases).all()).toEqual([{ noteId: induction, aliasKey: "strong induction" }]);

    const plan = db.all<{ detail: string }>(sql`explain query plan select note_id from note_aliases where alias_key in ('pbi')`).map((r) => r.detail).join(" ");
    expect(plan).toMatch(/USING (COVERING )?INDEX/);
  });

  it("backfills note_aliases from existing notes when migrating", () => {
    const dir = mkdtempSync(join(tmpdir(), "mivra-aliases-"));
    dirs.push(dir);
    const migrations = join(dir, "drizzle");
    cpSync(new URL("../drizzle", import.meta.url), migrations, { recursive: true });
    const journalPath = join(migrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
    const last = journal.entries.findIndex((e) => readFileSync(join(migrations, `${e.tag}.sql`), "utf8").includes("CREATE TABLE `note_aliases`"));
    expect(last).toBeGreaterThan(0);
    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, last) }));

    const file = join(dir, "mivra.db");
    const before = openDb(file, { migrationsFolder: migrations });
    const now = Date.now();
    before.run(sql`insert into vault_imports (id, name, source, created_at, updated_at) values ('i', 'Vault', 'obsidian', ${now}, ${now})`);
    const note = (id: string, aliases: string) =>
      before.run(sql`insert into notes (id, import_id, path, title, title_key, aliases, body, hash, created_at, updated_at)
        values (${id}, 'i', ${`${id}.md`}, ${id}, ${id}, ${aliases}, '', 'h', ${now}, ${now})`);
    note("a", JSON.stringify(["first", "second"]));
    note("b", "[]");
    note("c", JSON.stringify(["third"]));
    before.$client.close();

    const after = openDb(file);
    try {
      expect(after.select().from(noteAliases).all().sort((x, y) => x.aliasKey.localeCompare(y.aliasKey))).toEqual([
        { noteId: "a", aliasKey: "first" },
        { noteId: "a", aliasKey: "second" },
        { noteId: "c", aliasKey: "third" },
      ]);
      expect(createNoteStore(after).linkCandidates("i", ["third"]).map((n) => n.id)).toEqual(["c"]);
    } finally {
      after.$client.close();
    }
  });
});
