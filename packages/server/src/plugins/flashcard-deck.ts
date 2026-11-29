import { FlashcardDeckSpec, artifactKinds, type ArtifactView } from "@mivra/protocol";
import type { ArtifactKindDefinition } from "../runtime/capabilities.js";

type FlashcardDeckView = Extract<ArtifactView, { kind: "flashcard_deck" }>;

/**
 * The client's view of a stored flashcard deck (Phase 3C). A deck's backs are meant to be seen once flipped, so it has
 * no private fields; the spec is parsed again with the strict stored schema so nothing outside it reaches a client.
 * Self-ratings are fetched apart (`GET /artifacts/{id}/flashcards`) and are never part of an attempt.
 */
export function flashcardDeckView({ id, createdAt, spec }: { id: string; createdAt: Date; spec: unknown }): FlashcardDeckView {
  const { title, cards } = FlashcardDeckSpec.parse(spec);
  return {
    id,
    createdAt: createdAt.toISOString(),
    kind: "flashcard_deck",
    version: 1,
    spec: { title, cards: cards.map(({ id: cardId, front, back, concept }) => ({ id: cardId, front, back, ...(concept ? { concept } : {}) })) },
  };
}

const deck = artifactKinds.flashcard_deck;

/**
 * flashcard_deck's registration, made by core-learning. Deliberately no `check`: a self-rating isn't graded, so the
 * deck never records an attempt, and its ratings never count as evidence (ADR-006, ADR-009).
 */
export const flashcardDeckKindDefinition = {
  kind: "flashcard_deck",
  version: deck.version,
  toolName: deck.toolName,
  description: deck.description,
  spec: deck.input,
  toView: flashcardDeckView,
} satisfies Omit<ArtifactKindDefinition, "toView"> & { toView: typeof flashcardDeckView };
