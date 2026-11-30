import type { DueReviewItem, DueReviewQueue, MasteryRecord } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryPanel } from "../src/MemoryPanel.js";
import { relativeDate } from "../src/RelativeTime.js";
import { dueDescription, dueText, recommendationText } from "../src/Review.js";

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

/** Opens the Memory screen; GET /review/due answers with `due`, POST /review/start and /drill with `start`. Returns the start requests' bodies. */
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
  const onDueTotal = vi.fn();
  render(<MemoryPanel onOpenCourse={() => {}} onStartReview={onStartReview} onDueTotal={onDueTotal} />);
  return { starts, onStartReview, onDueTotal };
}

describe("Review queue", () => {
  it("opens on the queue when reviews are due, with quiet rows that unfold their detail", async () => {
    const { onDueTotal } = openPanel(
      queue([
        item(),
        item({ concept: "monads", reason: "unsure" }),
        item({ concept: "heaps", reason: "retention", streak: 3, intervalDays: 7, overdueDays: 4, course: { id: "c1", title: "Data structures" } }),
      ]),
    );
    const section = await screen.findByTestId("due-review");
    expect(screen.getByRole("tab", { name: /^Review queue/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: /^Review queue/ }).textContent).toBe("Review queue(3)");
    expect(onDueTotal).toHaveBeenCalledWith(3);
    expect(within(section).getByText(/^Spaced review/).textContent).toBe("Spaced review · 3 due");
    expect(within(section).getByRole("heading", { name: "3 concepts are ready for a fresh check" })).toBeTruthy();
    expect(within(section).getByText(/fresh checks on these 3\. One right answer clears an item\./)).toBeTruthy();

    const list = within(section).getByRole("list", { name: "Concepts due for review" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-reason"))).toEqual(["missed", "unsure", "retention"]);
    // Shorthand tags only, without the old prose or a repeated course title.
    expect(rows[0]!.textContent).toBe(`closuresMissed${relativeDate("2026-11-28T10:00:00.000Z")}`);
    expect(rows[1]!.textContent).toContain("Unsure");
    expect(rows[2]!.textContent).toContain("4d overdue");
    expect(rows[2]!.textContent).not.toContain("Data structures");
    expect(section.textContent).not.toMatch(/Wrong last time|Not sure last time/);
    // Grading colours only: a miss is destructive, never the brand's amber.
    expect(rows[0]!.querySelector("svg")!.getAttribute("class")).toContain("text-destructive");
    expect(within(list).getByText("Missed").className).toContain("text-destructive");
    expect(list.innerHTML).not.toMatch(/amber|brand|bg-primary/);

    const heaps = within(rows[2]!).getByRole("button", { expanded: false });
    fireEvent.click(heaps);
    expect(heaps.getAttribute("aria-expanded")).toBe("true");
    const peek = within(rows[2]!).getByTestId("peek");
    expect(peek.textContent).toContain("Data structures");
    expect(peek.textContent).toContain("3 right in a row; a check to keep it fresh came due 4 days ago.");
    expect(within(peek).getByRole("button", { name: "Review this concept" })).toBeTruthy();
    fireEvent.click(within(rows[0]!).getByRole("button", { expanded: false }));
    expect(within(rows[0]!).getByTestId("peek").textContent).toContain("Graded evidence: 0 of 1 answer right");
  });

  it("filters the queue by reason", async () => {
    openPanel(queue([item(), item({ concept: "monads", reason: "unsure" }), item({ concept: "heaps", reason: "retention", overdueDays: 0 })]));
    const section = await screen.findByTestId("due-review");
    const filters = within(section).getByRole("group", { name: "Show due concepts" });
    fireEvent.click(within(filters).getByRole("button", { name: "Keep fresh" }));
    const rows = within(within(section).getByRole("list", { name: "Concepts due for review" })).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-reason"))).toEqual(["retention"]);
    expect(rows[0]!.textContent).toContain("Due today");
    fireEvent.click(within(filters).getByRole("button", { name: "Missed" }));
    expect(within(section).getAllByRole("listitem").map((r) => r.getAttribute("data-reason"))).toEqual(["missed"]);
  });

  it("keeps the overflow footer when more are due than shown", async () => {
    openPanel(queue(Array.from({ length: 10 }, (_, i) => item({ concept: `concept ${i}` })), 12));
    expect(await screen.findByText("And 4 more queued for later sessions.")).toBeTruthy();
  });

  it("filters the whole queue before capping at eight, and counts overflow within the filter", async () => {
    const items = [
      ...Array.from({ length: 9 }, (_, i) => item({ concept: `missed ${i}`, reason: "missed" })),
      item({ concept: "heaps", reason: "retention", overdueDays: 3 }),
      item({ concept: "monads", reason: "unsure" }),
    ];
    openPanel(queue(items, 11));
    const section = await screen.findByTestId("due-review");
    expect(within(section).getByText("And 3 more queued for later sessions.")).toBeTruthy();

    const filters = within(section).getByRole("group", { name: "Show due concepts" });
    fireEvent.click(within(filters).getByRole("button", { name: "Keep fresh" }));
    const retentionRows = within(within(section).getByRole("list", { name: "Concepts due for review" })).getAllByRole("listitem");
    expect(retentionRows.map((r) => r.textContent)).toEqual([expect.stringContaining("heaps")]);
    expect(within(section).queryByText(/queued for later sessions/)).toBeNull();

    fireEvent.click(within(filters).getByRole("button", { name: "Missed" }));
    const missedRows = within(within(section).getByRole("list", { name: "Concepts due for review" })).getAllByRole("listitem");
    expect(missedRows).toHaveLength(8);
    expect(within(section).getByText("And 1 more queued for later sessions.")).toBeTruthy();
  });

  it("says when nothing is due, with no button to start", async () => {
    openPanel(queue([]));
    await screen.findByTestId("learner-record");
    const section = await (async () => {
      fireEvent.click(screen.getByRole("tab", { name: /^Review queue/ }));
      return screen.findByTestId("due-review");
    })();
    expect(within(section).getByRole("heading", { name: "You're all caught up" })).toBeTruthy();
    expect(within(section).getByText(/Nothing is due right now/)).toBeTruthy();
    expect(within(section).queryByRole("button", { name: /Start review/ })).toBeNull();
  });

  it("isn't shown before there is any record to review", async () => {
    openPanel(queue([]), undefined, { ...record, focus: [] });
    expect(await screen.findByText("No memories yet")).toBeTruthy();
    expect(screen.queryByTestId("due-review")).toBeNull();
  });

  it("starts a review on the first five due concepts and opens it", async () => {
    const items = Array.from({ length: 7 }, (_, i) => item({ concept: `concept ${i}` }));
    const session = { id: "s9", title: "Review: concept 0", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null };
    const { starts, onStartReview } = openPanel(queue(items), json({ session, concepts: items.slice(0, 5), message: "Let's review concept 0." }, 201));
    expect(await screen.findByText(/fresh checks on the first 5/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Start review" }));
    await waitFor(() => expect(onStartReview).toHaveBeenCalledWith(session, "Let's review concept 0."));
    expect(starts).toEqual([{ concepts: ["concept 0", "concept 1", "concept 2", "concept 3", "concept 4"] }]);
  });

  it("reviews a single concept from its peek", async () => {
    const session = { id: "s8", title: "Review: monads", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null };
    const { starts, onStartReview } = openPanel(queue([item(), item({ concept: "monads", reason: "unsure" })]), json({ session, concepts: [], message: "Let's review monads." }, 201));
    const section = await screen.findByTestId("due-review");
    const row = within(section).getAllByRole("listitem")[1]!;
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    fireEvent.click(within(row).getByRole("button", { name: "Review this concept" }));
    await waitFor(() => expect(onStartReview).toHaveBeenCalledWith(session, "Let's review monads."));
    expect(starts).toEqual([{ concepts: ["monads"] }]);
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

  it("words each due item in short and in full", () => {
    expect(dueText(item())).toBe("Missed");
    expect(dueText(item({ reason: "unsure" }))).toBe("Unsure");
    expect(dueText(item({ reason: "retention", overdueDays: 0 }))).toBe("Due today");
    expect(dueText(item({ reason: "retention", overdueDays: 4 }))).toBe("4d overdue");
    expect(dueDescription(item({ reason: "retention", streak: 1, overdueDays: 1 }))).toBe("1 right in a row; a check to keep it fresh came due 1 day ago.");
  });
});

describe("What next", () => {
  const rec = { concept: "closures", prerequisite: "lexical scope", prerequisiteStatus: "focus" as const };

  it("recommends drilling a weak prerequisite first as a visual chain, and starts the drill in one click", async () => {
    const session = { id: "s7", title: "Drill: lexical scope → closures", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null };
    const { starts, onStartReview } = openPanel(
      { ...queue([item()]), recommendations: [rec, { ...rec, prerequisite: "functions", prerequisiteStatus: "not_started" }] },
      json({ session, message: "Let's drill lexical scope first, then closures." }, 201),
    );
    const cards = await screen.findAllByTestId("prerequisite-recommendation");
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining("Missed closures; prerequisite lexical scope is weak"),
      expect.stringContaining("Missed closures; prerequisite functions is not practised yet"),
    ]);
    expect(cards[0]!.textContent).toContain("Weak prerequisite");
    expect(cards[1]!.textContent).toContain("Not practised prerequisite");
    expect(screen.getByTestId("prerequisite-recommendations").innerHTML).not.toMatch(/amber|brand|bg-primary/);
    fireEvent.click(screen.getByRole("button", { name: "Drill prerequisite lexical scope" }));
    await waitFor(() => expect(onStartReview).toHaveBeenCalledWith(session, "Let's drill lexical scope first, then closures."));
    expect(starts).toEqual([{ prerequisite: "lexical scope", concept: "closures" }]);
  });

  it("offers the drill from a queued concept's peek too", async () => {
    const { starts } = openPanel({ ...queue([item()]), recommendations: [rec] });
    const list = await screen.findByRole("list", { name: "Concepts due for review" });
    fireEvent.click(within(list).getByRole("button", { expanded: false }));
    fireEvent.click(within(list).getByRole("button", { name: "Drill lexical scope" }));
    await waitFor(() => expect(starts).toEqual([{ prerequisite: "lexical scope", concept: "closures" }]));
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
