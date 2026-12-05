import { DistillationView, MilestoneCheckResult, VaultImportResult, type ExerciseCaseRun, type ProjectMilestoneInput } from "@mivra/protocol";
import { simulateReadableStream, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { memoryCredentials } from "../src/credentials.js";
import { openDb, type Db } from "../src/db/client.js";
import { runs } from "../src/db/schema.js";
import type { RunCases } from "../src/exercises/reference-check.js";
import type { ModelSelection } from "../src/model.js";
import type { CatalogModel } from "../src/models/catalog.js";
import type { ModelTask } from "../src/models/selection.js";
import { coreCourse } from "../src/plugins/core-course.js";
import { createCoreLearning } from "../src/plugins/core-learning.js";
import { coreMemory } from "../src/plugins/core-memory.js";
import { createLessonStore } from "../src/store/lesson-store.js";
import { createSessionStore } from "../src/store/session-store.js";

// Lessons generate through the whole app, which is slow when the machine is busy.
vi.setConfig({ testTimeout: 30_000 });

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
let callId = 0;
const toolCall = (name: string, input: unknown): object[] => [
  { type: "tool-call", toolCallId: `call_${callId++}`, toolName: name, input: JSON.stringify(input) },
  { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
];
const text = (delta: string): object[] => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
];
/** A two-section lesson: the outline, its prose and check, then done. */
const lessonSteps = [
  toolCall("outline_lesson", {
    title: "Limits",
    sections: [
      { title: "Intro", kind: "prose", purpose: "Teach it" },
      { title: "Check", kind: "multiple_choice", purpose: "Check it" },
    ],
  }),
  toolCall("write_lesson_text", { markdown: "A limit is where $f$ heads." }),
  toolCall("ask_multiple_choice", { concept: "limit", question: "Limit of $1/x$?", options: [{ text: "0" }, { text: "1" }], correctOptionIndex: 0, explanation: "It shrinks" }),
  text(""),
];

const model = (id: string, efforts: CatalogModel["reasoning"] = null): CatalogModel => ({ id, name: `Vendor: ${id}`, contextLength: 1000, price: null, reasoning: efforts });
const MAIN = model("openrouter:vendor/main", { efforts: ["low", "high"], defaultEffort: null });
const OTHER = model("openrouter:vendor/other", { efforts: ["low", "max"], defaultEffort: null });
const CHEAP = model("openrouter:vendor/cheap");

interface TaskJson {
  id: string;
  override: ModelSelection | null;
  effective: ModelSelection;
  unavailable: string | null;
}
interface LessonJson {
  lesson: { id: string; status: string; model: string | null; error: string | null; errorAction: string | null; sections: { kind: string; artifact?: { id: string; kind: string } }[] };
}

const fakeReference: RunCases = async ({ cases }) =>
  cases.map((c): ExerciseCaseRun => ({ stdout: `tokens: ${("stdin" in c ? c.stdin : "").split(/\s+/).filter(Boolean).length}\n` }));

const milestoneSpec: ProjectMilestoneInput = {
  concept: "tokenizing",
  title: "Count tokens",
  spec: "Read stdin and print token count.",
  outputFormat: "tokens: N",
  checkType: "tests",
  cases: [{ name: "one", input: "42" }],
  referenceSolution: "import sys\nprint(f'tokens: {len(sys.stdin.read().split())}')\n",
};

const projectLessonSteps = [
  toolCall("outline_lesson", {
    title: "Tokens",
    sections: [
      { title: "Intro", kind: "prose", purpose: "Teach tokens" },
      { title: "Build it", kind: "project_milestone", purpose: "Check it" },
    ],
  }),
  toolCall("write_lesson_text", { markdown: "Split text into tokens." }),
  toolCall("set_project_milestone", milestoneSpec),
  text(""),
];

function setup({ db = openDb(":memory:"), catalog = [MAIN, OTHER, CHEAP], gate, credentials = memoryCredentials({ saved: { openrouter: "sk-or-test-0000TEST" } }), reviewApproved = true }: { db?: Db; catalog?: CatalogModel[]; gate?: Promise<void>; credentials?: ReturnType<typeof memoryCredentials>; reviewApproved?: boolean } = {}) {
  const listed = { models: catalog };
  /** Every model built for a run, with the selection it was built for and how often it was called. */
  const built: { selection: ModelSelection; calls: number }[] = [];
  const app = createApp({
    db,
    plugins: [createCoreLearning({ runCases: fakeReference }), coreMemory, coreCourse],
    model: (selection) => {
      const entry = { selection, calls: 0 };
      built.push(entry);
      return new MockLanguageModelV4({
        doStream: async ({ prompt, tools }) => {
          const toolNames = new Set((tools ?? []).map((t) => t.name));
          if (entry.calls === 0 && gate) await gate;
          if (toolNames.has("record_from_notes")) {
            entry.calls++;
            const tail = prompt.at(-1);
            const chunks = tail?.role === "tool" ? text("Done.") : toolCall("record_from_notes", { concepts: [], edges: [], memories: [] });
            return { stream: simulateReadableStream({ chunks }) as never };
          }
          if (toolNames.has("record_review")) {
            entry.calls++;
            const tail = prompt.at(-1);
            const chunks =
              tail?.role === "tool"
                ? text("Done.")
                : toolCall("record_review", {
                    noHardCodedOutputs: { passed: true, note: "Computes it." },
                    concept: { passed: reviewApproved, note: reviewApproved ? "Clean." : "Needs tokenizer." },
                    quality: { passed: true, note: "Readable." },
                    summary: reviewApproved ? "Looks good." : "Please tokenize instead.",
                    suggestions: [],
                  });
            return { stream: simulateReadableStream({ chunks }) as never };
          }
          if (toolNames.has("resolve_case_dispute")) {
            entry.calls++;
            const tail = prompt.at(-1);
            const chunks = tail?.role === "tool" ? text("Done.") : toolCall("resolve_case_dispute", { outcome: "keep", explanation: "Matches spec." });
            return { stream: simulateReadableStream({ chunks }) as never };
          }
          const steps = toolNames.has("set_project_milestone") ? projectLessonSteps : lessonSteps;
          const chunks = steps[entry.calls++] ?? text("ok");
          return { stream: simulateReadableStream({ chunks }) as never };
        },
      });
    },
    models: { defaults: { model: MAIN.id, effort: null }, catalog: { list: async () => ({ models: listed.models, state: "fresh" as const }) } },
    providers: { credentials, isLocal: () => true },
    security: { token: "t", allowedHosts: [] },
  });
  const headers = { authorization: "Bearer t", "content-type": "application/json" };
  const call = (path: string, init: RequestInit = {}) => app.request(`/api${path}`, { ...init, headers });
  const send = async <T>(path: string, method: string, body?: unknown) => {
    const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as T };
  };
  const task = async (id: ModelTask = "lesson") => (await send<{ tasks: TaskJson[] }>("/settings/tasks", "GET")).body.tasks.find((t) => t.id === id)!;
  const override = (selection: ModelSelection, id: ModelTask = "lesson") => send<TaskJson & { error?: string }>(`/settings/tasks/${id}`, "PUT", selection);
  const reset = (id: ModelTask = "lesson") => send<TaskJson>(`/settings/tasks/${id}`, "DELETE");
  const selectMain = (selection: ModelSelection) => send<ModelSelection>("/settings/model", "PUT", selection);
  const store = createSessionStore(db);
  /** Starts a lesson in a new course; returns its id. */
  const startLesson = async (kind: "lessons" | "project" = "lessons") => {
    const { course } = store.createCourse(kind === "project" ? "Calculator" : "Calculus", kind);
    store.writeFirstSyllabus(course.id, null, { topics: [{ title: "Limits", summary: "s", reason: "r", requestedByLearner: false, concepts: ["limit"] }], known: [] });
    const topicId = store.latestSyllabus(course.id)!.topics[0]!.id;
    const res = await send<LessonJson>(`/courses/${course.id}/lessons`, "POST", { topicId });
    expect(res.status).toBe(201);
    return res.body.lesson.id;
  };
  const lesson = async (id: string) => (await send<LessonJson>(`/lessons/${id}`, "GET")).body.lesson;
  const settled = async (id: string) => {
    await vi.waitFor(async () => expect((await lesson(id)).status).not.toBe("generating"), { timeout: 15_000 });
    return lesson(id);
  };
  /** Imports notes and waits until distillation finishes (or fails). */
  const importVault = async (name: string, files: { path: string; text: string }[]) => {
    const res = await send<unknown>("/imports", "POST", { name, files });
    expect(res.status).toBe(201);
    const id = VaultImportResult.parse(res.body).import.id;
    let view!: DistillationView;
    await vi.waitFor(async () => {
      view = DistillationView.parse((await send<unknown>(`/imports/${id}/distillation`, "GET")).body);
      expect(["queued", "running"]).not.toContain(view.status);
    }, { timeout: 15_000 });
    return { id, view };
  };
  const settledDistillation = async (id: string) => {
    let view!: DistillationView;
    await vi.waitFor(async () => {
      view = DistillationView.parse((await send<unknown>(`/imports/${id}/distillation`, "GET")).body);
      expect(["queued", "running"]).not.toContain(view.status);
    }, { timeout: 15_000 });
    return view;
  };
  /** The model and effort the lesson's run recorded. */
  const provenance = (id: string) => {
    const sessionId = createLessonStore(db).findLesson(id)!.sessionId;
    return db.select({ model: runs.model, effort: runs.effort }).from(runs).where(eq(runs.sessionId, sessionId)).all();
  };
  return { db, store, app, built, listed, call, send, task, override, reset, selectMain, startLesson, lesson, settled, importVault, settledDistillation, provenance, credentials };
}

describe("per-task model overrides (issue #71)", () => {
  it("uses the main model by default, following changes to it, and records it with the run", async () => {
    const t = setup();
    expect(await t.task()).toEqual({ id: "lesson", override: null, effective: { model: MAIN.id, effort: null }, unavailable: null });

    const first = await t.startLesson();
    const firstDone = await t.settled(first);
    expect(firstDone.status).toBe("ready");
    expect(firstDone.model).toBe(MAIN.id);
    expect(t.provenance(first)).toEqual([{ model: MAIN.id, effort: null }]);

    expect((await t.selectMain({ model: OTHER.id, effort: "max" })).status).toBe(200);
    expect((await t.task()).effective).toEqual({ model: OTHER.id, effort: "max" });
    const second = await t.startLesson();
    const secondDone = await t.settled(second);
    expect(secondDone.status).toBe("ready");
    expect(secondDone.model).toBe(OTHER.id);
    expect(t.provenance(second)).toEqual([{ model: OTHER.id, effort: "max" }]);
  });

  it("keeps an override when the main model changes, while chat keeps the main model", async () => {
    const t = setup();
    const saved = await t.override({ model: CHEAP.id, effort: null });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ id: "lesson", override: { model: CHEAP.id, effort: null }, effective: { model: CHEAP.id, effort: null }, unavailable: null });
    await t.selectMain({ model: OTHER.id, effort: "low" });
    expect((await t.task()).effective).toEqual({ model: CHEAP.id, effort: null });

    const id = await t.startLesson();
    expect((await t.settled(id)).status).toBe("ready");
    expect(t.provenance(id)).toEqual([{ model: CHEAP.id, effort: null }]);
    // The override doesn't count as using the model in the main picker.
    const picker = (await t.send<{ current: ModelSelection; recent: string[] }>("/models", "GET")).body;
    expect(picker.current).toEqual({ model: OTHER.id, effort: "low" });
    expect(picker.recent).not.toContain(CHEAP.id);

    // Chat (and so syllabus generation, which runs in a chat turn) uses the main model.
    const session = (await t.send<{ id: string }>("/sessions", "POST", {})).body;
    const message: UIMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: "hi" }] };
    await (await t.call(`/sessions/${session.id}/chat`, { method: "POST", body: JSON.stringify({ message }) })).text();
    expect(t.built.at(-1)!.selection).toMatchObject({ model: OTHER.id, effort: "low" });
  });

  it("validates an override's model and effort like the main selection", async () => {
    const t = setup();
    expect((await t.override({ model: "openrouter:vendor/unknown", effort: null })).status).toBe(400);
    const effort = await t.override({ model: CHEAP.id, effort: "high" });
    expect(effort.status).toBe(400);
    expect(effort.body.error).toMatch(/doesn't support the "high" effort/);
    expect((await t.override({ model: OTHER.id, effort: "high" })).status).toBe(400);
    expect((await t.override({ model: OTHER.id, effort: "max" })).status).toBe(200);
    expect((await t.call("/settings/tasks/syllabus", { method: "PUT", body: JSON.stringify({ model: OTHER.id, effort: null }) })).status).toBe(400);
    expect((await t.task()).override).toEqual({ model: OTHER.id, effort: "max" });
  });

  it("resets to the main model, and keeps the setting across a restart", async () => {
    const db = openDb(":memory:");
    const t = setup({ db });
    await t.override({ model: CHEAP.id, effort: null });

    const restarted = setup({ db });
    expect((await restarted.task()).override).toEqual({ model: CHEAP.id, effort: null });
    const reset = await restarted.reset();
    expect(reset.status).toBe(200);
    expect(reset.body).toMatchObject({ override: null, effective: { model: MAIN.id, effort: null } });
    // Reset means following the main model again, not a copy of it.
    await restarted.selectMain({ model: OTHER.id, effort: null });
    expect((await setup({ db }).task())).toMatchObject({ override: null, effective: { model: OTHER.id, effort: null } });
  });

  it("keeps a running job's model when the override changes, and uses the new one for the next job", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const t = setup({ gate });
    await t.override({ model: CHEAP.id, effort: null });
    const running = await t.startLesson();
    await vi.waitFor(() => expect(t.built).toHaveLength(1));

    await t.override({ model: OTHER.id, effort: "low" });
    await t.selectMain({ model: OTHER.id, effort: "high" });
    release();
    expect((await t.settled(running)).status).toBe("ready");
    // Every step of the job went to the model it started with.
    expect(t.built).toHaveLength(1);
    expect(t.built[0]!.selection).toMatchObject({ model: CHEAP.id, effort: null });
    expect(t.built[0]!.calls).toBe(lessonSteps.length);
    expect(t.provenance(running)).toEqual([{ model: CHEAP.id, effort: null }]);

    const next = await t.startLesson();
    expect((await t.settled(next)).status).toBe("ready");
    expect(t.provenance(next)).toEqual([{ model: OTHER.id, effort: "low" }]);
  });

  it("fails a lesson whose override left the catalog, without calling another model, until the learner fixes it", async () => {
    const t = setup();
    await t.override({ model: CHEAP.id, effort: null });
    t.listed.models = [MAIN, OTHER];
    const view = await t.task();
    expect(view.unavailable).toMatch(/isn't in the list of models/);

    const id = await t.startLesson();
    const failed = await t.settled(id);
    expect(failed).toMatchObject({ status: "failed", model: null, errorAction: "lesson-model" });
    expect(failed.error).toMatch(/model chosen for lessons in Settings \(openrouter:vendor\/cheap\) can't be used/);
    expect(failed.error).toMatch(/Use main model/);
    expect(t.built).toEqual([]);
    expect(t.provenance(id)).toEqual([]);

    // An effort the model no longer offers is caught too.
    await t.override({ model: OTHER.id, effort: "max" });
    t.listed.models = [MAIN, { ...OTHER, reasoning: { efforts: ["low"], defaultEffort: null } }];
    expect((await t.task()).unavailable).toMatch(/no longer offers the "max" effort/);

    // Resetting to the main model lets the lesson carry on.
    await t.reset();
    expect((await t.call(`/lessons/${id}/retry`, { method: "POST" })).status).toBe(202);
    const resumed = await t.settled(id);
    expect(resumed).toMatchObject({ status: "ready", errorAction: null, error: null });
    expect(t.provenance(id)).toEqual([{ model: MAIN.id, effort: null }]);
  });

  it("fails a lesson whose override is the default model once its provider's key is gone", async () => {
    // The picker always offers the default model, so the catalog alone can't tell that its provider went away.
    const t = setup({ catalog: [OTHER] });
    await t.override({ model: MAIN.id, effort: null });
    expect((await t.task()).unavailable).toBeNull();
    t.credentials.remove("openrouter");
    expect((await t.task()).unavailable).toMatch(/no API key/);

    const failed = await t.settled(await t.startLesson());
    expect(failed).toMatchObject({ status: "failed", errorAction: "lesson-model" });
    expect(failed.error).toMatch(/no API key/);
    expect(t.built).toEqual([]);
  });

  it("fails a lesson whose override's custom provider was removed, with the provider's own reason", async () => {
    const t = setup();
    const created = await t.send<{ custom: { id: string }[] }>("/settings/providers/custom", "POST", {
      name: "Local",
      baseUrl: "http://127.0.0.1:9/v1",
      models: [{ id: "small" }],
    });
    expect(created.status).toBe(201);
    const providerId = created.body.custom[0]!.id;
    const custom = `custom:${providerId}/small`;
    expect((await t.override({ model: custom, effort: null })).status).toBe(200);
    expect((await t.call(`/settings/providers/custom/${providerId}`, { method: "DELETE" })).status).toBe(200);

    const view = await t.task();
    expect(view.unavailable).toBe("The provider Local was removed.");
    const id = await t.startLesson();
    const failed = await t.settled(id);
    expect(failed).toMatchObject({ status: "failed", model: null, errorAction: "lesson-model" });
    expect(failed.error).toContain("The provider Local was removed.");
    expect(failed.error).not.toContain("picker under the message box");
    expect(t.built).toEqual([]);
  });

  it("distils imported notes with the main model by default, or the notes override when set", async () => {
    const t = setup();
    expect(await t.task("notes")).toEqual({ id: "notes", override: null, effective: { model: MAIN.id, effort: null }, unavailable: null });

    const first = await t.importVault("First", [{ path: "A.md", text: "#cs Stacks." }]);
    expect(first.view).toMatchObject({ status: "idle", pendingNotes: 0 });
    expect(t.built.at(-1)!.selection).toMatchObject({ model: MAIN.id, effort: null });

    await t.selectMain({ model: OTHER.id, effort: "low" });
    expect((await t.task("notes")).effective).toEqual({ model: OTHER.id, effort: "low" });
    const second = await t.importVault("Second", [{ path: "B.md", text: "#cs Queues." }]);
    expect(second.view).toMatchObject({ status: "idle", pendingNotes: 0 });
    expect(t.built.at(-1)!.selection).toMatchObject({ model: OTHER.id, effort: "low" });

    // Setting an override keeps note reading on it even when the main model changes, without entering recent.
    const saved = await t.override({ model: CHEAP.id, effort: null }, "notes");
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ id: "notes", override: { model: CHEAP.id, effort: null }, effective: { model: CHEAP.id, effort: null }, unavailable: null });
    await t.selectMain({ model: MAIN.id, effort: "high" });
    const third = await t.importVault("Third", [{ path: "C.md", text: "#cs Trees." }]);
    expect(third.view).toMatchObject({ status: "idle", pendingNotes: 0 });
    expect(t.built.at(-1)!.selection).toMatchObject({ model: CHEAP.id, effort: null });
    const picker = (await t.send<{ recent: string[] }>("/models", "GET")).body;
    expect(picker.recent).not.toContain(CHEAP.id);

    // Resetting follows the main model again.
    expect((await t.reset("notes")).body).toMatchObject({ id: "notes", override: null, effective: { model: MAIN.id, effort: "high" } });
  });

  it("keeps a running note-reading job on the model it started with across groups", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const t = setup({ gate });
    await t.override({ model: CHEAP.id, effort: null }, "notes");

    // Two tags produce two groups in one distillation job.
    const res = await t.send<unknown>("/imports", "POST", {
      name: "TwoGroups",
      files: [
        { path: "CS.md", text: "#cs Recursion." },
        { path: "Maths.md", text: "#maths Limits." },
      ],
    });
    expect(res.status).toBe(201);
    const id = VaultImportResult.parse(res.body).import.id;
    await vi.waitFor(() => expect(t.built).toHaveLength(1));

    await t.override({ model: OTHER.id, effort: "low" }, "notes");
    release();
    expect(await t.settledDistillation(id)).toMatchObject({ status: "idle", pendingNotes: 0, groupsDone: 2 });
    // One model instance built for the whole job, used for both groups.
    expect(t.built).toHaveLength(1);
    expect(t.built[0]!.selection).toMatchObject({ model: CHEAP.id, effort: null });
  });

  it("fails note distillation without falling back when its override can't run, until fixed", async () => {
    const t = setup();
    await t.override({ model: CHEAP.id, effort: null }, "notes");
    t.listed.models = [MAIN, OTHER];
    expect((await t.task("notes")).unavailable).toMatch(/isn't in the list of models/);

    const { id, view } = await t.importVault("Broken", [{ path: "Stack.md", text: "#cs Push and pop." }]);
    expect(view.status).toBe("failed");
    expect(view.pendingNotes).toBe(1);
    expect(view.error).toMatch(/model chosen for reading imported notes in Settings \(openrouter:vendor\/cheap\) can't be used/);
    expect(view.error).toMatch(/note-reading model under Settings → Models/);
    expect(view.error).toMatch(/Use main model/);
    expect(t.built).toEqual([]);

    // Resetting to the main model lets a retry succeed cleanly.
    await t.reset("notes");
    expect((await t.call(`/imports/${id}/distillation`, { method: "POST" })).status).toBe(202);
    expect(await t.settledDistillation(id)).toMatchObject({ status: "idle", pendingNotes: 0, error: null });
    expect(t.built).toHaveLength(1);
    expect(t.built[0]!.selection).toMatchObject({ model: MAIN.id, effort: null });
  });

  it("runs project-milestone code reviews with the main model by default, or the review override when set", async () => {
    const t = setup();
    expect(await t.task("review")).toEqual({ id: "review", override: null, effective: { model: MAIN.id, effort: null }, unavailable: null });

    const lessonId = await t.startLesson("project");
    const readyLesson = await t.settled(lessonId);
    const milestoneId = readyLesson.sections.find((s) => s.kind === "artifact")!.artifact!.id;
    t.built.length = 0;

    const checkBody = {
      results: [{ stdout: "tokens: 1\n", stderr: "", exitCode: 0 }],
      files: [{ path: "main.py", content: "import sys\nprint(f'tokens: {len(sys.stdin.read().split())}')\n" }],
    };

    const first = MilestoneCheckResult.parse((await t.send<unknown>(`/artifacts/${milestoneId}/checks`, "POST", checkBody)).body);
    expect(first).toMatchObject({ passed: true, review: { status: "done", review: { approved: true, model: MAIN.id } } });
    expect(t.built.at(-1)!.selection).toMatchObject({ model: MAIN.id, effort: null });

    // Changing the main model moves code reviews with it while not overridden.
    await t.selectMain({ model: OTHER.id, effort: "low" });
    expect((await t.task("review")).effective).toEqual({ model: OTHER.id, effort: "low" });
    const second = MilestoneCheckResult.parse((await t.send<unknown>(`/artifacts/${milestoneId}/checks`, "POST", checkBody)).body);
    expect(second).toMatchObject({ passed: true, review: { status: "done", review: { approved: true, model: OTHER.id } } });

    // Setting a review override uses it without changing the main model or entering recent.
    expect((await t.override({ model: CHEAP.id, effort: null }, "review")).status).toBe(200);
    await t.selectMain({ model: MAIN.id, effort: "high" });
    const third = MilestoneCheckResult.parse((await t.send<unknown>(`/artifacts/${milestoneId}/checks`, "POST", checkBody)).body);
    expect(third).toMatchObject({ passed: true, review: { status: "done", review: { approved: true, model: CHEAP.id } } });
    const picker = (await t.send<{ recent: string[] }>("/models", "GET")).body;
    expect(picker.recent).not.toContain(CHEAP.id);
  });

  it("fails code reviews and disputes without falling back or marking a verdict when the review override can't run", async () => {
    const t = setup();
    const lessonId = await t.startLesson("project");
    const readyLesson = await t.settled(lessonId);
    const milestoneId = readyLesson.sections.find((s) => s.kind === "artifact")!.artifact!.id;
    t.built.length = 0;

    await t.override({ model: CHEAP.id, effort: null }, "review");
    t.listed.models = [MAIN, OTHER];
    expect((await t.task("review")).unavailable).toMatch(/isn't in the list of models/);

    const checkBody = {
      results: [{ stdout: "tokens: 1\n", stderr: "", exitCode: 0 }],
      files: [{ path: "main.py", content: "import sys\nprint(f'tokens: {len(sys.stdin.read().split())}')\n" }],
    };
    const failed = MilestoneCheckResult.parse((await t.send<unknown>(`/artifacts/${milestoneId}/checks`, "POST", checkBody)).body);
    expect(failed.passed).toBe(false);
    expect(failed.review.status).toBe("failed");
    if (failed.review.status === "failed") {
      expect(failed.review.error).toMatch(/model chosen for code reviews in Settings \(openrouter:vendor\/cheap\) can't be used/);
      expect(failed.review.error).toMatch(/code review model under Settings → Models/);
      expect(failed.review.error).toMatch(/Use main model/);
    }
    // No model called, and no review verdict saved (neither approved nor rejected).
    expect(t.built).toEqual([]);
    expect(t.store.findReview(milestoneId)).toBeUndefined();

    // Case disputes also fail cleanly with the task-aware message instead of falling back.
    const dispute = await t.send<{ error: string }>(`/artifacts/${milestoneId}/disputes`, "POST", { target: "case", caseIndex: 0, reason: "unclear" });
    expect(dispute.status).toBe(502);
    expect(dispute.body.error).toMatch(/model chosen for code reviews in Settings \(openrouter:vendor\/cheap\) can't be used/);
    expect(t.built).toEqual([]);

    // Resetting to the main model lets the next check pass.
    await t.reset("review");
    const passed = MilestoneCheckResult.parse((await t.send<unknown>(`/artifacts/${milestoneId}/checks`, "POST", checkBody)).body);
    expect(passed).toMatchObject({ passed: true, review: { status: "done", review: { approved: true, model: MAIN.id } } });
    expect(t.store.findReview(milestoneId)).toBeDefined();
  });
});
