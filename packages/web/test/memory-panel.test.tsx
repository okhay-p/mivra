import type { CourseSummaryView, MasteryRecord, MemoryView } from "@mivra/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryPanel } from "../src/MemoryPanel.js";
import { daysAgo, relativeDate } from "../src/RelativeTime.js";

const memory = (over: Partial<MemoryView> = {}): MemoryView => ({
  id: "m1",
  kind: "goal",
  held: false,
  text: "Wants to pass interviews",
  concept: null,
  basis: "chat",
  source: null,
  createdAt: "2026-10-30T00:00:00.000Z",
  editedAt: null,
  ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const course = (over: Partial<CourseSummaryView> = {}): CourseSummaryView => ({
  id: "c1",
  sessionId: "s1",
  title: "Discrete Math: Induction",
  icon: "sigma",
  kind: "lessons",
  status: "complete",
  lessonsFinished: 3,
  topicCount: 3,
  completedAt: "2026-11-02T00:00:00.000Z",
  ...over,
});
const isCourses = (url: unknown) => /\/api\/courses$/.test(String(url instanceof Request ? url.url : url));
const isMastery = (url: unknown) => /\/api\/mastery$/.test(String(url instanceof Request ? url.url : url));
const isDue = (url: unknown) => /\/api\/review\/due$/.test(String(url instanceof Request ? url.url : url));
const noneDue = { items: [], total: 0, asOf: "2026-11-30T12:00:00.000Z" };
const emptyRecord: MasteryRecord = {
  scope: "global",
  evidence: { attempts: 0, graded: 0, modelJudged: 0, unsure: 0, recent: 0, recentDays: 14 },
  truncated: false,
  strengths: [],
  focus: [],
  practicing: [],
  unsure: [],
  notStarted: [],
};
/** The global mastery record GET /mastery answers with; empty unless a test sets it. */
let masteryRecord: MasteryRecord | Response = emptyRecord;
/**
 * Renders the panel open. GET /courses answers with `courses` every time; every other request, in order, with `responses`.
 * Returns the other requests, in order.
 */
const openPanelWith = (courses: CourseSummaryView[], responses: Response[], props: Partial<Parameters<typeof MemoryPanel>[0]> = {}) => {
  const queue = [...responses];
  const others: Parameters<typeof globalThis.fetch>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
    if (isCourses(args[0])) return json(courses);
    if (isMastery(args[0])) return masteryRecord instanceof Response ? masteryRecord : json(masteryRecord);
    if (isDue(args[0])) return json(noneDue);
    others.push(args);
    return queue.shift() ?? json({ error: "Unexpected request" }, 500);
  });
  render(<MemoryPanel onOpenCourse={() => {}} {...props} />);
  return others;
};
const openPanel = (...responses: Response[]) => openPanelWith([], responses);
const button = (name: string) => screen.findByRole("button", { name });
/** Opens a chapter by its tab. */
const chapter = async (name: RegExp) => {
  fireEvent.click(await screen.findByRole("tab", { name }));
  return screen.getByRole("tabpanel");
};

describe("MemoryPanel", () => {
  it("is a full screen of four chapter tabs with live counts, opening on the tutor's notes when nothing is due", async () => {
    openPanelWith([course()], [json([memory()])]);
    expect(await screen.findByRole("heading", { level: 2, name: "Memory" })).toBeTruthy();
    expect(screen.getByText(/Your graded mastery record stays separate from what Mivra notes about you/)).toBeTruthy();
    await screen.findByText("Wants to pass interviews");
    const tabs = within(screen.getByRole("tablist", { name: "Memory chapters" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Review queue(0)", "Mastery record(0)", "Tutor notes(1)", "Courses(1)"]);
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs[2]!.id);
    // Arrow keys move between chapters.
    fireEvent.keyDown(tabs[2]!, { key: "ArrowRight" });
    expect(tabs[3]!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[3]);
  });

  it("shows memories as cards with their category, provenance and a relative date", async () => {
    openPanel(json([memory(), memory({ id: "m2", kind: "misconception", text: "Thinks windows always shrink", basis: "wrong_answer" })]));
    const panel = await chapter(/^Tutor notes/);
    const cards = within(panel).getAllByRole("listitem");
    expect(cards[0]!.textContent).toContain("Goal");
    expect(cards[1]!.textContent).toContain("Misconception");
    expect(within(panel).getByText("From a wrong answer")).toBeTruthy();
    expect(within(panel).getByText("From chat")).toBeTruthy();
    const time = cards[0]!.querySelector("time")!;
    expect(time.getAttribute("dateTime")).toBe("2026-10-30T00:00:00.000Z");
    expect(time.getAttribute("title")).toMatch(/2026/);
    expect(time.textContent).toBe(relativeDate("2026-10-30T00:00:00.000Z"));
    // Only the categories present get a filter, and a filter narrows the cards.
    const categories = within(panel).getByRole("group", { name: "Category" });
    expect(within(categories).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Goals", "Misconceptions"]);
    fireEvent.click(within(categories).getByRole("button", { name: "Misconceptions" }));
    expect(within(panel).queryByText("Wants to pass interviews")).toBeNull();
    expect(within(panel).getByText("Thinks windows always shrink")).toBeTruthy();
  });

  it("searches the notes", async () => {
    openPanel(json([memory(), memory({ id: "m2", kind: "preference", text: "Prefers worked examples" })]));
    const panel = await chapter(/^Tutor notes/);
    fireEvent.change(within(panel).getByRole("searchbox", { name: "Search notes" }), { target: { value: "worked" } });
    expect(within(panel).queryByText("Wants to pass interviews")).toBeNull();
    expect(within(panel).getByText("Prefers worked examples")).toBeTruthy();
    fireEvent.change(within(panel).getByRole("searchbox", { name: "Search notes" }), { target: { value: "zzz" } });
    expect(within(panel).getByText("No notes match.")).toBeTruthy();
  });

  it("says so when there is nothing yet", async () => {
    const onLeave = vi.fn();
    openPanelWith([], [json([])], { onLeave });
    expect(await screen.findByText("No memories yet")).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to learning" }));
    expect(onLeave).toHaveBeenCalled();
  });

  it("lists courses that are setting up, in progress and complete, each with a way to open it", async () => {
    const onOpenCourse = vi.fn();
    openPanelWith(
      [
        course({ id: "c3", sessionId: "s3", title: "Learn Rust", icon: null, status: "interviewing", lessonsFinished: 0, topicCount: 0, completedAt: null }),
        course({ id: "c2", sessionId: "s2", title: "A word counter", icon: "terminal", kind: "project", status: "active", lessonsFinished: 1, topicCount: 4, completedAt: null }),
        course(),
      ],
      [json([memory()])],
      { onOpenCourse },
    );
    const section = await chapter(/^Courses/);
    const items = within(section).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining("LessonsSetting upLearn RustPlacement interview in progress"),
      expect.stringContaining("Repo projectIn progressA word counter1/4 milestones finished"),
      expect.stringContaining("LessonsCompleteDiscrete Math: Induction3/3 lessons finished"),
    ]);
    expect(items[0]!.textContent).not.toContain("finished");
    expect(items[2]!.querySelector("time")?.getAttribute("dateTime")).toBe("2026-11-02T00:00:00.000Z");
    expect(items[2]!.querySelector("time")?.textContent).toBe(`Completed ${relativeDate("2026-11-02T00:00:00.000Z")}`);
    // Complete is a grading-style success, never amber.
    expect(within(items[2]!).getByText("Complete").className).toContain("text-success");
    expect(section.innerHTML).not.toMatch(/amber|brand|bg-primary/);

    fireEvent.click(within(section).getByRole("button", { name: "Continue setting up Learn Rust" }));
    expect(onOpenCourse).toHaveBeenLastCalledWith("s3");
    fireEvent.click(within(section).getByRole("button", { name: "Open Discrete Math: Induction" }));
    expect(onOpenCourse).toHaveBeenLastCalledWith("s1");
  });

  it("shows courses with a short note in Tutor notes when there are no memories yet", async () => {
    openPanelWith([course()], [json([])]);
    expect((await screen.findByRole("tab", { name: /^Courses/ })).getAttribute("aria-selected")).toBe("true");
    const notes = await chapter(/^Tutor notes/);
    expect(within(notes).getByText(/^No memories yet\. As you learn/)).toBeTruthy();
    // The big empty state is only for a learner with nothing at all.
    expect(screen.queryByText("Back to learning")).toBeNull();
  });

  it("shows the server's error when loading fails", async () => {
    openPanel(json({ error: "Database is busy" }, 500));
    expect(await screen.findByText("Database is busy")).toBeTruthy();
  });

  it("keeps memories editable and deletable when the course list fails to load", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      isCourses(input) ? json({ error: "Courses are unavailable" }, 500) : isDue(input) ? json(noneDue) : isMastery(input) ? json(emptyRecord) : json([memory()]),
    );
    render(<MemoryPanel onOpenCourse={() => {}} />);
    expect(await screen.findByText("Wants to pass interviews")).toBeTruthy();
    expect(await screen.findByText(/Courses are unavailable/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    const courses = await chapter(/^Courses/);
    expect(within(courses).getByText("Your courses aren't available right now.")).toBeTruthy();
  });

  it("still lists courses when memories fail to load", async () => {
    openPanelWith([course()], [json({ error: "Database is busy" }, 500)]);
    expect(await screen.findByText("Database is busy")).toBeTruthy();
    const courses = await chapter(/^Courses/);
    expect(within(courses).getByText("Discrete Math: Induction")).toBeTruthy();
    expect(screen.queryByText(/^No memories yet/)).toBeNull();
    expect(screen.queryByText(/Loading/)).toBeNull();
  });

  it("says there are no memories yet when memories are empty and courses failed", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      isCourses(input) ? json({ error: "Courses are unavailable" }, 500) : isDue(input) ? json(noneDue) : isMastery(input) ? json(emptyRecord) : json([]),
    );
    render(<MemoryPanel onOpenCourse={() => {}} />);
    await screen.findByText(/Courses are unavailable/);
    await chapter(/^Tutor notes/);
    expect(await screen.findByText(/^No memories yet\. As you learn/)).toBeTruthy();
    expect(screen.queryByText("Back to learning")).toBeNull();
  });

  it("hides a held memory's content, and allows deleting but not editing it", async () => {
    openPanel(json([memory({ held: true, text: null, basis: null })]));
    expect(await screen.findByText("Hidden until you answer the check in that session.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByText("From chat")).toBeNull();
  });

  it("refreshes when the window regains focus, so a released memory appears", async () => {
    openPanel(json([memory({ held: true, text: null, basis: null })]), json([memory()]));
    await screen.findByText("Hidden until you answer the check in that session.");
    fireEvent.focus(window);
    expect(await screen.findByText("Wants to pass interviews")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByRole("textbox", { name: "Memory text" }) as HTMLTextAreaElement).value).toBe("Wants to pass interviews");
  });

  it("saves an edit and shows the result", async () => {
    const calls = openPanel(json([memory()]), json(memory({ text: "Wants a new job", editedAt: "2026-10-31T00:00:00.000Z" })));
    fireEvent.click(await button("Edit"));
    const input = screen.getByRole("textbox", { name: "Memory text" });
    fireEvent.change(input, { target: { value: "Wants a new job" } });
    expect(screen.getByText("15/300")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Wants a new job")).toBeTruthy();
    expect(screen.getByText(`Edited ${relativeDate("2026-10-31T00:00:00.000Z")}`)).toBeTruthy();
    const [url, init] = calls[1]!;
    expect(String(url)).toMatch(/\/api\/memories\/m1$/);
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ text: "Wants a new job" });
  });

  it("keeps the draft and shows the error if saving fails", async () => {
    openPanel(json([memory()]), json({ error: "Memory not found" }, 404));
    fireEvent.click(await button("Edit"));
    fireEvent.change(screen.getByRole("textbox", { name: "Memory text" }), { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Memory not found")).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "Memory text" });
    expect((input as HTMLTextAreaElement).value).toBe("Draft");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent)).toContain("Memory not found");
  });

  it("asks before deleting, and removes the entry once deleted", async () => {
    const calls = openPanel(json([memory()]), new Response(null, { status: 204 }));
    fireEvent.click(await button("Delete"));
    expect(calls).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    fireEvent.click(await button("Delete"));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));

    await waitFor(() => expect(screen.queryByText("Wants to pass interviews")).toBeNull());
    expect(calls[1]![1]?.method).toBe("DELETE");
  });

  it("shows memories drawn from notes with their note, filters them, and deletes them all at once", async () => {
    const source = { noteId: "n1", importId: "i1", importName: "Vault", path: "CS/Recursion.md", title: "Recursion" };
    const calls = openPanel(
      json([memory(), memory({ id: "k1", kind: "known", text: "Has notes on recursion.", concept: "Recursion", basis: "import", source })]),
      json({ deleted: 1 }),
    );
    expect(await screen.findByText("From your note Recursion")).toBeTruthy();
    expect(screen.getByText("From your note Recursion").parentElement!.getAttribute("title")).toBe("Vault: CS/Recursion.md");

    fireEvent.click(screen.getByRole("button", { name: "From notes" }));
    expect(screen.queryByText("Wants to pass interviews")).toBeNull();
    expect(screen.getByText("Has notes on recursion.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "From learning" }));
    expect(screen.queryByText("Has notes on recursion.")).toBeNull();
    expect(screen.getByText("Wants to pass interviews")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete all from notes" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "From notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete all from notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete all" }));
    await waitFor(() => expect(screen.queryByText("Has notes on recursion.")).toBeNull());
    expect(screen.getByText("Wants to pass interviews")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "From notes" })).toBeNull();
    const [url, init] = calls[1]!;
    expect(String(url)).toMatch(/\/api\/memories\?basis=import$/);
    expect(init?.method).toBe("DELETE");
  });

  it("labels externally authored memories with their source", async () => {
    openPanel(
      json([
        memory({ id: "e1", text: "Uses Rust daily.", basis: "external", authoredBy: "hermes" }),
        memory({ id: "e2", text: "Prefers short examples.", basis: "external", authoredBy: null }),
      ]),
    );
    expect(await screen.findByText("From hermes")).toBeTruthy();
    expect(screen.getByText("From CLI")).toBeTruthy();
  });
});

describe("relative dates", () => {
  const now = new Date(2026, 11, 1, 15, 0);
  it("words how long ago a date was", () => {
    expect(relativeDate("2026-12-01", now)).toBe("today");
    expect(relativeDate("2026-11-30", now)).toBe("1d ago");
    expect(relativeDate("2026-11-29", now)).toBe("2d ago");
    expect(relativeDate("2026-11-24", now)).toBe("1w ago");
    expect(relativeDate("2026-11-17", now)).toBe("2w ago");
    expect(relativeDate("2026-10-01", now)).toBe("2mo ago");
    expect(relativeDate("2025-11-01", now)).toBe("1y ago");
    expect(relativeDate(new Date(2026, 11, 2).toISOString(), now)).toBe("today");
    expect(daysAgo("not a date", now)).toBe(0);
  });
});

describe("Export to Obsidian", () => {
  it("sits in the header, downloads the zip with the API token and names it as the server says", async () => {
    const createObjectURL = vi.fn(() => "blob:export");
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const zip = new Response(new Uint8Array([0x50, 0x4b]), { headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="Mivra-2026-11-10.zip"' } });
    const calls = openPanel(json([memory()]), zip);
    const exportButton = await button("Export to Obsidian");
    expect(exportButton.closest("header")).toBeTruthy();
    fireEvent.click(exportButton);
    expect(await screen.findByText(/^Downloaded Mivra-2026-11-10\.zip\./)).toBeTruthy();
    const [url, init] = calls[1]!;
    expect(String(url)).toMatch(/\/api\/export\/obsidian$/);
    expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer\b/);
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
  });

  it("shows the server's error", async () => {
    openPanel(json([memory()]), json({ error: "There's too much to export as one zip." }, 413));
    fireEvent.click(await button("Export to Obsidian"));
    expect(await screen.findByText("There's too much to export as one zip.")).toBeTruthy();
  });
});

describe("Mastery record", () => {
  const concept = (concept: string, status: "strength" | "focus" | "practicing" | "unsure", over = {}) => ({
    concept,
    status,
    attempts: 2,
    correct: 2,
    incorrect: 0,
    unsure: 0,
    modelJudged: 0,
    modelApproved: 0,
    lastResult: "correct" as const,
    lastSeen: "2026-11-28",
    ...over,
  });

  it("shows the learner's record by concept, quiet rows that unfold their evidence", async () => {
    masteryRecord = {
      ...emptyRecord,
      evidence: { attempts: 7, graded: 5, modelJudged: 1, unsure: 1, recent: 4, recentDays: 14 },
      strengths: [concept("Recursion", "strength")],
      focus: [concept("Heaps", "focus", { correct: 0, incorrect: 1, attempts: 1, lastResult: "incorrect" })],
      practicing: [concept("Tokenizing", "practicing", { correct: 1, attempts: 2, modelJudged: 1, modelApproved: 1 })],
      unsure: [concept("Monads", "unsure", { correct: 0, attempts: 1, unsure: 1, lastResult: "unsure" })],
    };
    try {
      openPanel(json([]));
      // With a record and nothing due, the screen opens on it.
      expect((await screen.findByRole("tab", { name: /^Mastery record/ })).getAttribute("aria-selected")).toBe("true");
      const record = await screen.findByTestId("learner-record");
      expect(record.textContent).toContain("5 graded answers · 1 code review · 1 not sure · 4 in the last 14 days");
      // Focus areas first, then strengths, then the rest; the status lives on the header, not on every row.
      expect([...record.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Focus areas1", "Strengths1", "Practicing1", "Unsure1"]);
      expect(record.querySelector('h3[data-mastery="focus"] svg')?.getAttribute("class")).toContain("text-destructive");
      expect(record.querySelector('h3[data-mastery="strength"] svg')?.getAttribute("class")).toContain("text-success");
      expect(within(record).getByRole("img", { name: /^Mastery distribution: Strengths 1, Practicing 1, Unsure 1, Focus areas 1$/ })).toBeTruthy();
      expect(record.innerHTML).not.toMatch(/amber|brand|bg-primary/);

      const group = (name: string) => within(record).getByTestId(`mastery-${name}`);
      const strengths = group("strengths");
      expect(within(strengths).getByRole("img", { name: "2 of 2 scored answers right" }).querySelectorAll('[data-pip="right"]')).toHaveLength(2);
      expect(within(group("focus")).getByRole("img", { name: "0 of 1 scored answer right" }).querySelectorAll('[data-pip="wrong"]')).toHaveLength(1);
      expect(within(group("unsure")).getByRole("img", { name: /^No scored answers yet/ }).querySelectorAll('[data-pip="hollow"]')).toHaveLength(5);
      const row = within(strengths).getByRole("button", { expanded: false });
      expect(row.querySelector("time")?.getAttribute("dateTime")).toBe("2026-11-28");
      expect(within(strengths).queryByTestId("peek")).toBeNull();
      fireEvent.click(row);
      expect(row.getAttribute("aria-expanded")).toBe("true");
      expect(within(strengths).getByTestId("peek").textContent).toContain("2/2 answers right");
      fireEvent.click(within(group("practicing")).getByRole("button", { expanded: false }));
      expect(within(group("practicing")).getByTestId("peek").textContent).toContain("1/1 code review approved");
      fireEvent.click(within(group("unsure")).getByRole("button", { expanded: false }));
      expect(within(group("unsure")).getByTestId("peek").textContent).toContain("1 marked not sure");
    } finally {
      masteryRecord = emptyRecord;
    }
  });

  it("narrows the record to one course", async () => {
    masteryRecord = { ...emptyRecord, evidence: { ...emptyRecord.evidence, graded: 2 }, strengths: [concept("Recursion", "strength")] };
    const courseRecord: MasteryRecord = {
      ...emptyRecord,
      scope: "course",
      courseId: "c1",
      evidence: { ...emptyRecord.evidence, graded: 1 },
      focus: [concept("Induction", "focus", { correct: 0, incorrect: 1, attempts: 1 })],
      notStarted: [{ ...concept("Strong induction", "focus"), status: "not_started", attempts: 0, correct: 0, lastResult: null, lastSeen: null, topics: ["Proofs"] }],
    };
    try {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input instanceof Request ? input.url : input);
        if (/\/api\/courses\/c1\/mastery$/.test(url)) return json(courseRecord);
        if (isCourses(url)) return json([course()]);
        if (isMastery(url)) return json(masteryRecord);
        if (isDue(url)) return json(noneDue);
        return json([]);
      });
      render(<MemoryPanel onOpenCourse={() => {}} />);
      const record = await screen.findByTestId("learner-record");
      expect(within(record).getByText("Recursion")).toBeTruthy();
      fireEvent.change(within(record).getByRole("combobox", { name: "Course" }), { target: { value: "c1" } });
      expect(await within(record).findByText("Induction")).toBeTruthy();
      expect(within(record).queryByText("Recursion")).toBeNull();
      expect(within(record).getByText("Strong induction")).toBeTruthy();
      fireEvent.click(within(record).getByRole("button", { name: /^Induction/ }));
      expect(within(record).getByTestId("peek").textContent).toContain("Discrete Math: Induction");
    } finally {
      masteryRecord = emptyRecord;
    }
  });

  it("leaves the record out until there is one, and says when it can't load", async () => {
    openPanel(json([memory()]));
    await screen.findByText("Wants to pass interviews");
    expect(screen.queryByTestId("learner-record")).toBeNull();
    masteryRecord = json({ error: "Database locked" }, 500);
    try {
      cleanup();
      openPanel(json([memory()]));
      expect(await screen.findByText("Couldn't load your record: Database locked")).toBeTruthy();
      expect(await screen.findByText("Wants to pass interviews")).toBeTruthy();
    } finally {
      masteryRecord = emptyRecord;
    }
  });
});
