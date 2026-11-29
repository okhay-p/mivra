import { createRoute, z } from "@hono/zod-openapi";
import { DocumentView, MAX_TEXT_SOURCE_CHARS, MAX_TEXT_SOURCE_TITLE_CHARS, SourceView } from "@mivra/protocol";
import { bodyLimit } from "hono/body-limit";
import { Conflict, type SessionDocumentRow, type SessionStore, type SourceLibraryRow } from "../store/session-store.js";
import { MAX_DOCUMENTS_PER_SESSION, TOO_MANY_DOCUMENTS } from "./attach.js";
import { DocumentError } from "./extract.js";
import { prepareTextSource } from "./text-source.js";

const ErrorBody = z.object({ error: z.string() });
const errorResponse = (description: string) => ({ description, content: { "application/json": { schema: ErrorBody } } });

const SessionParams = z.object({ id: z.string() });
const SourceParams = z.object({ id: z.string() });
const SessionDocumentParams = z.object({ id: z.string(), documentId: z.string() });

const TextSourceBody = z.object({
  title: z.string().max(MAX_TEXT_SOURCE_TITLE_CHARS * 2).optional(),
  content: z.string(),
  kind: z.enum(["text", "markdown"]).optional(),
});

const CreateTextSourceBody = TextSourceBody.extend({
  sessionId: z.string().min(1).optional(),
});

const AttachDocumentBody = z.object({
  documentId: z.string().min(1),
});

/** Caps the raw JSON request body for pasted text/Markdown sources before JSON parsing (ADR-010). */
export const textSourceBodyLimit = bodyLimit({
  maxSize: MAX_TEXT_SOURCE_CHARS * 4 + 16 * 1024,
  onError: (c) => c.json({ error: `This text is over the ${MAX_TEXT_SOURCE_CHARS.toLocaleString("en")} character limit.` }, 413),
});

export function toDocumentJson(row: SessionDocumentRow): DocumentView {
  return {
    id: row.id,
    sessionId: row.sessionId,
    messageId: row.messageId,
    filename: row.filename,
    kind: row.kind,
    byteSize: row.byteSize,
    pageCount: row.pageCount,
    pagesWithText: row.pagesWithText,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toSourceJson(row: SourceLibraryRow): SourceView {
  return {
    id: row.id,
    filename: row.filename,
    kind: row.kind,
    byteSize: row.byteSize,
    textChars: row.textChars,
    pageCount: row.pageCount,
    pagesWithText: row.pagesWithText,
    status: row.status,
    attachmentCount: row.attachmentCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export const listSourcesRoute = createRoute({
  method: "get",
  path: "/sources",
  description: "All documents in the Source Library, newest first, with how many sessions currently attach each one (ADR-018).",
  responses: {
    200: { description: "Library sources", content: { "application/json": { schema: z.array(SourceView) } } },
  },
});

export const createTextSourceRoute = createRoute({
  method: "post",
  path: "/sources/text",
  description: "Save pasted text or Markdown as a Source Library document, optionally attaching it to a session (ADR-010, ADR-018).",
  request: { body: { content: { "application/json": { schema: CreateTextSourceBody } } } },
  responses: {
    201: { description: "The stored source", content: { "application/json": { schema: SourceView } } },
    404: errorResponse("Unknown session"),
    409: errorResponse("The session has too many documents"),
    413: errorResponse("Text too large"),
    422: errorResponse("Too little text to save"),
  },
});

export const deleteSourceRoute = createRoute({
  method: "delete",
  path: "/sources/{id}",
  description: "Permanently delete a document from the Source Library, detaching it from every session and removing its text from search.",
  request: { params: SourceParams },
  responses: {
    204: { description: "Deleted" },
    404: errorResponse("Unknown source"),
  },
});

export const createSessionTextDocumentRoute = createRoute({
  method: "post",
  path: "/sessions/{id}/documents/text",
  description: "Save pasted text or Markdown into the Source Library and attach it to this session (ADR-010, ADR-018).",
  request: {
    params: SessionParams,
    body: { content: { "application/json": { schema: TextSourceBody } } },
  },
  responses: {
    201: { description: "The stored and attached document", content: { "application/json": { schema: DocumentView } } },
    404: errorResponse("Unknown session"),
    409: errorResponse("The session has too many documents"),
    413: errorResponse("Text too large"),
    422: errorResponse("Too little text to save"),
  },
});

export const attachSessionDocumentRoute = createRoute({
  method: "post",
  path: "/sessions/{id}/documents/attach",
  description: "Attach an existing Source Library document to this session without re-uploading (ADR-018).",
  request: {
    params: SessionParams,
    body: { content: { "application/json": { schema: AttachDocumentBody } } },
  },
  responses: {
    201: { description: "The attached document", content: { "application/json": { schema: DocumentView } } },
    404: errorResponse("Unknown session or document"),
    409: errorResponse("The session has too many documents"),
  },
});

export const detachSessionDocumentRoute = createRoute({
  method: "delete",
  path: "/sessions/{id}/documents/{documentId}",
  description: "Detach a document from this session while keeping it in the Source Library (ADR-018).",
  request: { params: SessionDocumentParams },
  responses: {
    204: { description: "Detached" },
    404: errorResponse("Unknown session or attachment"),
  },
});

export type SourceRouteError = { status: 404 | 409 | 413 | 422; message: string };

export function createTextSourceInStore(
  store: SessionStore,
  body: z.infer<typeof CreateTextSourceBody>,
): { ok: true; source: SourceView } | { ok: false; error: SourceRouteError } {
  if (body.sessionId && !store.findSession(body.sessionId)) {
    return { ok: false, error: { status: 404, message: "Session not found" } };
  }
  try {
    const prepared = prepareTextSource(body);
    const created = store.createDocument(
      {
        sessionId: body.sessionId ?? null,
        filename: prepared.filename,
        kind: prepared.kind,
        byteSize: prepared.byteSize,
        textChars: prepared.textChars,
        pageCount: prepared.pageCount,
        pagesWithText: prepared.pagesWithText,
      },
      prepared.chunks,
      MAX_DOCUMENTS_PER_SESSION,
    );
    return {
      ok: true,
      source: toSourceJson({ ...created, attachmentCount: body.sessionId ? 1 : 0 }),
    };
  } catch (error) {
    if (error instanceof Conflict) return { ok: false, error: { status: 409, message: TOO_MANY_DOCUMENTS } };
    if (error instanceof DocumentError) {
      return { ok: false, error: { status: error.code === "too_large" ? 413 : 422, message: error.message } };
    }
    throw error;
  }
}

export function createSessionTextDocumentInStore(
  store: SessionStore,
  sessionId: string,
  body: z.infer<typeof TextSourceBody>,
): { ok: true; document: DocumentView } | { ok: false; error: SourceRouteError } {
  if (!store.findSession(sessionId)) {
    return { ok: false, error: { status: 404, message: "Session not found" } };
  }
  try {
    const prepared = prepareTextSource(body);
    const created = store.createDocument(
      {
        sessionId,
        filename: prepared.filename,
        kind: prepared.kind,
        byteSize: prepared.byteSize,
        textChars: prepared.textChars,
        pageCount: prepared.pageCount,
        pagesWithText: prepared.pagesWithText,
      },
      prepared.chunks,
      MAX_DOCUMENTS_PER_SESSION,
    );
    return {
      ok: true,
      document: toDocumentJson({ ...created, sessionId, messageId: null, attachedAt: created.createdAt }),
    };
  } catch (error) {
    if (error instanceof Conflict) return { ok: false, error: { status: 409, message: TOO_MANY_DOCUMENTS } };
    if (error instanceof DocumentError) {
      return { ok: false, error: { status: error.code === "too_large" ? 413 : 422, message: error.message } };
    }
    throw error;
  }
}

export function attachDocumentInStore(
  store: SessionStore,
  sessionId: string,
  documentId: string,
): { ok: true; document: DocumentView } | { ok: false; error: { status: 404 | 409; message: string } } {
  if (!store.findSession(sessionId)) {
    return { ok: false, error: { status: 404, message: "Session not found" } };
  }
  try {
    const attached = store.attachDocument(sessionId, documentId, MAX_DOCUMENTS_PER_SESSION);
    if (!attached) return { ok: false, error: { status: 404, message: "Document not found" } };
    return { ok: true, document: toDocumentJson(attached) };
  } catch (error) {
    if (error instanceof Conflict) return { ok: false, error: { status: 409, message: TOO_MANY_DOCUMENTS } };
    throw error;
  }
}
