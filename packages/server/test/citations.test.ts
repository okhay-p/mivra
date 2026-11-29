import { citationRefsIn, parseCitationRef, type ResolvedCitation, type VaultFile } from "@mivra/protocol";
import type { UIMessage, UIMessageChunk } from "ai";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import {
  citationStreamFilter,
  documentCitationRef,
  headingKey,
  noteCitationRef,
  resolveCitations,
  verifyCitations,
} from "../src/citations/citations.js";
import { openDb } from "../src/db/client.js";
import { messages, notes as notesTable, runs } from "../src/db/schema.js";
import { createNoteStore } from "../src/store/note-store.js";
import { createSessionStore } from "../src/store/session-store.js";

vi.setConfig({ testTimeout: 30_000 });

const auth = { authorization: "Bearer t" };
const json = { ...auth, "content-type": "application/json" };
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

const DOC = "11111111-2222-3333-4444-555555555555";
const NOTE = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const FAKE_NOTE = `note:${NOTE}:${headingKey("Made up")}`;

describe("citation refs", () => {
  it("name a document page and a note heading by stable ids, never a chunk row id", () => {
    expect(documentCitationRef(DOC, 3)).toBe(`doc:${DOC}:p3`);
    expect(parseCitationRef(documentCitationRef(DOC, 3))).toEqual({ kind: "doc", documentId: DOC, page: 3 });
    const ref = noteCitationRef(NOTE, "Recursion > Base case");
    expect(ref).toBe(noteCitationRef(NOTE, "Recursion > Base case"));
    expect(ref).not.toBe(noteCitationRef(NOTE, "Recursion"));
    expect(parseCitationRef(ref)).toEqual({ kind: "note", noteId: NOTE, headingKey: headingKey("Recursion > Base case") });
    for (const bad of ["doc:x:p0", "doc:x:3", "note:x:XYZ", "chunk:12", `doc:${"a".repeat(65)}:p1`, ""]) expect(parseCitationRef(bad)).toBeUndefined();
  });
});

describe("verifyCitations", () => {
  const shown = new Set([documentCitationRef(DOC, 3)]);

  it("keeps markers for passages shown and strips the rest, with the space before them", () => {
    const text = `Shown [cite:doc:${DOC}:p3]. Unshown page [cite:doc:${DOC}:p4]. Made up [cite:${FAKE_NOTE}]. Malformed [cite:whatever] and [cite:]!`;
    expect(verifyCitations(text, shown)).toBe(`Shown [cite:doc:${DOC}:p3]. Unshown page. Made up. Malformed and!`);
  });

  it("strips every marker when nothing was shown, and leaves other brackets alone", () => {
    expect(verifyCitations(`A [link](https://x.y) and [cite:doc:${DOC}:p3] [b]`, new Set())).toBe("A [link](https://x.y) and [b]");
  });

  it("streams the same text as it stores, however the reply is split", async () => {
    const reply = `Intro  [cite:doc:${DOC}:p3] then [cite:doc:${DOC}:p9], [c not a marker, [cite:${FAKE_NOTE}]\n[cite:doc:${DOC}:p3]end [cite:unclosed`;
    for (const size of [1, 2, 3, 5, 7, 11, 1000]) {
      const deltas = Array.from({ length: Math.ceil(reply.length / size) }, (_, i) => reply.slice(i * size, (i + 1) * size));
      const chunks: UIMessageChunk[] = [
        { type: "text-start", id: "t" },
        ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
        { type: "text-end", id: "t" },
        { type: "finish" },
      ];
      const out: UIMessageChunk[] = [];
      const reader = simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }).pipeThrough(citationStreamFilter(shown)).getReader();
      for (let next = await reader.read(); !next.done; next = await reader.read()) out.push(next.value);
      const streamed = out.flatMap((c) => (c.type === "text-delta" ? [c.delta] : [])).join("");
      expect(streamed, `split every ${size}`).toBe(verifyCitations(reply, shown));
      // No unchecked marker reaches the client, even for a moment.
      for (const c of out) if (c.type === "text-delta") expect(c.delta).not.toContain(`p9]`);
      expect(out.at(-1)?.type).toBe("finish");
      expect(out.findIndex((c) => c.type === "text-end")).toBeGreaterThan(out.findLastIndex((c) => c.type === "text-delta"));
    }
  });
});

const textOf = (content: unknown) => (typeof content === "string" ? content : (content as { text?: string }[]).map((p) => p.text ?? "").join(""));
/** The cite markers Mivra put in the prompt's excerpts. */
const citesIn = (prompt: readonly { content: unknown }[]) => citationRefsIn(prompt.map((m) => textOf(m.content)).join("\n"));

/** A model that cites the first passage it was shown, an unshown page of a real document, and a made-up note. */
function citingModel(otherDoc: () => string | undefined) {
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const distilling = JSON.stringify(prompt).includes("Mivra distillation request");
      const shown = citesIn(prompt)[0];
      const reply = distilling
        ? '{"concepts":[]}'
        : `Grounded${shown ? ` [cite:${shown}]` : ""}. Unshown [cite:doc:${otherDoc() ?? DOC}:p99]. Invented [cite:${FAKE_NOTE}].`;
      // Split mid-marker, as providers do.
      const deltas = reply.match(/.{1,4}/gs) ?? [];
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start" as const, id: "t" },
            ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
            { type: "text-end" as const, id: "t" },
            { type: "finish" as const, finishReason: { unified: "stop" as const, raw: "stop" }, usage },
          ],
        }) as never,
      };
    },
  });
}

function setup() {
  const db = openDb(":memory:");
  let documentId: string | undefined;
  const model = citingModel(() => documentId);
  const app = createApp({ db, model: () => model, security: { token: "t", allowedHosts: [] } });
  const store = createSessionStore(db);
  const notes = createNoteStore(db);
  const newSession = async () => ((await (await app.request("/api/sessions", { method: "POST", headers: auth })).json()) as { id: string }).id;
  const importVault = async (files: VaultFile[], id?: string) => {
    const res = await app.request(id ? `/api/imports/${id}/files` : "/api/imports", { method: id ? "PUT" : "POST", headers: json, body: JSON.stringify(id ? { files } : { name: "Vault", files }) });
    expect(res.status).toBeLessThan(300);
    const importId = id ?? ((await res.json()) as { import: { id: string } }).import.id;
    await vi.waitFor(async () => {
      const view = (await (await app.request(`/api/imports/${importId}/distillation`, { headers: auth })).json()) as { status: string };
      expect(["queued", "running"]).not.toContain(view.status);
    });
    return importId;
  };
  const addDocument = (sessionId: string) => {
    const row = store.createDocument(
      { sessionId, filename: "Algorithms.pdf", kind: "pdf", byteSize: 10, textChars: 100, pageCount: 3, pagesWithText: 2 },
      [
        { page: 1, seq: 0, text: "Preface and thanks." },
        { page: 2, seq: 1, text: "Dijkstra's algorithm finds shortest paths with a priority queue." },
      ],
      5,
    );
    documentId = row.id;
    return row;
  };
  /** Runs a turn; returns what the client streamed and what was stored. */
  const turn = async (sessionId: string, text: string) => {
    const message: UIMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] };
    const res = await app.request(`/api/sessions/${sessionId}/chat`, { method: "POST", headers: json, body: JSON.stringify({ message }) });
    expect(res.status).toBe(200);
    const sse = await res.text();
    await vi.waitFor(() => expect(db.select().from(runs).where(eq(runs.sessionId, sessionId)).all().every((r) => r.status !== "running")).toBe(true));
    const streamed = sse
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)) as { type: string; delta?: string })
      .flatMap((c) => (c.type === "text-delta" ? [c.delta!] : []))
      .join("");
    const stored = db.select().from(messages).where(eq(messages.sessionId, sessionId)).all().findLast((m) => m.role === "assistant")!;
    const storedText = (stored.parts as { type: string; text?: string }[]).flatMap((p) => (p.type === "text" ? [p.text!] : [])).join("");
    const prompt = model.doStreamCalls.at(-1)!.prompt;
    return { streamed, storedText, shown: citesIn(prompt) };
  };
  const resolve = async (refs: string[]) => {
    const res = await app.request("/api/citations/resolve", { method: "POST", headers: json, body: JSON.stringify({ refs }) });
    expect(res.status).toBe(200);
    return ((await res.json()) as { citations: ResolvedCitation[] }).citations;
  };
  return { app, db, store, notes, newSession, importVault, addDocument, turn, resolve };
}

describe("citations in a chat turn", () => {
  it("hands the model a cite marker per document excerpt and keeps only the markers it showed", async () => {
    const { newSession, addDocument, turn, resolve } = setup();
    const sessionId = await newSession();
    const document = addDocument(sessionId);
    const { streamed, storedText, shown } = await turn(sessionId, "How does Dijkstra use a priority queue?");
    const ref = documentCitationRef(document.id, 2);
    expect(shown).toContain(ref);
    expect(storedText).toBe(`Grounded [cite:${ref}]. Unshown. Invented.`);
    expect(streamed).toBe(storedText);

    expect(await resolve([ref])).toEqual([{ ref, status: "ok", kind: "doc", source: "Algorithms.pdf", locator: "Page 2", text: "Dijkstra's algorithm finds shortest paths with a priority queue." }]);
  });

  it("shows a deleted document's receipt as missing, not as a passage", async () => {
    const { store, newSession, addDocument, turn, resolve } = setup();
    const sessionId = await newSession();
    const document = addDocument(sessionId);
    await turn(sessionId, "Dijkstra priority queue");
    const ref = documentCitationRef(document.id, 2);
    store.deleteDocument(document.id);
    expect(await resolve([ref])).toEqual([{ ref, status: "missing", kind: "doc" }]);
    expect(await resolve([documentCitationRef(document.id, 2), "doc:../../etc:p1", "nonsense"])).toEqual([
      { ref, status: "missing", kind: "doc" },
      { ref: "doc:../../etc:p1", status: "invalid" },
      { ref: "nonsense", status: "invalid" },
    ]);
  });

  it("cites a note by its heading, keeps the ref across a re-import, and falls back when the heading or note goes", async () => {
    const { db, newSession, importVault, turn, resolve } = setup();
    const vault: VaultFile[] = [
      { path: "CS/Recursion.md", text: "# Recursion\nA function that calls itself.\n## Base case\nEvery recursion needs a base case that stops it.\n" },
      { path: "CS/Other.md", text: "Unrelated.\n" },
    ];
    const importId = await importVault(vault);
    const noteId = db.select().from(notesTable).all().find((n) => n.path === "CS/Recursion.md")!.id;
    const { storedText, streamed, shown } = await turn(await newSession(), "Why does recursion need a base case that stops it?");
    const ref = shown[0]!;
    expect(parseCitationRef(ref)).toMatchObject({ kind: "note", noteId });
    expect(storedText).toBe(`Grounded [cite:${ref}]. Unshown. Invented.`);
    expect(streamed).toBe(storedText);
    const [first] = await resolve([ref]);
    expect(first).toMatchObject({ status: "ok", kind: "note", source: "Recursion" });
    expect(first!.text).toContain("needs a base case");

    // The same note and heading, imported again: its chunks get new row ids, but the receipt still opens.
    await importVault([{ ...vault[0]!, text: `${vault[0]!.text}More text.\n` }, vault[1]!], importId);
    expect(db.select().from(notesTable).all().find((n) => n.path === "CS/Recursion.md")!.id).toBe(noteId);
    expect((await resolve([ref]))[0]).toMatchObject({ status: "ok", source: "Recursion" });

    // Imported again without that heading: the note is there, the passage isn't.
    await importVault([{ path: "CS/Recursion.md", text: "# Loops\nRewritten under another heading.\n" }, vault[1]!], importId);
    expect(await resolve([ref])).toEqual([{ ref, status: "changed", kind: "note", source: "Recursion" }]);

    // The note itself gone.
    await importVault([vault[1]!], importId);
    expect(await resolve([ref])).toEqual([{ ref, status: "missing", kind: "note" }]);
  });

  it("refuses an empty or oversized request", async () => {
    const { app } = setup();
    for (const refs of [[], Array.from({ length: 51 }, (_, i) => `doc:x:p${i + 1}`)]) {
      const res = await app.request("/api/citations/resolve", { method: "POST", headers: json, body: JSON.stringify({ refs }) });
      expect(res.status).toBe(400);
    }
  });
});

describe("resolveCitations", () => {
  it("reads a slide's text with its unit and reports a page with no text as changed", () => {
    const db = openDb(":memory:");
    const store = createSessionStore(db);
    const session = store.createSession();
    const deck = store.createDocument({ sessionId: session.id, filename: "Deck.pptx", kind: "pptx", byteSize: 1, textChars: 1, pageCount: 2, pagesWithText: 1 }, [{ page: 1, seq: 0, text: "Slide one" }], 5);
    expect(resolveCitations({ store }, [documentCitationRef(deck.id, 1), documentCitationRef(deck.id, 2)])).toEqual([
      { ref: documentCitationRef(deck.id, 1), status: "ok", kind: "doc", source: "Deck.pptx", locator: "Slide 1", text: "Slide one" },
      { ref: documentCitationRef(deck.id, 2), status: "changed", kind: "doc", source: "Deck.pptx", locator: "Slide 2" },
    ]);
    // Without a note store, a note ref has nothing to resolve against.
    expect(resolveCitations({ store }, [FAKE_NOTE])).toEqual([{ ref: FAKE_NOTE, status: "missing", kind: "note" }]);
  });

  it("resolves unchanged note headings even when shortening an earlier section repacks them into one chunk", async () => {
    const { db, importVault, resolve } = setup();
    const longA = "Section A intro. ".repeat(120);
    const bodyB = "Unchanged section B holds the key invariant.";
    const importId = await importVault([{ path: "CS/Pack.md", text: `# Section A\n${longA}\n## Section B\n${bodyB}\n` }]);
    const noteId = db.select().from(notesTable).all().find((n) => n.path === "CS/Pack.md")!.id;
    const refB = noteCitationRef(noteId, "Section A > Section B");
    expect((await resolve([refB]))[0]).toMatchObject({ status: "ok", locator: "Section A › Section B", text: bodyB });

    // Shortening Section A causes chunk packing to fold Section B into A's chunk; B's receipt still resolves.
    await importVault([{ path: "CS/Pack.md", text: `# Section A\nShort A.\n## Section B\n${bodyB}\n` }], importId);
    expect((await resolve([refB]))[0]).toMatchObject({ status: "ok", locator: "Section A › Section B", text: bodyB });
  });

  it("preserves later chunks on a long multi-chunk page without clipping at 2,400 chars", () => {
    const db = openDb(":memory:");
    const store = createSessionStore(db);
    const session = store.createSession();
    const doc = store.createDocument(
      { sessionId: session.id, filename: "Long.pdf", kind: "pdf", byteSize: 5000, textChars: 5000, pageCount: 1, pagesWithText: 1 },
      [
        { page: 1, seq: 0, text: "A".repeat(1600) },
        { page: 1, seq: 1, text: "B".repeat(1600) },
        { page: 1, seq: 2, text: "The crucial theorem appears in chunk three." },
      ],
      5,
    );
    const [resolved] = resolveCitations({ store }, [documentCitationRef(doc.id, 1)]);
    expect(resolved).toMatchObject({ status: "ok", kind: "doc", locator: "Page 1" });
    expect(resolved!.text).toContain("The crucial theorem appears in chunk three.");
  });

  it("aligns citation markers to each packed sibling and unheaded section boundary", async () => {
    const { db, newSession, importVault, turn, resolve } = setup();
    await importVault([
      { path: "CS/Siblings.md", text: "Unheaded preamble about graphs.\n# Section A\nShort introduction.\n# Section B\nThe key invariant is preserved.\n" },
    ]);
    const noteId = db.select().from(notesTable).all().find((n) => n.path === "CS/Siblings.md")!.id;
    const { shown } = await turn(await newSession(), "How is the key invariant preserved?");
    const refPreamble = noteCitationRef(noteId, null);
    const refA = noteCitationRef(noteId, "Section A");
    const refB = noteCitationRef(noteId, "Section B");
    expect(shown).toEqual(expect.arrayContaining([refPreamble, refA, refB]));
    const resolved = await resolve([refPreamble, refA, refB]);
    expect(resolved[0]).toMatchObject({ status: "ok", text: "Unheaded preamble about graphs." });
    expect(resolved[1]).toMatchObject({ status: "ok", locator: "Section A", text: "Short introduction." });
    expect(resolved[2]).toMatchObject({ status: "ok", locator: "Section B", text: "The key invariant is preserved." });
  });

  it("enforces MAX_NOTE_CHARS after expanding packed outline sections and restricts citable refs to retained rows", async () => {
    const { db, newSession, importVault, turn } = setup();
    const outline = Array.from({ length: 30 }, (_, i) => `# Topic ${i + 1}\nShort graph note ${i + 1}.`).join("\n");
    await importVault([{ path: "CS/Outline.md", text: outline }]);
    const noteId = db.select().from(notesTable).all().find((n) => n.path === "CS/Outline.md")!.id;
    const { shown } = await turn(await newSession(), "Tell me about graph note");
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(30);
    // The 30th heading was dropped by the budget, so it must not be citable.
    expect(shown).not.toContain(noteCitationRef(noteId, "Topic 30"));
  });

  it("preserves the surviving section's heading when a bodyless sibling heading precedes it", async () => {
    const { db, newSession, importVault, turn, resolve } = setup();
    await importVault([
      { path: "CS/OutlineSibling.md", text: "# Empty outline heading\n# Invariants\nThe key invariant is preserved.\n" },
    ]);
    const noteId = db.select().from(notesTable).all().find((n) => n.path === "CS/OutlineSibling.md")!.id;
    const { shown } = await turn(await newSession(), "How is the key invariant preserved?");
    const refInvariants = noteCitationRef(noteId, "Invariants");
    const refEmpty = noteCitationRef(noteId, "Empty outline heading");
    expect(shown).toContain(refInvariants);
    expect(shown).not.toContain(refEmpty);
    const [resolved] = await resolve([refInvariants]);
    expect(resolved).toMatchObject({ status: "ok", locator: "Invariants", text: "The key invariant is preserved." });
  });
});
