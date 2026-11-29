import { MAX_TEXT_SOURCE_CHARS } from "@mivra/protocol";
import { chunkPages } from "./chunk.js";
import { cleanText, DocumentError, type ExtractedPage } from "./extract.js";
import { sanitizeFilename } from "./upload.js";

/** Matches extract.ts: below this there is nothing useful to read or index. */
const MIN_TEXT_CHARS = 20;

export interface TextSourceInput {
  title?: string;
  content: string;
  kind?: "text" | "markdown";
}

export interface PreparedTextSource {
  filename: string;
  kind: "text" | "markdown";
  byteSize: number;
  textChars: number;
  pageCount: number;
  pagesWithText: number;
  chunks: { page: number; seq: number; text: string }[];
}

function defaultTitle(kind: "text" | "markdown"): string {
  return kind === "markdown" ? "Pasted note.md" : "Pasted text.txt";
}

/**
 * Splits cleaned text into 1-based sections: Markdown breaks at `#`–`###` headings so citations and retrieval
 * preserve heading structure; plain text is a single section.
 */
function splitSections(cleaned: string, kind: "text" | "markdown"): ExtractedPage[] {
  if (kind !== "markdown") return [{ page: 1, text: cleaned }];
  const parts = cleaned
    .split(/\n(?=#{1,3}\s+)/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length <= 1) return [{ page: 1, text: cleaned }];
  return parts.map((text, index) => ({ page: index + 1, text }));
}

/**
 * Validates, cleans, sections and chunks a pasted text or Markdown source (ADR-010, ADR-018).
 * Treated as untrusted data with the same character hygiene as extracted PDF/PPTX files.
 */
export function prepareTextSource(input: TextSourceInput): PreparedTextSource {
  const kind = input.kind ?? "markdown";
  if (input.content.length > MAX_TEXT_SOURCE_CHARS) {
    throw new DocumentError(
      "too_large",
      `This text is over the ${MAX_TEXT_SOURCE_CHARS.toLocaleString("en")} character limit.`,
    );
  }
  const cleaned = cleanText(input.content);
  if (cleaned.replace(/\s/g, "").length < MIN_TEXT_CHARS) {
    throw new DocumentError("no_text", "Paste at least a few words of text to save as a source.");
  }
  const rawTitle = input.title?.trim() ?? "";
  const sanitized = rawTitle ? sanitizeFilename(rawTitle) : "";
  const filename = sanitized && (rawTitle === "document" || sanitized !== "document") ? sanitized : defaultTitle(kind);
  const pages = splitSections(cleaned, kind);
  const chunks = chunkPages(pages);
  return {
    filename,
    kind,
    byteSize: Buffer.byteLength(input.content, "utf8"),
    textChars: chunks.reduce((sum, chunk) => sum + chunk.text.length, 0),
    pageCount: pages.length,
    pagesWithText: pages.length,
    chunks,
  };
}
