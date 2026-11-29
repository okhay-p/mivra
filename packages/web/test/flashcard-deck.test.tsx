import type { FlashcardSchedule } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ArtifactPart } from "../src/artifacts/ArtifactPart.js";
import { nextReviewText } from "../src/artifacts/FlashcardDeck.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const urlOf = (input: unknown) => String(input instanceof Request ? input.url : input);

const deck = {
  id: "deck1",
  createdAt: "2026-11-30T00:00:00.000Z",
  kind: "flashcard_deck",
  version: 1,
  spec: {
    title: "Closure terms",
    cards: [
      { id: "c1", front: "What does a closure capture?", back: "Its defining scope", concept: "closures" },
      { id: "c2", front: "Lexical scope", back: "Fixed where code is written" },
    ],
  },
};

const schedule = (over: Partial<FlashcardSchedule> = {}): FlashcardSchedule => ({
  cardId: "c1",
  rating: "good",
  reviews: 1,
  repetitions: 1,
  intervalDays: 1,
  ease: 2.5,
  dueAt: "2026-12-01T00:00:00.000Z",
  ratedAt: "2026-11-30T00:00:00.000Z",
  ...over,
});

function renderDeck(rated: Response = json(schedule({ dueAt: new Date(Date.now() + 86_400_000).toISOString() }), 201), existing: FlashcardSchedule[] = []) {
  const ratings: { url: string; body: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = urlOf(input);
    if (/\/api\/artifacts\/deck1\/flashcards$/.test(url)) return json({ artifactId: "deck1", cards: existing });
    if (/\/ratings$/.test(url)) {
      const body = input instanceof Request ? await input.text() : String(init?.body ?? "");
      ratings.push({ url, body: JSON.parse(body) });
      return rated;
    }
    return json({ error: "Unexpected" }, 500);
  });
  render(<ArtifactPart data={deck} replyInProgress={false} onUpdate={() => {}} onRefresh={async () => {}} />);
  return { ratings };
}

const card = () => screen.getByTestId("flashcard");

describe("FlashcardDeck", () => {
  it("flips between the question and the answer, hiding the other side from screen readers", () => {
    renderDeck();
    expect(card().getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("flashcard-front").getAttribute("aria-hidden")).toBe("false");
    expect(screen.getByTestId("flashcard-back").getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("group", { name: "How well did you recall it?" })).toBeNull();
    fireEvent.click(card());
    expect(card().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("flashcard-back").getAttribute("aria-hidden")).toBe("false");
    expect(screen.getByTestId("flashcard-position").textContent).toContain("answer");
    fireEvent.click(screen.getByRole("button", { name: /Show question/ }));
    expect(card().getAttribute("aria-pressed")).toBe("false");
  });

  it("navigates cards and resets the flip", () => {
    renderDeck();
    expect(screen.getByRole("button", { name: "Previous card" })).toHaveProperty("disabled", true);
    fireEvent.click(card());
    fireEvent.click(screen.getByRole("button", { name: "Next card" }));
    expect(screen.getByTestId("flashcard-position").textContent).toContain("Card 2 of 2");
    expect(card().getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("flashcard-front").textContent).toContain("Lexical scope");
    expect(screen.getByRole("button", { name: "Next card" })).toHaveProperty("disabled", true);
  });

  it("rates a flipped card with neutral buttons, shows its next review and moves on", async () => {
    const { ratings } = renderDeck();
    fireEvent.click(card());
    const buttons = ["Again", "Good", "Easy"].map((name) => screen.getByRole("button", { name }));
    // Self-ratings aren't grades: no grading or brand colours.
    for (const b of buttons) expect(b.className).not.toMatch(/(^|\s)(bg|text|border)-(success|destructive|primary|amber)|amber/);
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(ratings).toHaveLength(1));
    expect(ratings[0]!.url).toMatch(/\/api\/artifacts\/deck1\/flashcards\/c1\/ratings$/);
    expect(ratings[0]!.body).toEqual({ rating: "good" });
    await waitFor(() => expect(screen.getByTestId("flashcard-position").textContent).toContain("Card 2 of 2"));
    expect(screen.getByText("1 of 2 rated")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous card" }));
    expect(screen.getByTestId("flashcard-schedule").textContent).toBe("Rated Good · Next review in 1 day");
  });

  it("loads earlier ratings, and shows why a rating failed", async () => {
    renderDeck(json({ error: "This deck was discarded because its reply didn't finish" }, 409), [schedule({ rating: "again", intervalDays: 0 })]);
    expect(await screen.findByText("Rated Again · Back again this session")).toBeTruthy();
    fireEvent.click(card());
    fireEvent.click(screen.getByRole("button", { name: "Easy" }));
    expect(await screen.findByText("This deck was discarded because its reply didn't finish")).toBeTruthy();
  });

  it("words the next review from its due date, as days pass", () => {
    const rated = new Date("2026-11-30T00:00:00.000Z");
    const day = 86_400_000;
    const s = schedule({ intervalDays: 3, dueAt: "2026-12-03T00:00:00.000Z" });
    expect(nextReviewText(schedule({ intervalDays: 0 }), rated)).toBe("Back again this session");
    expect(nextReviewText(s, rated)).toBe("Next review in 3 days");
    expect(nextReviewText(s, new Date(rated.getTime() + 2 * day))).toBe("Next review in 1 day");
    expect(nextReviewText(s, new Date(rated.getTime() + 3 * day))).toBe("Due for review now");
    expect(nextReviewText(s, new Date(rated.getTime() + 9 * day))).toBe("Due for review now");
  });

  it("keeps a rating made while the saved schedule was still loading", async () => {
    let release!: (r: Response) => void;
    const slow = new Promise<Response>((resolve) => (release = resolve));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = urlOf(input);
      if (/\/flashcards$/.test(url)) return slow;
      if (/\/ratings$/.test(url)) return json(schedule({ rating: "easy", intervalDays: 4, dueAt: new Date(Date.now() + 4 * 86_400_000).toISOString() }), 201);
      return json({ error: "Unexpected" }, 500);
    });
    render(<ArtifactPart data={deck} replyInProgress={false} onUpdate={() => {}} onRefresh={async () => {}} />);
    fireEvent.click(card());
    fireEvent.click(screen.getByRole("button", { name: "Easy" }));
    await waitFor(() => expect(screen.getByText("1 of 2 rated")).toBeTruthy());
    // The older snapshot arrives late, with an earlier rating of the same card.
    release(json({ artifactId: "deck1", cards: [schedule({ rating: "again", intervalDays: 0 })] }));
    fireEvent.click(screen.getByRole("button", { name: "Previous card" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("flashcard-schedule").textContent).toMatch(/^Rated Easy · Next review in [34] days$/);
  });
});
