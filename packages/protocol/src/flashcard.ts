import { z } from "zod";

/**
 * flashcard_deck v1: flip cards the learner rates themselves (Phase 3C).
 *
 * A self-rating (Again / Good / Easy) is a subjective scheduling signal, not graded evidence (ADR-006, ADR-009): it is
 * kept in its own table, never as an attempt, so it never moves mastery, the due-for-review queue or the learner's
 * concept state. A deck has no check.
 */

/** Most cards in one deck: a deck is a short drill, not a whole course. */
export const MAX_FLASHCARDS = 30;

export const Flashcard = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, - or _")
      .describe('A short id, unique in the deck, e.g. "c1".'),
    front: z.string().trim().min(1).max(500).describe("The prompt side: a question, term or cue."),
    back: z.string().trim().min(1).max(1000).describe("The answer side, shown when the learner flips the card."),
    concept: z.string().trim().min(1).max(200).optional().describe("Optional concept the card practises, named as in <learner_concepts>."),
  })
  .strict();
export type Flashcard = z.infer<typeof Flashcard>;

export const FlashcardDeckSpec = z
  .object({
    title: z.string().trim().min(1).max(120),
    cards: z
      .array(Flashcard)
      .min(1)
      .max(MAX_FLASHCARDS)
      .superRefine((cards, ctx) => {
        const seen = new Set<string>();
        cards.forEach((card, i) => {
          if (seen.has(card.id)) ctx.addIssue({ code: "custom", message: `Duplicate card id "${card.id}"`, path: [i, "id"] });
          seen.add(card.id);
        });
      }),
  })
  .strict();
export type FlashcardDeckSpec = z.infer<typeof FlashcardDeckSpec>;

/** The learner's own rating of how well they recalled a card. */
export const FlashcardRating = z.enum(["again", "good", "easy"]);
export type FlashcardRating = z.infer<typeof FlashcardRating>;

export const RateFlashcard = z.object({ rating: FlashcardRating }).strict();
export type RateFlashcard = z.infer<typeof RateFlashcard>;

/** One card's scheduling state, from its latest self-rating. Never evidence of mastery. */
export const FlashcardSchedule = z
  .object({
    cardId: z.string(),
    rating: FlashcardRating,
    /** Ratings of this card so far. */
    reviews: z.number().int().positive(),
    /** Good or Easy ratings in a row; 0 after Again. */
    repetitions: z.number().int().nonnegative(),
    /** Days until the card is due again: 0 after Again. */
    intervalDays: z.number().int().nonnegative(),
    ease: z.number().positive(),
    dueAt: z.string().datetime(),
    ratedAt: z.string().datetime(),
  })
  .strict();
export type FlashcardSchedule = z.infer<typeof FlashcardSchedule>;

/** A deck's cards' schedules, for the cards that have been rated. */
export const FlashcardDeckSchedule = z.object({ artifactId: z.string(), cards: z.array(FlashcardSchedule) }).strict();
export type FlashcardDeckSchedule = z.infer<typeof FlashcardDeckSchedule>;
