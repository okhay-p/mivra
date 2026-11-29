import type { FlashcardRating, FlashcardSchedule } from "@mivra/protocol";
import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { getFlashcardSchedule, rateFlashcard } from "../api.js";
import { MathText } from "../MathText.js";
import type { ArtifactProps } from "./ArtifactPart.js";
import { ArtifactBody, ArtifactCard, ArtifactHeader, ArtifactTitle } from "./artifact-card.js";

/**
 * A deck of flip cards (Phase 3C). The learner flips a card to see its back, then rates their own recall. A rating
 * only schedules when the card comes back: it is the learner's opinion, not a grade, so the buttons stay neutral
 * (success and destructive are for grading) and nothing here records an attempt.
 */

export const RATING_LABEL: Record<FlashcardRating, string> = { again: "Again", good: "Good", easy: "Easy" };
const RATINGS: FlashcardRating[] = ["again", "good", "easy"];

const DAY_MS = 24 * 60 * 60 * 1000;

/** When a rated card comes back, in words, counted from now to its due date (a deck may be reopened days later). */
export function nextReviewText(schedule: FlashcardSchedule, now = new Date()): string {
  if (schedule.intervalDays === 0) return "Back again this session";
  const days = Math.ceil((new Date(schedule.dueAt).getTime() - now.getTime()) / DAY_MS);
  if (days <= 0) return "Due for review now";
  return `Next review in ${days.toLocaleString("en")} day${days === 1 ? "" : "s"}`;
}

export function FlashcardDeck({ view, replyInProgress }: ArtifactProps<"flashcard_deck">) {
  const { spec } = view;
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [schedules, setSchedules] = useState<Record<string, FlashcardSchedule>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleId = useId();
  const kindId = useId();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (!replyInProgress) {
      void getFlashcardSchedule(view.id).then((result) => {
        // A rating made while this loaded is newer than the snapshot, so it wins.
        if (mounted.current && result.ok) setSchedules((local) => ({ ...Object.fromEntries(result.value.cards.map((c) => [c.cardId, c])), ...local }));
      });
    }
    return () => {
      mounted.current = false;
    };
  }, [view.id, replyInProgress]);

  const last = spec.cards.length - 1;
  const card = spec.cards[Math.min(index, last)]!;
  const schedule = schedules[card.id];
  const go = (to: number) => {
    setIndex(Math.max(0, Math.min(last, to)));
    setFlipped(false);
    setError(undefined);
  };

  const rate = async (rating: FlashcardRating) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const result = await rateFlashcard(view.id, card.id, rating);
    if (!mounted.current) return;
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setSchedules((s) => ({ ...s, [card.id]: result.value }));
    if (index < last) go(index + 1);
  };

  const rated = spec.cards.filter((c) => schedules[c.id]).length;

  return (
    <ArtifactCard role="region" aria-labelledby={`${titleId} ${kindId}`} data-testid="flashcard-deck">
      <ArtifactHeader kind="Flashcards" kindId={kindId} aside={`${rated.toLocaleString("en")} of ${spec.cards.length.toLocaleString("en")} rated`}>
        <ArtifactTitle id={titleId} text={spec.title} />
      </ArtifactHeader>
      <ArtifactBody>
        <p className="text-muted-foreground font-mono text-[0.72rem] tracking-[0.06em] uppercase" aria-live="polite" data-testid="flashcard-position">
          Card {(index + 1).toLocaleString("en")} of {spec.cards.length.toLocaleString("en")}
          {flipped ? " · answer" : " · question"}
        </p>
        <button
          type="button"
          className="group focus-visible:ring-ring/50 block w-full rounded-xl text-left outline-none [perspective:1200px] focus-visible:ring-[3px]"
          aria-pressed={flipped}
          aria-label={flipped ? "Show the question" : "Show the answer"}
          onClick={() => setFlipped((f) => !f)}
          data-testid="flashcard"
        >
          <div
            className={cn(
              "relative grid min-h-36 transition-transform duration-300 ease-out [transform-style:preserve-3d] motion-reduce:transition-none",
              flipped && "[transform:rotateY(180deg)]",
            )}
          >
            <div
              className="bg-card border-border-strong col-start-1 row-start-1 flex items-center justify-center rounded-xl border px-5 py-6 text-center text-[1.0625rem] leading-snug [backface-visibility:hidden]"
              aria-hidden={flipped}
              data-testid="flashcard-front"
            >
              <MathText text={card.front} mode="math" />
            </div>
            <div
              className="bg-sunken border-border-strong col-start-1 row-start-1 flex items-center justify-center rounded-xl border px-5 py-6 text-center leading-normal [backface-visibility:hidden] [transform:rotateY(180deg)]"
              aria-hidden={!flipped}
              data-testid="flashcard-back"
            >
              <MathText text={card.back} mode="math" />
            </div>
          </div>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous card">
            <ChevronLeft aria-hidden /> Previous
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setFlipped((f) => !f)}>
            <RotateCcw aria-hidden /> {flipped ? "Show question" : "Flip"}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => go(index + 1)} disabled={index === last} aria-label="Next card" className="ml-auto">
            Next <ChevronRight aria-hidden />
          </Button>
        </div>
        {flipped && (
          <div className="flex flex-col gap-2 border-t pt-3" role="group" aria-label="How well did you recall it?">
            <p className="text-muted-foreground text-[0.8125rem]">How well did you recall it? Your rating only sets when this card comes back.</p>
            <div className="flex flex-wrap gap-2">
              {RATINGS.map((rating) => (
                <Button key={rating} type="button" variant="outline" size="sm" disabled={busy || replyInProgress} onClick={() => void rate(rating)} data-rating={rating}>
                  {busy && <Spinner aria-hidden="true" />}
                  {RATING_LABEL[rating]}
                </Button>
              ))}
            </div>
          </div>
        )}
        {schedule && (
          <p className="text-muted-foreground text-[0.8125rem]" data-testid="flashcard-schedule">
            Rated {RATING_LABEL[schedule.rating]} · {nextReviewText(schedule)}
          </p>
        )}
        {error && <p className="text-destructive text-sm">{error}</p>}
      </ArtifactBody>
    </ArtifactCard>
  );
}
