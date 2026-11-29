import type { DueReviewItem, DueReviewQueue, MasteryRecord } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryPanel } from "../src/MemoryPanel.js";
import { dueText, recommendationText } from "../src/Review.js";
import { studyGuidePrompt } from "../src/study-guide.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const urlOf = (input: unknown) => String(input instanceof Request ? input.url : input);

const item = (over: Partial<DueReviewItem> = {}): DueReviewItem => ({
  concept: "closures",
  reason: "missed",
  lastAttemptAt: "2026-11-28T10:00:00.000Z",
  streak: 0,
  intervalDays: 0,
  dueAt: "2026-11-28T10:00:00.000Z",
  overdueDays: 2,
  course: null,
  ...over,
});
const queue = (items: DueReviewItem[], total = items.length): DueReviewQueue => ({ items, total, asOf: "2026-11-30T12:00:00.000Z" });

const record: MasteryRecord = {
  scope: "global",
  evidence: { attempts: 1, graded: 1, modelJudged: 0, unsure: 0, recent: 1, recentDays: 14 },
  truncated: false,
  strengths: [],
  focus: [{ concept: "closures", status: "focus", attempts: 1, correct: 0, incorrect: 1, unsure: 0, modelJudged: 0, modelApproved: 0, lastResult: "incorrect", lastSeen: "2026-11-28" }],
  practicing: [],
  unsure: [],
  notStarted: [],
};

/** Opens the memory panel; GET /review/due answers with `due`, POST /review/start with `start`. Returns the start requests' bodies. */
function openPanel(due: DueReviewQueue | Response, start: Response = json({ error: "Unexpected" }, 500), mastery: MasteryRecord = record) {
  const starts: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = urlOf(input);
    if (/\/api\/review\/due$/.test(url)) return due instanceof Response ? due : json(due);
    if (/\/api\/review\/(start|drill)$/.test(url)) {
      const body = input instanceof Request ? await input.text() : String(init?.body ?? "");
      starts.push(JSON.parse(body || "{}"));
      return start;
    }
    if (/\/api\/mastery$/.test(url)) return json(mastery);
    return json([]);
  });
  const onStartReview = vi.fn();
  const onOpenChange = vi.fn();
  render(<MemoryPanel open onOpenChange={onOpenChange} onOpenCourse={() => {}} onStartReview={onStartReview} />);
  return { starts, onStartReview, onOpenChange };
}

describe("Due for review", () => {
  it("lists due concepts with their reason, course and when they fell due", async () => {
    openPanel(
      queue([
        item(),
        item({ concept: "monads", reason: "unsure" }),
        item({ concept: "heaps", reason: "retention", streak: 3, intervalDays: 7, overdueDays: 4, course: { id: "c1", title: "Data structures" } }),
      ]),
    );
    const section = await screen.findByTestId("due-review");
    expect(within(section).getByRole("heading", { name: "Due for review (3)" })).toBeTruthy();
    const rows = within(section).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("[data-reason]")?.getAttribute("data-reason"))).toEqual(["missed", "unsure", "retention"]);
    expect(rows[0]!.textContent).toContain("Wrong last time");
    expect(rows[1]!.textContent).toContain("Not sure last time");
    expect(rows[2]!.textContent).toContain("Data structures · Due 4 days ago");
    // Grading colours only: a miss is destructive, never the brand's amber.
    expect(rows[0]!.querySelector("[data-reason]")!.className).toContain("text-destructive");
    expect(section.innerHTML).not.toMatch(/amber|brand/);
    expect(within(section).getByText(/fresh checks on these 3/)).toBeTruthy();
  });

  it("says when nothing is due, with no button to start", async () => {
    openPanel(queue([]));
    const section = await screen.findByTestId("due-review");
    expect(within(section).getByText(/Nothing is due right now/)).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "Start review" })).toBeNull();
  });

  it("isn't shown before there is any record to review", async () => {
    openPanel(queue([]), undefined, { ...record, focus: [] });
    expect(await screen.findByText("No memories yet")).toBeTruthy();
    expect(screen.queryByTestId("due-review")).toBeNull();
  });

  it("starts a review on the first five due concepts and opens it", async () => {
    const items = Array.from({ length: 7 }, (_, i) => item({ concept: `concept ${i}` }));
    const session = { id: "s9", title: "Review: concept 0", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null };
    const { starts, onStartReview, onOpenChange } = openPanel(queue(items), json({ session, concepts: items.slice(0, 5), message: "Let's review concept 0." }, 201));
    expect(await screen.findByText(/fresh checks on the first 5/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Start review" }));
    await waitFor(() => expect(onStartReview).toHaveBeenCalledWith(session, "Let's review concept 0."));
    expect(starts).toEqual([{ concepts: ["concept 0", "concept 1", "concept 2", "concept 3", "concept 4"] }]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows why a review couldn't start", async () => {
    const { onStartReview } = openPanel(queue([item()]), json({ error: "Nothing is due for review" }, 409));
    fireEvent.click(await screen.findByRole("button", { name: "Start review" }));
    expect(await screen.findByText("Nothing is due for review")).toBeTruthy();
    expect(onStartReview).not.toHaveBeenCalled();
  });

  it("says when the list couldn't load", async () => {
    openPanel(json({ error: "Database locked" }, 500));
    expect(await screen.findByText("Couldn't load your reviews: Database locked")).toBeTruthy();
  });

  it("words when a retention check fell due", () => {
    expect(dueText(item({ reason: "retention", overdueDays: 0 }))).toBe("Due today");
    expect(dueText(item({ reason: "retention", overdueDays: 1 }))).toBe("Due 1 day ago");
  });
});

describe("What next", () => {
  const rec = { concept: "closures", prerequisite: "lexical scope", prerequisiteStatus: "focus" as const };

  it("recommends drilling a weak prerequisite first, and starts the drill in one click", async () => {
    const session = { id: "s7", title: "Drill: lexical scope → closures", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null };
    const { starts, onStartReview } = openPanel({ ...queue([item()]), recommendations: [rec, { ...rec, prerequisite: "functions", prerequisiteStatus: "not_started" }] }, json({ session, message: "Let's drill lexical scope first, then closures." }, 201));
    const cards = await screen.findAllByTestId("prerequisite-recommendation");
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining("Missed closures; prerequisite lexical scope is weak"),
      expect.stringContaining("Missed closures; prerequisite functions is not practised yet"),
    ]);
    expect(screen.getByTestId("prerequisite-recommendations").innerHTML).not.toMatch(/amber|brand/);
    fireEvent.click(screen.getByRole("button", { name: "Drill prerequisite lexical scope" }));
    await waitFor(() => expect(onStartReview).toHaveBeenCalledWith(session, "Let's drill lexical scope first, then closures."));
    expect(starts).toEqual([{ prerequisite: "lexical scope", concept: "closures" }]);
  });

  it("isn't shown without recommendations", async () => {
    openPanel(queue([item()]));
    await screen.findByTestId("due-review");
    expect(screen.queryByTestId("prerequisite-recommendations")).toBeNull();
  });

  it("words each standing", () => {
    expect(recommendationText({ ...rec, prerequisiteStatus: "unsure" })).toBe("Missed closures; prerequisite lexical scope is unsure");
  });
});

describe("study guide prompt", () => {
  it("leans on the course's focus and unsure concepts, at most six, clipped", () => {
    const concept = (name: string) => ({ ...record.focus[0]!, concept: name });
    const text = studyGuidePrompt({ focus: [concept("closures"), concept("x".repeat(200))], unsure: [concept("closures"), ...Array.from({ length: 6 }, (_, i) => concept(`u${i}`))] });
    expect(text).toContain("study guide");
    expect(text).toContain("syllabus");
    expect(text).toContain("attached sources");
    const named = /what I've found hard: (.*)\. End/.exec(text)![1]!.split(", ");
    expect(named).toHaveLength(6);
    expect(named[0]).toBe("closures");
    expect(named[1]!.length).toBe(80);
  });

  it("asks generally without a record", () => {
    expect(studyGuidePrompt()).toContain("anything my answers so far show I find hard");
  });
});
