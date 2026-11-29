/**
 * Passage receipts (see `@mivra/protocol`'s citation.ts for the marker format). This module makes the refs Mivra
 * hands the model with each excerpt, keeps only the markers that name a passage the model was actually shown in that
 * turn or lesson, and reads a cited passage back for the excerpt drawer.
 */
import { createHash } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import {
  ANY_CITATION_MARKER,
  CitationResolveRequest,
  CitationResolveResponse,
  citationMarker,
  MAX_CITATION_MARKER_CHARS,
  parseCitationRef,
  type ResolvedCitation,
} from "@mivra/protocol";
import type { UIMessage, UIMessageChunk } from "ai";
import { extractNoteSections } from "../notes/parse.js";
import type { NoteStore } from "../store/note-store.js";
import type { SessionStore } from "../store/session-store.js";

/** A heading path as stored (`A > B`), or none, as the 8 hex characters a note ref carries. */
export const headingKey = (heading: string | null) => createHash("sha256").update(heading ?? "").digest("hex").slice(0, 8);

export const documentCitationRef = (documentId: string, page: number) => `doc:${documentId}:p${page}`;
export const noteCitationRef = (noteId: string, heading: string | null) => `note:${noteId}:${headingKey(heading)}`;

/** What an excerpt row carries for the model to copy: the whole marker, so it needn't build one. */
export const citeField = (ref: string) => citationMarker(ref);

/**
 * `text` with every `[cite:...]` marker removed unless it names a passage in `shown`. Anything else written as a
 * marker, well formed or not, is untrusted model output with nothing behind it, so it goes; no marker is ever added.
 */
export function verifyCitations(text: string, shown: ReadonlySet<string>): string {
  if (!text.includes("[cite:")) return text;
  return text.replace(ANY_CITATION_MARKER, (marker) => {
    const ref = /\[cite:([^\]]*)\]$/.exec(marker)?.[1];
    return ref !== undefined && shown.has(ref) && parseCitationRef(ref) ? marker : "";
  });
}

/** A stored reply with each text part's markers checked against what the turn showed. */
export function verifyReplyCitations<M extends UIMessage>(message: M, shown: ReadonlySet<string>): M {
  return { ...message, parts: message.parts.map((part) => (part.type === "text" ? { ...part, text: verifyCitations(part.text, shown) } : part)) };
}

const PREFIX = "[cite:";
/** Whether `tail`, which starts with `[`, could still grow into a marker. */
const couldOpenMarker = (tail: string) => !/[\]\n]/.test(tail) && (PREFIX.startsWith(tail) || tail.startsWith(PREFIX));

/**
 * Where the text that's safe to check now ends: before a marker that may still be open, and before the spaces in
 * front of it (or at the very end), which a marker that follows would take with it when stripped.
 */
function settledEnd(text: string): number {
  let end = text.length;
  for (let at = text.indexOf("[", Math.max(0, text.length - MAX_CITATION_MARKER_CHARS)); at >= 0; at = text.indexOf("[", at + 1)) {
    if (couldOpenMarker(text.slice(at))) {
      end = at;
      break;
    }
  }
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return end;
}

/**
 * Checks markers in the reply as it streams to the client, so a learner never sees one Mivra didn't verify, even for
 * a moment. Text that might be part of a marker is held until it can be decided. The held text is checked by the same
 * rule as the stored reply (verifyCitations), split only where no marker or its leading spaces can straddle the split,
 * so what streamed and what's stored match.
 */
export function citationStreamFilter(shown: ReadonlySet<string>): TransformStream<UIMessageChunk, UIMessageChunk> {
  const held = new Map<string, string>();
  const release = (id: string, controller: TransformStreamDefaultController<UIMessageChunk>) => {
    const rest = held.get(id);
    held.delete(id);
    const text = rest ? verifyCitations(rest, shown) : "";
    if (text) controller.enqueue({ type: "text-delta", id, delta: text });
  };
  return new TransformStream({
    transform(chunk, controller) {
      if (chunk.type === "text-delta") {
        const text = (held.get(chunk.id) ?? "") + chunk.delta;
        const end = settledEnd(text);
        held.set(chunk.id, text.slice(end));
        const settled = verifyCitations(text.slice(0, end), shown);
        if (settled) controller.enqueue({ ...chunk, delta: settled });
        return;
      }
      if (chunk.type === "text-end") release(chunk.id, controller);
      else if (chunk.type === "finish" || chunk.type === "abort" || chunk.type === "error") for (const id of [...held.keys()]) release(id, controller);
      controller.enqueue(chunk);
    },
    flush(controller) {
      for (const id of [...held.keys()]) release(id, controller);
    },
  });
}

/** Generous safety cap so multi-chunk pages and long note sections keep the cited passage intact. */
const MAX_PASSAGE_CHARS = 50_000;
const clip = (text: string) => (text.length <= MAX_PASSAGE_CHARS ? text : `${text.slice(0, MAX_PASSAGE_CHARS).replace(/[\uD800-\uDBFF]$/, "")}…`);
const headingLabel = (heading: string | null) => (heading ? heading.split(" > ").join(" › ") : undefined);

export interface CitationSources {
  store: Pick<SessionStore, "findDocument" | "documentPageChunks">;
  notes?: Pick<NoteStore, "findNote">;
}

/**
 * Each ref's passage as it is now, for the excerpt drawer. A source deleted since, or a note re-imported without the
 * cited heading, comes back as `missing` or `changed` with whatever is still known, never as made-up text.
 */
export function resolveCitations({ store, notes }: CitationSources, refs: string[]): ResolvedCitation[] {
  return [...new Set(refs)].map((ref): ResolvedCitation => {
    const parsed = parseCitationRef(ref);
    if (!parsed) return { ref, status: "invalid" };
    if (parsed.kind === "doc") {
      const document = store.findDocument(parsed.documentId);
      if (!document) return { ref, status: "missing", kind: "doc" };
      const locator = `${document.kind === "pptx" ? "Slide" : document.kind === "pdf" ? "Page" : "Section"} ${parsed.page}`;
      const chunks = store.documentPageChunks(document.id, parsed.page, 200);
      const text = chunks.map((c) => c.text).join("\n\n").trim();
      return text ? { ref, status: "ok", kind: "doc", source: document.filename, locator, text: clip(text) } : { ref, status: "changed", kind: "doc", source: document.filename, locator };
    }
    const note = notes?.findNote(parsed.noteId);
    if (!note) return { ref, status: "missing", kind: "note" };
    // Resolve against parsed heading sections directly, independent of retrieval chunk packing.
    // A parent heading includes its subsections so a citation on a packed parent chunk still shows its child text.
    const sections = extractNoteSections(note.body).sections;
    const direct = sections.filter((s) => headingKey(s.heading) === parsed.headingKey);
    const matchedHeading = direct[0]?.heading;
    const under =
      direct.length === 0
        ? []
        : matchedHeading === null
          ? direct
          : sections.filter((s) => s.heading === matchedHeading || (s.heading !== null && s.heading.startsWith(`${matchedHeading} > `)));
    const text = under
      .map((s) => {
        const body = s.text || (s.heading?.split(" > ").at(-1) ?? "");
        if (!body) return "";
        return s.heading && s.heading !== matchedHeading ? `${headingLabel(s.heading)}\n${body}` : body;
      })
      .filter(Boolean)
      .join("\n\n")
      .trim();
    const locator = headingLabel(matchedHeading ?? null);
    if (!text) return { ref, status: "changed", kind: "note", source: note.title };
    return { ref, status: "ok", kind: "note", source: note.title, ...(locator ? { locator } : {}), text: clip(text) };
  });
}

/** `POST /api/citations/resolve`. Registered in app.ts; its handler is `resolveCitationsHandler`. */
export const resolveCitationsRoute = createRoute({
  method: "post",
  path: "/citations/resolve",
  description:
    "Reads cited passages back for the excerpt drawer: each ref's current text, or why it can't be shown (the source was deleted, or re-imported without that heading).",
  request: { body: { content: { "application/json": { schema: CitationResolveRequest } } } },
  responses: {
    200: { description: "Each distinct ref, in the order asked", content: { "application/json": { schema: CitationResolveResponse } } },
    400: { description: "Not a list of refs", content: { "application/json": { schema: z.object({ error: z.string() }) } } },
  },
});
