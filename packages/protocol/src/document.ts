import { z } from "zod";

/** The largest file the learner can upload (ADR-010). The server enforces it while reading. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

/** The longest pasted text or Markdown source the server accepts (ADR-018). */
export const MAX_TEXT_SOURCE_CHARS = 500_000;
export const MAX_TEXT_SOURCE_TITLE_CHARS = 120;

export const DocumentKind = z.enum(["pdf", "pptx", "text", "markdown"]);
export type DocumentKind = z.infer<typeof DocumentKind>;

/** What a client sees of a document attached to a session. Its text stays on the server. */
export const DocumentView = z.object({
  id: z.string(),
  sessionId: z.string(),
  messageId: z.string().nullable(),
  filename: z.string(),
  kind: DocumentKind,
  byteSize: z.number().int(),
  pageCount: z.number().int(),
  pagesWithText: z.number().int(),
  status: z.literal("ready"),
  createdAt: z.string().datetime(),
});
export type DocumentView = z.infer<typeof DocumentView>;

/** What a client sees of a document in the Source Library (ADR-018). Its text stays on the server. */
export const SourceView = z.object({
  id: z.string(),
  filename: z.string(),
  kind: DocumentKind,
  byteSize: z.number().int(),
  textChars: z.number().int(),
  pageCount: z.number().int(),
  pagesWithText: z.number().int(),
  status: z.literal("ready"),
  attachmentCount: z.number().int(),
  createdAt: z.string().datetime(),
});
export type SourceView = z.infer<typeof SourceView>;
