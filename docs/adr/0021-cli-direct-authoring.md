---
status: proposed
date: 22 December 2026
---

# ADR-021: Direct authoring via HTTP API and CLI for external agents

**Context:** External personal and coding agents running on the learner's machine (such as Hermes, Claude Code, or Codex) often know much more about the learner's active projects, codebases, work history, and immediate goals than Mivra does at the start of a session. Meanwhile, Mivra owns the learning harness: interactive visualizations and checks (ADR-006), deterministic grading and derived concept mastery (ADR-009), just-in-time lesson generation (ADR-011), and spaced review. Today, creating a course or roadmap requires going through an interactive placement chat inside Mivra, and external agents have no structured way to read learner state or author a tailored syllabus/roadmap directly.

**Options:**

- (A) Expose an MCP server (stdio and/or Streamable HTTP) first.
- (B) Expose direct authoring and state endpoints in Mivra's HTTP API plus thin subcommands in the existing `mivra` CLI (with JSON input/output, schema inspection, and a short `SKILL.md` for shell-capable agents), deferring MCP until non-shell or remote MCP-only clients need it.

**Decision:** (B).

- **Split of responsibility.** External agents may author **courses (syllabi)**, **roadmaps**, and **memories** directly using their own model and context. **Individual lessons** are still generated just-in-time by Mivra's own runtime and model (ADR-011), preserving Mivra's interactive artifacts, deterministic grading, and mistake-driven adaptation.
- **Direct course & roadmap creation (proposed amendment to ADR-011 and ADR-019).**
  - `POST /api/courses/direct` accepts a `goal`, optional `kind` (`lessons` | `project`), optional `roadmapNodeId` and `preferredLanguage`, optional `authoredBy` provenance label, and a validated `SyllabusInput`. It creates the course immediately in `active` status (skipping the placement interview, with syllabus version 1 marked `source: "external"`), ready to open Lesson 1 straight away.
  - `POST /api/roadmaps/direct` accepts a `goal`, optional `title`, `placementSummary`, `nodes` (4–15 course-sized nodes), `edges` (validated acyclic DAG), and optional `authoredBy` provenance label. It creates an active roadmap immediately (version 1 marked `source: "external"`).
  - Both endpoints enforce the exact same `@mivra/protocol` validation and store invariants (distinct topic titles, acyclic DAG, unclaimed active roadmap nodes) as Mivra's own tutor tools.
- **Read state and external memories (preserving ADR-006 and ADR-009).**
  - `GET /api/roadmaps` lists roadmap summaries; `GET /api/learner/state` returns a compact snapshot of derived concept mastery, active memories (with held memories still redacted), courses, roadmaps, and due reviews.
  - `POST /api/memories` lets external tools record `goal`, `preference`, `misconception`, or `known` memories with `basis: "external"` and optional `authoredBy` provenance. External memories are visible, editable, and deletable in the Memory panel, and always rank below graded evidence in learner context.
  - Graded evidence (`attempts`), finished lessons, and started roadmap nodes are never writable through external authoring endpoints.
- **Provenance.** Courses, roadmaps, and external memories carry an optional `authoredBy` tag (e.g. `hermes`, `cli`) displayed subtly in the UI so the learner can tell external creations apart from Mivra's own tutor.
- **CLI first, MCP later if needed.** The `mivra` CLI exposes thin HTTP commands (`mivra state`, `mivra courses list|show|create`, `mivra roadmaps list|show|create`, `mivra memory add`, `mivra schema <course|roadmap|memory>`) using the existing local/remote server connection (`~/.mivra/mivra.pid` + `~/.mivra/auth-token`, or `mivra link --server`). Zero extra protocol dependencies and zero idle context-window cost for agents. Because all domain logic lives in the HTTP API and `@mivra/protocol`, an MCP wrapper can be added later with minimal effort if needed.

**Consequences:**

- Shell-capable personal agents (Hermes, Claude Code, Codex) and scripts can inspect what Mivra knows about the learner and drop tailored courses or roadmaps straight into Mivra.
- Accepting this ADR amends ADR-011 and ADR-019 to allow validated external authoring to bypass the in-app placement interview.
- External agents that do not have shell access (e.g. desktop/web-only MCP clients) are not served until a future MCP adapter wraps these HTTP endpoints.
