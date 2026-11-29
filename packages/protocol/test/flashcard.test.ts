import { describe, expect, it } from "vitest";
import { ArtifactView, DueReviewQueue, FlashcardDeckSpec, MAX_FLASHCARDS, RateFlashcard, StartDrill, artifactKinds, kindForTool } from "../src/index.js";

const deck = { title: "Terms", cards: [{ id: "c1", front: "Closure", back: "A function with its scope", concept: "closures" }, { id: "c2", front: "$2^3$", back: "$8$" }] };

describe("flashcard_deck", () => {
  it("is a kind with its own tool, and rejects {}", () => {
    expect(kindForTool("show_flashcards")).toBe("flashcard_deck");
    expect(artifactKinds.flashcard_deck.spec.safeParse({}).success).toBe(false);
    expect(artifactKinds.flashcard_deck.input.safeParse({}).success).toBe(false);
    expect(artifactKinds.flashcard_deck.input.safeParse(deck).success).toBe(true);
  });

  it("rejects no cards, too many, duplicate ids, blank sides and unknown fields", () => {
    const card = (i: number) => ({ id: `c${i}`, front: "f", back: "b" });
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: [] }).success).toBe(false);
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: Array.from({ length: MAX_FLASHCARDS + 1 }, (_, i) => card(i)) }).success).toBe(false);
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: Array.from({ length: MAX_FLASHCARDS }, (_, i) => card(i)) }).success).toBe(true);
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: [card(1), card(1)] }).success).toBe(false);
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: [{ ...card(1), back: "  " }] }).success).toBe(false);
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: [{ ...card(1), id: "has space" }] }).success).toBe(false);
    expect(FlashcardDeckSpec.safeParse({ title: "T", cards: [{ ...card(1), answerKey: 1 }] }).success).toBe(false);
    expect(FlashcardDeckSpec.safeParse({ ...deck, extra: true }).success).toBe(false);
  });

  it("views as a strict artifact with no attempt", () => {
    const view = { id: "a", createdAt: "2026-11-30T00:00:00.000Z", kind: "flashcard_deck", version: 1, spec: deck };
    expect(ArtifactView.safeParse(view).success).toBe(true);
    expect(ArtifactView.safeParse({ ...view, latestAttempt: { rating: "good" } }).success).toBe(false);
  });

  it("takes only again, good or easy as a rating", () => {
    expect(RateFlashcard.safeParse({ rating: "good" }).success).toBe(true);
    expect(RateFlashcard.safeParse({ rating: "correct" }).success).toBe(false);
    expect(RateFlashcard.safeParse({}).success).toBe(false);
  });
});

describe("prerequisite recommendations", () => {
  it("are optional on the due queue, and a drill names both concepts", () => {
    const queue = { items: [], total: 0, asOf: "2026-11-30T00:00:00.000Z" };
    expect(DueReviewQueue.safeParse(queue).success).toBe(true);
    expect(DueReviewQueue.safeParse({ ...queue, recommendations: [{ concept: "closures", prerequisite: "scope", prerequisiteStatus: "not_started" }] }).success).toBe(true);
    expect(DueReviewQueue.safeParse({ ...queue, recommendations: [{ concept: "closures", prerequisite: "scope", prerequisiteStatus: "strength" }] }).success).toBe(false);
    expect(StartDrill.safeParse({}).success).toBe(false);
    expect(StartDrill.safeParse({ prerequisite: "scope", concept: "closures" }).success).toBe(true);
  });
});
