---
status: proposed
date: 30 November 2026
---

# ADR-018: Source library and optional notebook workspace

**Context:** Uploaded documents (ADR-010) currently belong to a single chat or course session via `documents.session_id` with `ON DELETE CASCADE`. Deleting a session deletes any textbook or slide deck uploaded there, and learners cannot reuse the same textbook across a course and free chats without re-uploading. Learners also want to study from pasted text or Markdown notes without wrapping them in a PDF or importing a full Obsidian vault (ADR-014).

Separately, an advisory review evaluated adding a NotebookLM-style `Notebook` workspace and Mivra-authored saved notes alongside Mivra's existing courses (ADR-011) and imported vaults (ADR-014).

**Options:**
- (A) Replace or overload `Course` (ADR-011) with a general `Notebook` container holding shared sources, chats and notes.
- (B) Ship a full top-level `Notebook` workspace, scoped navigation, and `notebook_notes` immediately alongside `Course`.
- (C) Staged rollout: keep `Course` intact; ship **Stage 1 (Source Library)** first by decoupling document lifecycles from `session_id` and adding pasted text/Markdown sources; defer **Stage 2 (optional `Notebook` grouping and a separate `saved_notes` / `notebook_notes` table)** until cross-course source reuse proves valuable in practice.

**Decision:** (C).

- **Keep `Course` intact (ADR-011).** Never overload or replace `Course`. A course keeps its finite syllabus, just-in-time frozen lessons, placement interview, and `mivra link` project milestones (ADR-016, ADR-017).
- **Stage 1 — Source Library (implemented first):**
  - **Decoupled ownership.** Introduce a `session_documents(session_id, document_id, message_id, attached_at)` join table cascading on session delete or document delete, and make `documents.session_id` nullable with `ON DELETE SET NULL` (backfilling existing rows in migration `0027`).
  - **Independent lifecycle.** Deleting a session detaches its links in `session_documents` without deleting the underlying document from the Source Library. Permanent deletion is explicit (`DELETE /api/sources/:id` or `DELETE /api/documents/:id`), cascading chunks and session links. Existing `/api/sessions/:id/documents` endpoints remain backward-compatible.
  - **Shared grounding.** Both chat turns (`turn-runner.ts`) and course lesson generation (`lessons.ts`) read attached sources through `session_documents`, so attaching one textbook to both a course and a free chat grounds both.
  - **Pasted text and Markdown sources.** Support `kind: "text"` and `"markdown"` sources alongside `"pdf"` and `"pptx"`, capped in size, cleaned and chunked into `document_chunks`, indexed in `document_chunks_fts`, and supplied to the model strictly as untrusted data (ADR-010). Server-side URL and YouTube fetching remains out of scope to avoid introducing an SSRF surface on a Tailscale-exposed local server (ADR-013).
- **Stage 2 — Optional `Notebook` grouping and saved notes (future, contingent on Stage 1 usage):**
  - Once cross-course and cross-chat source reuse proves valuable, an optional `Notebook` grouping layer may sit above `Course` and free chats (never replacing `Course`) to group sources, courses, chats and scoped concept graph views.
  - Mivra-authored saved notes and pins will live in a separate `saved_notes` / `notebook_notes` table rather than the `notes` table. `notes` is strictly owned by `vault_imports` and participates in snapshot diffing, deletion cascades and vault distillation (ADR-014); keeping Mivra-authored notes in their own table avoids fragile guards across every import path while still allowing them to be included in the `Mivra/` Obsidian export.

**Consequences:** Learners can immediately reuse textbooks, slide decks and pasted Markdown/text notes across multiple courses and free chats without losing them when a chat is deleted, at a fraction of the cost and navigation weight of a full Notebook workspace. Existing session-document APIs and display semantics (ADR-010) stay compatible, and Stage 2 can layer on top cleanly if usage warrants it.
