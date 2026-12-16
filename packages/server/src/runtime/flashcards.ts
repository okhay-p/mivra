import { randomUUID } from "node:crypto";
import { FlashcardDeckSpec, type FlashcardDeckSchedule, type FlashcardRating, type FlashcardSchedule } from "@mivra/protocol";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { flashcardReviews } from "../db/schema.js";
import type { SessionStore } from "../store/session-store.js";

/**
 * Flashcard self-ratings (Phase 3C). A rating is the learner's own opinion of their recall, so it only schedules when
 * the card comes back: it is kept in `flashcard_reviews`, never in `attempts`, and never reaches mastery, the
 * due-for-review queue or deriveConceptState (ADR-006, ADR-009).
 *
 * Scheduling is a small deterministic SM-2 variant: Again resets the card (due now) and lowers its ease; Good steps
 * 1 day, 3 days, then the last interval times the ease; Easy raises the ease and steps further.
 */

export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
export const MAX_EASE = 3.0;
/** The longest wait a card can earn. */
export const MAX_INTERVAL_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CardState {
  repetitions: number;
  intervalDays: number;
  ease: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The schedule a rating sets, from the card's last state (none for a card never rated). */
export function nextCardState(previous: CardState | undefined, rating: FlashcardRating): CardState {
  const prev = previous ?? { repetitions: 0, intervalDays: 0, ease: DEFAULT_EASE };
  if (rating === "again") return { repetitions: 0, intervalDays: 0, ease: round2(clamp(prev.ease - 0.2, MIN_EASE, MAX_EASE)) };
  const repetitions = prev.repetitions + 1;
  if (rating === "good") {
    const intervalDays = repetitions === 1 ? 1 : repetitions === 2 ? 3 : Math.round(Math.max(prev.intervalDays, 1) * prev.ease);
    return { repetitions, intervalDays: Math.min(intervalDays, MAX_INTERVAL_DAYS), ease: prev.ease };
  }
  const ease = round2(clamp(prev.ease + 0.15, MIN_EASE, MAX_EASE));
  const intervalDays = repetitions === 1 ? 4 : Math.round(Math.max(prev.intervalDays, 1) * ease * 1.3);
  return { repetitions, intervalDays: Math.min(Math.max(intervalDays, 4), MAX_INTERVAL_DAYS), ease };
}

type Row = typeof flashcardReviews.$inferSelect;

function toSchedule(latest: Row, reviews: number): FlashcardSchedule {
  return {
    cardId: latest.cardId,
    rating: latest.rating,
    reviews,
    repetitions: latest.repetitions,
    intervalDays: latest.intervalDays,
    ease: latest.ease,
    dueAt: latest.dueAt.toISOString(),
    ratedAt: latest.createdAt.toISOString(),
  };
}

export type FlashcardError = { kind: "not_found" | "invalid" | "conflict"; message: string };

export function createFlashcardStore(db: Db, clock: () => Date = () => new Date()) {
  /** Every card's schedule in a deck, from its ratings in order. */
  function deckSchedule(artifactId: string): FlashcardDeckSchedule {
    const rows = db.select().from(flashcardReviews).where(eq(flashcardReviews.artifactId, artifactId)).orderBy(asc(flashcardReviews.createdAt), asc(flashcardReviews.id)).all();
    const byCard = new Map<string, { latest: Row; reviews: number }>();
    for (const row of rows) {
      const entry = byCard.get(row.cardId);
      byCard.set(row.cardId, { latest: row, reviews: (entry?.reviews ?? 0) + 1 });
    }
    return { artifactId, cards: [...byCard.values()].map(({ latest, reviews }) => toSchedule(latest, reviews)) };
  }

  /**
   * Lists rated flashcards across all decks whose latest SM-2 schedule is due as of `now`,
   * grouped by deck so mobile/web clients can jump straight into overdue cards without mixing
   * self-ratings into the graded review queue (ADR-009, ADR-020).
   */
  function dueSummary(store?: SessionStore, now: Date = clock()): {
    dueCount: number;
    asOf: string;
    decks: {
      artifactId: string;
      sessionId: string;
      title: string;
      dueCount: number;
      cards: { id: string; front: string; back: string; concept?: string; dueAt: string }[];
    }[];
  } {
    const rows = db.select().from(flashcardReviews).orderBy(asc(flashcardReviews.createdAt), asc(flashcardReviews.id)).all();
    const latestByCard = new Map<string, Row>();
    for (const row of rows) {
      latestByCard.set(`${row.artifactId}\u0000${row.cardId}`, row);
    }
    const nowMs = now.getTime();
    const dueByDeck = new Map<string, Row[]>();
    for (const row of latestByCard.values()) {
      if (row.dueAt.getTime() <= nowMs) {
        const list = dueByDeck.get(row.artifactId);
        if (list) list.push(row);
        else dueByDeck.set(row.artifactId, [row]);
      }
    }

    if (!store) {
      let count = 0;
      for (const list of dueByDeck.values()) count += list.length;
      return { dueCount: count, asOf: now.toISOString(), decks: [] };
    }

    const decks: {
      artifactId: string;
      sessionId: string;
      title: string;
      dueCount: number;
      cards: { id: string; front: string; back: string; concept?: string; dueAt: string }[];
    }[] = [];
    let totalDue = 0;
    for (const [artifactId, dueRows] of dueByDeck) {
      const artifact = store.findArtifact(artifactId);
      if (!artifact || artifact.kind !== "flashcard_deck") continue;
      const parsed = FlashcardDeckSpec.safeParse(artifact.spec);
      if (!parsed.success) continue;
      const cardById = new Map(parsed.data.cards.map((c) => [c.id, c]));
      const dueCards: { id: string; front: string; back: string; concept?: string; dueAt: string }[] = [];
      for (const row of dueRows) {
        const card = cardById.get(row.cardId);
        if (!card) continue;
        dueCards.push({
          id: card.id,
          front: card.front,
          back: card.back,
          ...(card.concept ? { concept: card.concept } : {}),
          dueAt: row.dueAt.toISOString(),
        });
      }
      if (dueCards.length === 0) continue;
      totalDue += dueCards.length;
      decks.push({
        artifactId,
        sessionId: artifact.sessionId,
        title: parsed.data.title,
        dueCount: dueCards.length,
        cards: dueCards,
      });
    }
    return { dueCount: totalDue, asOf: now.toISOString(), decks };
  }

  return {
    deckSchedule,
    dueSummary,

    /** Records one rating and returns the card's new schedule. Never touches `attempts`. */
    rate(artifactId: string, cardId: string, rating: FlashcardRating, sessionId: string): FlashcardSchedule {
      return db.transaction((tx) => {
        const history = tx
          .select()
          .from(flashcardReviews)
          .where(and(eq(flashcardReviews.artifactId, artifactId), eq(flashcardReviews.cardId, cardId)))
          .orderBy(asc(flashcardReviews.createdAt), asc(flashcardReviews.id))
          .all();
        const last = history.at(-1);
        const state = nextCardState(last && { repetitions: last.repetitions, intervalDays: last.intervalDays, ease: last.ease }, rating);
        // Ratings in the same millisecond still sort after the last one.
        const now = new Date(Math.max(clock().getTime(), (last?.createdAt.getTime() ?? 0) + 1));
        const row: Row = { id: randomUUID(), artifactId, sessionId, cardId, rating, ...state, dueAt: new Date(now.getTime() + state.intervalDays * DAY_MS), createdAt: now };
        tx.insert(flashcardReviews).values(row).run();
        return toSchedule(row, history.length + 1);
      });
    },
  };
}

export type FlashcardStore = ReturnType<typeof createFlashcardStore>;

/** The deck an artifact id names, if it is a flashcard deck from a reply that finished (or a lesson, kept at once). */
function findDeck(artifactId: string, store: SessionStore, durableOnceSaved: (id: string) => boolean): { ok: true; spec: FlashcardDeckSpec; sessionId: string } | { ok: false; error: FlashcardError } {
  const artifact = store.findArtifact(artifactId);
  if (!artifact || artifact.kind !== "flashcard_deck") return { ok: false, error: { kind: "not_found", message: "Flashcard deck not found" } };
  if (!durableOnceSaved(artifactId) && artifact.runStatus !== "completed") {
    return {
      ok: false,
      error: { kind: "conflict", message: artifact.runStatus === "running" ? "The reply is still in progress; rate once it finishes" : "This deck was discarded because its reply didn't finish" },
    };
  }
  const spec = FlashcardDeckSpec.safeParse(artifact.spec);
  if (!spec.success) return { ok: false, error: { kind: "invalid", message: "This deck can't be read" } };
  return { ok: true, spec: spec.data, sessionId: artifact.sessionId };
}

export function readDeckSchedule(artifactId: string, { store, flashcards }: { store: SessionStore; flashcards: FlashcardStore }): { ok: true; value: FlashcardDeckSchedule } | { ok: false; error: FlashcardError } {
  const artifact = store.findArtifact(artifactId);
  if (!artifact || artifact.kind !== "flashcard_deck") return { ok: false, error: { kind: "not_found", message: "Flashcard deck not found" } };
  return { ok: true, value: flashcards.deckSchedule(artifactId) };
}

/** Records a self-rating of one card in a deck. */
export function rateFlashcard(
  { artifactId, cardId, rating }: { artifactId: string; cardId: string; rating: FlashcardRating },
  { store, flashcards, durableOnceSaved = () => false }: { store: SessionStore; flashcards: FlashcardStore; durableOnceSaved?: (id: string) => boolean },
): { ok: true; value: FlashcardSchedule } | { ok: false; error: FlashcardError } {
  const deck = findDeck(artifactId, store, durableOnceSaved);
  if (!deck.ok) return deck;
  if (!deck.spec.cards.some((card) => card.id === cardId)) return { ok: false, error: { kind: "not_found", message: "No such card in this deck" } };
  return { ok: true, value: flashcards.rate(artifactId, cardId, rating, deck.sessionId) };
}
