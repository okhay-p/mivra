---
status: accepted
date: 5 December 2026
---

# ADR-019: Roadmaps — a branching course plan above courses

**Context:** Under ADR-011, a course has one learning goal and a finite syllabus (or 3–10 milestones for a project course, ADR-016 and ADR-017). That granularity fits a single topic (*"Pointers and memory in C"*) or a single build (*"Build a toy shell"*), not a whole discipline (*"Systems programming"*). Stuffing a broad field into one course produces either a shallow survey or an endless syllabus. ADR-011 explicitly leaves *"up next suggestions beyond the syllabus"* open, and ADR-009 leaves per-subject scoping open. Learners working across a large domain want a top-down map of course-sized steps — combining conceptual `lessons` courses and hands-on `project` courses — without losing the simplicity of standalone courses or adding a third creation flow to the UI.

**Options:**

- (A) Keep courses standalone and add post-course "up next" suggestions only.
- (B) Build a full adaptive curriculum layer above courses with automatic cross-course roadmap mutation, a dedicated "New roadmap" screen, and a free-form interactive graph canvas.
- (C) Add a lightweight **Roadmap** planning layer above courses: a validated branching DAG of course-sized nodes backed by a session, generated after a domain-level placement interview, rendered as layered topological tiers, and integrated into the existing start form and sidebar while keeping courses independent.

**Decision:** (C).

- **Structure and DAG validation.** A roadmap is a finite, acyclic directed graph (DAG) of roughly 4–15 **course-sized** nodes (for example *"Processes & scheduling"* rather than an entire field like *"Operating Systems"*). Each node has a title, goal, suggested course kind (`lessons` or `project`), optional seed `conceptKey`s, and prerequisite edges to earlier nodes. Self-loops and cycles of any length are rejected (as in ADR-014). Prerequisites are **advisory ("recommended before")**, never hard locks: a learner can start any node and receives a soft warning if its prerequisites are unfinished, preserving ADR-011 and ADR-017's "scores never block" rule.
- **Session-backed and tutor-edited.** Like a course, a roadmap is 1:1 with a `session` so its placement interview, tutor Change drawer, and sidebar entries behave uniformly. Structural edits (adding, splitting, reordering, or editing nodes and edges) go through the tutor with versioning and undo, and may only touch **unstarted** nodes (mirroring ADR-011's "future topics only"). Direct learner actions are limited to node status assertions (`skipped`, `known`), starting a course, or linking an existing course.
- **Derived status and non-cascading links.** Roadmaps never replace standalone courses. The link lives on the course as a nullable `courses.roadmap_node_id` (`ON DELETE SET NULL`, unique when non-null), so at most one course claims a node and deleting a roadmap **never cascades** to its courses or their evidence. Node progress (`not started`, `in progress`, `done`) is derived from the linked course rather than stored (mirroring ADR-009); only learner assertions (`skipped`, `known`) are stored. Marking a node `known` is recorded as a learner claim ranked below graded evidence (as in ADR-014), so a later wrong answer still registers as a gap.
- **Placement and amendment to ADR-011.** A roadmap runs one domain-level placement interview up front (assessing background, target depth, and preferred language) and stores a dated, structured placement summary on the roadmap. Spawning a course from a roadmap node introduces a new placement depth — `inherit` (*"from your roadmap"*) — rather than reusing `skip` (which means *"I'm new, start from the basics"*). With `inherit`, the spawned course opens with a **single-turn "confirm assumptions"** step: the tutor states what it assumes from the roadmap's placement summary, learner memory (ADR-009), and **evidence** from prerequisite courses (missed checks and concept state, not merely a completion flag, since scores never block), and the learner confirms or corrects before syllabus generation. When the roadmap placement is stale or evidence contradicts it, the tutor falls back to a quick check. Learners can also opt into a quick check or override `lessons` vs `project` and language per node. *(This amends ADR-011's rule that every course syllabus is written after its own placement interview; accepting this ADR approves that amendment.)*
- **Distinct from the knowledge graph (ADR-014).** A roadmap is prescriptive (**plan / intent**); the concept graph is descriptive (**knowledge / evidence**). Nodes may reference seed `conceptKey`s so the roadmap view can display concept state, but roadmap generation never writes edges into ADR-014's concept graph.
- **UI — unified creation, layered view, and grouped sidebar.**
  - *Creation:* Keep the sidebar at two top-level creation actions (free chat and structured learning). Add *"a learning roadmap"* as a third choice in the start form's format sentence (`StartCourseForm` / `FormatMenu`), mapped to a separate UI form mode and API endpoint — **never** added to the persisted `CourseKind` enum. Update the form copy in roadmap mode, and allow the tutor or placement flow to suggest converting an overly broad course goal into a roadmap.
  - *Graph view:* Render the DAG as **layered topological tiers** (stacking cleanly on mobile) rather than a free-form drag-and-drop canvas in v1.
  - *Sidebar:* Group courses spawned from a roadmap under that roadmap in a collapsible sub-list, sorted by the most recent activity across the roadmap and its child courses. Auto-expand the group holding the active or most recent course so resuming work is never buried in a collapsed section. In icon-collapsed sidebar mode, clicking the roadmap icon opens the roadmap page rather than toggling hidden children.

**Consequences:**

- Learners can plan and track multi-course arcs across broad disciplines — mixing conceptual lessons and repo projects — while standalone courses and free chats remain first-class.
- Deleting a roadmap detaches its courses (`ON DELETE SET NULL`) rather than destroying them or their evidence; the delete dialog states this explicitly.
- Roadmap context, the dated placement summary, and prerequisite evidence must be summarized concisely and passed as untrusted data within `assembleContext`'s token budget (ADR-009, ADR-010).
- Project courses spawned from a roadmap still link to their own local repository via `mivra link` (ADR-016), with per-node language override.
- Automatic cross-course roadmap adaptation (proposing new nodes after a course finishes) and free-form canvas editing are deferred until v1 usage shows they are needed.

**Build order:**

1. Schema (`roadmaps`, `roadmap_nodes`, `roadmap_edges`, `courses.roadmap_node_id`), DAG validation, and roadmap placement + generation tools.
2. Layered topological roadmap view, `StartCourseForm` roadmap mode, and grouped sidebar with auto-expand and non-cascading delete.
3. Spawning courses from nodes with `inherit` placement (single-turn confirm assumptions + prerequisite evidence summary) and `skipped`/`known` assertions.
4. Tutor Change for unstarted roadmap nodes (versioned with undo) and broad-goal roadmap suggestion.
