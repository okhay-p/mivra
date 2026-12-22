---
name: mivra
description: Read learner mastery, memories, courses, roadmaps, and due reviews from a local Mivra learning harness, and author tailored courses, roadmaps, or memories directly via the `mivra` CLI. Use when the user wants to plan a learning course or roadmap based on their projects/context, check what they've mastered or need to review, or sync learning goals/preferences into Mivra.
---

# Mivra CLI Skill

Use the `mivra` CLI to inspect what Mivra knows about the learner and to author **courses (syllabi)**, **roadmaps**, and **memories** directly from your context. Mivra handles individual lesson generation, interactive visualizations, and deterministic grading inside its own UI.

## Prerequisites

Mivra must be running locally (or linked via `mivra link --server`). Verify connectivity and read learner state in one step:

```bash
mivra state --json
```

If it says Mivra isn't running locally (and you aren't using a linked remote server), tell the user or start it in the background (`mivra start --detach --no-open`).

## Workflow

### 1. Read learner state before planning

Always inspect `mivra state --json` before planning so you avoid duplicating existing courses/roadmaps and reuse exact concept names from the learner's record:

This returns:
- `mastery` — strengths, focus areas, practicing, and unsure concepts (derived from graded checks)
- `memories` — active goals, preferences, misconceptions, and prior knowledge
- `courses` — existing courses and progress (`lessonsFinished` / `topicCount`)
- `roadmaps` — existing roadmaps and derived node counts
- `dueReviews` — concepts due for review and prerequisite drill recommendations

You can also inspect individual items:

```bash
mivra courses list --json
mivra courses show <course-id> --json
mivra roadmaps list --json
mivra roadmaps show <roadmap-id> --json
```

### 2. Inspect the live JSON schema before creating

Never guess field names or enums — fetch the exact schema directly from `mivra`:

```bash
mivra schema course
mivra schema roadmap
mivra schema memory
```

### 3. Author a course directly

Choose a **course** for one focused learning goal:
- `kind: "lessons"` — conceptual learning with interactive checks (typically 3–12 ordered topics).
- `kind: "project"` — building a project milestone-by-milestone in the learner's own repository (**3–10 milestones**, per ADR-017).

Pass `--source <your-agent-name>` (for example `--source hermes`) so Mivra tags the course with its provenance:

```bash
mivra courses create --stdin --source hermes --json <<'EOF'
{
  "goal": "Understand Rust lifetimes and borrowing in async code",
  "kind": "lessons",
  "preferredLanguage": "Rust",
  "syllabus": {
    "title": "Rust Lifetimes in Async Code",
    "icon": "code",
    "topics": [
      {
        "title": "Why borrows cross await points",
        "summary": "How async state machines capture references across suspension points.",
        "reason": "Connects directly to the compiler errors you hit in your HTTP service.",
        "requestedByLearner": true,
        "concepts": ["rust lifetimes", "async state machines"]
      }
    ],
    "known": [
      {
        "concept": "ownership basics",
        "source": "memory",
        "note": "Uses Rust daily for synchronous CLI tools."
      }
    ]
  }
}
EOF
```

Courses created this way start **immediately active** (skipping Mivra's placement interview). Tell the user the returned `url` so they can open Mivra and start Lesson 1.

### 4. Author a roadmap directly

Choose a **roadmap** for a broad multi-course discipline (4–15 **course-sized** nodes arranged as an acyclic DAG of recommended prerequisites, mixing `lessons` and `project` nodes):

```bash
mivra roadmaps create --stdin --source hermes --json <<'EOF'
{
  "goal": "Systems programming fundamentals in C",
  "title": "Systems Programming Roadmap",
  "placementSummary": {
    "background": "Experienced TypeScript developer; new to manual memory management.",
    "targetDepth": "Working proficiency in memory, processes, and networking",
    "preferredLanguage": "C"
  },
  "nodes": [
    {
      "nodeKey": "pointers-memory",
      "title": "Pointers and memory layout",
      "goal": "Master pointers, stack vs heap allocation, and memory safety in C",
      "suggestedKind": "lessons",
      "conceptKeys": ["pointers", "stack vs heap"]
    },
    {
      "nodeKey": "build-allocator",
      "title": "Build a malloc allocator",
      "goal": "Implement a free-list allocator in C and verify alignment and coalescing",
      "suggestedKind": "project",
      "conceptKeys": ["heap allocation", "memory alignment"]
    },
    {
      "nodeKey": "processes-signals",
      "title": "Processes, fork, and signals",
      "goal": "Understand process lifecycle, file descriptors, pipes, and signals",
      "suggestedKind": "lessons",
      "conceptKeys": ["processes", "pipes"]
    },
    {
      "nodeKey": "build-shell",
      "title": "Build a toy Unix shell",
      "goal": "Implement a shell with pipelines, redirection, and job control",
      "suggestedKind": "project",
      "conceptKeys": ["processes", "pipes", "signals"]
    }
  ],
  "edges": [
    { "fromNodeKey": "pointers-memory", "toNodeKey": "build-allocator" },
    { "fromNodeKey": "pointers-memory", "toNodeKey": "processes-signals" },
    { "fromNodeKey": "processes-signals", "toNodeKey": "build-shell" }
  ]
}
EOF
```

### 5. Sync learner memories

Save durable goals, learning preferences, observed misconceptions (`--concept` required), or prior knowledge (`known`):

```bash
mivra memory add --kind preference --text "Prefers concise code-first explanations over long analogies" --source hermes --json
mivra memory add --kind known --concept "git rebase" --text "Uses interactive rebase comfortably in daily work" --source hermes --json
```

## Guidelines

- **Respect Mivra's boundaries:** Never try to forge mastery or edit finished lessons. `known` memories are ungraded claims that Mivra ranks below graded evidence.
- **Keep syllabi finite and grounded:** 3–12 focused topics for `lessons` courses and 3–10 milestones for `project` courses, each with a `reason` tied to what you actually know about the user.
- **Reuse existing concept names:** Check `mivra state --json` first and reuse matching concept names from `mastery` so evidence stays linked.
- **Always pass `--source`:** Identify yourself (e.g. `--source hermes`) so the user can see what you created in Mivra's UI.
