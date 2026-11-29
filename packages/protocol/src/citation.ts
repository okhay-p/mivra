import { z } from "zod";

/**
 * Passage receipts: the tutor cites an excerpt it was shown by copying the excerpt's `cite` marker into its reply,
 * as `[cite:<ref>]`. A ref names a passage by what stays stable, never by a chunk's row id (which differs between
 * documents and notes and changes when a vault is imported again):
 *
 * - `doc:<documentId>:p<page>`: a page or slide of an uploaded document.
 * - `note:<noteId>:<headingKey>`: the part of an imported note under one heading path. A note keeps its id across
 *   re-imports while its path stays the same; `headingKey` is a short hash of the heading path, so it survives a
 *   re-import as long as that heading does.
 *
 * Markers are untrusted model output. The server keeps only those naming a passage it showed the model in that
 * turn or lesson, and strips every other `[cite:...]`, so a marker that reaches a client was checked.
 */
export type CitationRef = { kind: "doc"; documentId: string; page: number } | { kind: "note"; noteId: string; headingKey: string };

const ID = "[A-Za-z0-9-]{1,64}";
const REF = `doc:${ID}:p[1-9]\\d{0,5}|note:${ID}:[0-9a-f]{8}`;
const REF_PATTERN = new RegExp(`^(?:${REF})$`);

/** A well-formed marker. Global: use with `matchAll` or `replace`. */
export const CITATION_MARKER = new RegExp(`\\[cite:(${REF})\\]`, "g");

/**
 * Anything written as a marker, well formed or not, with the spaces or tabs before it, so stripping one doesn't leave
 * a stray space before the punctuation that followed it. Bounded, so a lone `[cite:` can't swallow a reply.
 */
export const ANY_CITATION_MARKER = /[ \t]*\[cite:[^\]\n]{0,200}\]/g;

/** The longest marker a stream may need to hold back while it waits for the closing `]`. */
export const MAX_CITATION_MARKER_CHARS = "[cite:".length + 200 + 1;

export const citationMarker = (ref: string) => `[cite:${ref}]`;

export function parseCitationRef(ref: string): CitationRef | undefined {
  if (!REF_PATTERN.test(ref)) return undefined;
  const [kind, id, locator] = ref.split(":") as [string, string, string];
  return kind === "doc" ? { kind: "doc", documentId: id, page: Number(locator.slice(1)) } : { kind: "note", noteId: id, headingKey: locator };
}

/** The refs of the well-formed markers in `text`, each once, in the order they first appear. */
export function citationRefsIn(text: string): string[] {
  return [...new Set([...text.matchAll(CITATION_MARKER)].map((m) => m[1]!))];
}

/** Most refs one resolve request can ask for. */
export const MAX_RESOLVE_REFS = 50;

export const CitationResolveRequest = z.object({ refs: z.array(z.string().max(200)).min(1).max(MAX_RESOLVE_REFS) });
export type CitationResolveRequest = z.infer<typeof CitationResolveRequest>;

/**
 * A cited passage as it is now. `ok`: the passage's current text. `changed`: the source is still there but the
 * passage isn't (a note re-imported without that heading, a page with no text now). `missing`: the source was
 * deleted. `invalid`: not a ref at all.
 */
export const ResolvedCitation = z.object({
  ref: z.string(),
  status: z.enum(["ok", "changed", "missing", "invalid"]),
  kind: z.enum(["doc", "note"]).optional(),
  /** The document's file name or the note's title. */
  source: z.string().optional(),
  /** "Page 3", "Slide 2", or the heading path, such as "Recursion › Base case". */
  locator: z.string().optional(),
  text: z.string().optional(),
});
export type ResolvedCitation = z.infer<typeof ResolvedCitation>;

export const CitationResolveResponse = z.object({ citations: z.array(ResolvedCitation) });
export type CitationResolveResponse = z.infer<typeof CitationResolveResponse>;
