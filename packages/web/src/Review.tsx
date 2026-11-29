import { MAX_REVIEW_CONCEPTS, type DueReason, type DueReviewItem, type DueReviewQueue, type PrerequisiteRecommendation, type PrerequisiteStatus } from "@mivra/protocol";
import { ArrowRight, CircleAlert, CircleHelp, History, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { getDueReviews, startDrill, startReview, type Session } from "./api.js";
import { EYEBROW } from "./paper.js";

/**
 * The "Due for review" list (Phase 2A): concepts whose graded answers say it is time for a fresh check, and a button
 * that starts a review session on the first of them. Grading colours only, as on the mastery record: destructive for
 * a miss, muted for the rest, each with its own icon so colour is never the only cue.
 */

export const REASON_LABEL: Record<DueReason, string> = { missed: "Missed", unsure: "Unsure", retention: "Keep fresh" };

const REASON_ICON: Record<DueReason, LucideIcon> = { missed: CircleAlert, unsure: CircleHelp, retention: History };

const REASON_CLASS: Record<DueReason, string> = {
  missed: "border-destructive/40 bg-destructive/10 text-destructive",
  unsure: "border-border-strong text-muted-foreground border-dashed",
  retention: "border-border-strong text-muted-foreground",
};

export function ReasonBadge({ reason, className }: { reason: DueReason; className?: string }) {
  const Icon = REASON_ICON[reason];
  return (
    <Badge variant="outline" className={cn(REASON_CLASS[reason], className)} data-reason={reason}>
      <Icon aria-hidden="true" />
      {REASON_LABEL[reason]}
    </Badge>
  );
}

/** When an item fell due, in words. */
export function dueText(item: DueReviewItem): string {
  if (item.reason !== "retention") return item.reason === "missed" ? "Wrong last time" : "Not sure last time";
  if (item.overdueDays === 0) return "Due today";
  return `Due ${item.overdueDays.toLocaleString("en")} day${item.overdueDays === 1 ? "" : "s"} ago`;
}

const PREREQUISITE_TEXT: Record<PrerequisiteStatus, string> = { focus: "weak", unsure: "unsure", not_started: "not practised yet" };

/** A recommendation in words: "Missed X; prerequisite Y is weak". */
export function recommendationText(r: PrerequisiteRecommendation): string {
  return `Missed ${r.concept}; prerequisite ${r.prerequisite} is ${PREREQUISITE_TEXT[r.prerequisiteStatus]}`;
}

/**
 * Phase 3C "What next": weak prerequisites of the learner's focus areas, each with a one-click drill that checks the
 * prerequisite first, then the concept that depends on it.
 */
export function PrerequisiteRecommendations({ recommendations, onStart }: { recommendations: PrerequisiteRecommendation[]; onStart: (session: Session, message: string) => void }) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const drill = async (r: PrerequisiteRecommendation) => {
    if (busy) return;
    const id = `${r.prerequisite}\u0000${r.concept}`;
    setBusy(id);
    setError(undefined);
    const result = await startDrill(r.prerequisite, r.concept);
    if (!mounted.current) return;
    setBusy(undefined);
    if (result.ok) onStart(result.value.session, result.value.message);
    else setError(result.error);
  };

  return (
    <div className="flex flex-col gap-2" data-testid="prerequisite-recommendations">
      <h3 className={EYEBROW}>What next</h3>
      <ul className="flex flex-col gap-2" aria-label="Prerequisites to drill first">
        {recommendations.map((r) => {
          const id = `${r.prerequisite}\u0000${r.concept}`;
          return (
            <li key={id} className="bg-sunken flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg px-3 py-2 text-[0.9rem] leading-snug" data-testid="prerequisite-recommendation">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="wrap-anywhere">{recommendationText(r)}</span>
                <span className="text-muted-foreground flex items-center gap-1 text-[0.8125rem] wrap-anywhere">
                  Drill {r.prerequisite} first <ArrowRight className="size-3.5 shrink-0" aria-label="then" /> {r.concept}
                </span>
              </div>
              <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={Boolean(busy)} onClick={() => void drill(r)} aria-label={`Drill prerequisite ${r.prerequisite}`}>
                {busy === id && <Spinner aria-hidden="true" />}
                Drill prerequisite
              </Button>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-destructive text-sm">{error}</p>}
    </div>
  );
}

/** How many due concepts the list shows. */
const SHOWN = 8;

export function DueReview({ onStart }: { onStart: (session: Session, message: string) => void }) {
  const [queue, setQueue] = useState<DueReviewQueue>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void getDueReviews().then((result) => {
      if (!mounted.current) return;
      if (result.ok) setQueue(result.value);
      else setError(result.error);
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  const start = async () => {
    if (!queue || busy) return;
    setBusy(true);
    setError(undefined);
    const result = await startReview(queue.items.slice(0, MAX_REVIEW_CONCEPTS).map((i) => i.concept));
    if (!mounted.current) return;
    setBusy(false);
    if (result.ok) onStart(result.value.session, result.value.message);
    else setError(result.error);
  };

  if (!queue) return error ? <p className="text-destructive text-sm">Couldn't load your reviews: {error}</p> : null;
  const covered = queue.total === 1 ? "this concept" : queue.total <= MAX_REVIEW_CONCEPTS ? `these ${queue.total}` : `the first ${MAX_REVIEW_CONCEPTS}`;
  return (
    <section aria-labelledby="memory-due" className="flex flex-col gap-3 border-b pb-5" data-testid="due-review">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="memory-due" className={EYEBROW}>
            Due for review {queue.total > 0 && <span className="tabular-nums">({queue.total.toLocaleString("en")})</span>}
          </h2>
          <p className="text-muted-foreground text-[0.8125rem]">
            {queue.total === 0
              ? "Nothing is due right now. Concepts come back here when an answer was wrong or unsure, or when it's time to check one stuck."
              : `A short session of fresh checks on ${covered}. A right answer takes a concept off the list.`}
          </p>
        </div>
        {queue.total > 0 && (
          <Button type="button" size="sm" className="shrink-0" disabled={busy} onClick={() => void start()}>
            {busy && <Spinner aria-hidden="true" />}
            Start review
          </Button>
        )}
      </div>
      {queue.items.length > 0 && (
        <ul className="flex flex-col" aria-label="Concepts due for review">
          {queue.items.slice(0, SHOWN).map((item) => (
            <li key={item.concept} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t py-1.5 text-[0.9rem] leading-snug first:border-t-0">
              <ReasonBadge reason={item.reason} className="shrink-0" />
              <span className="min-w-0 wrap-anywhere">{item.concept}</span>
              <span className="text-muted-foreground ml-auto text-[0.8125rem]">
                {item.course && <>{item.course.title} · </>}
                {dueText(item)}
                <span className="font-mono text-[0.72rem]"> · {item.lastAttemptAt.slice(0, 10)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {queue.recommendations && queue.recommendations.length > 0 && <PrerequisiteRecommendations recommendations={queue.recommendations} onStart={onStart} />}
      {queue.total > SHOWN && <p className="text-muted-foreground text-[0.8125rem]">And {(queue.total - SHOWN).toLocaleString("en")} more, for later sessions.</p>}
      {error && <p className="text-destructive text-sm">{error}</p>}
    </section>
  );
}
