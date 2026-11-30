import { MAX_REVIEW_CONCEPTS, type DueReason, type DueReviewItem, type DueReviewQueue, type PrerequisiteRecommendation, type PrerequisiteStatus } from "@mivra/protocol";
import { ArrowRight, CircleAlert, CircleDashed, CircleHelp, History, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { startDrill, startReview, type Session } from "./api.js";
import { EYEBROW, SEGMENTED, segment } from "./paper.js";
import { PeekRow } from "./PeekRow.js";
import { RelativeTime, fullDate } from "./RelativeTime.js";

/**
 * The review queue chapter of the Memory screen (Phase 2A, issue #164): concepts whose graded answers say it is time
 * for a fresh check, a button that starts a review session on the first of them, and Phase 3C "What next" drills.
 * Grading colours only, as on the mastery record: destructive for a miss, muted for the rest, each with its own icon
 * so colour is never the only cue. Amber is kept for the Start review action (ADR-008).
 */

export const REASON_LABEL: Record<DueReason, string> = { missed: "Missed", unsure: "Unsure", retention: "Keep fresh" };

export const REASON_ICON: Record<DueReason, LucideIcon> = { missed: CircleAlert, unsure: CircleHelp, retention: History };

const REASON_ICON_CLASS: Record<DueReason, string> = {
  missed: "text-destructive",
  unsure: "text-muted-foreground",
  retention: "text-muted-foreground",
};

/** The short tag a queue row carries: "Missed", "Unsure", "Due today" or "4d overdue". */
export function dueText(item: DueReviewItem): string {
  if (item.reason !== "retention") return REASON_LABEL[item.reason];
  if (item.overdueDays === 0) return "Due today";
  return `${item.overdueDays.toLocaleString("en")}d overdue`;
}

/** Why an item is due, in a full sentence, for its peek. */
export function dueDescription(item: DueReviewItem): string {
  if (item.reason === "missed") return "Your last answer was wrong, so it's back for a fresh check.";
  if (item.reason === "unsure") return "You said “Not sure” last time, so it's back for a fresh check.";
  const streak = `${item.streak.toLocaleString("en")} right in a row`;
  const when = item.overdueDays === 0 ? "due today" : `due ${item.overdueDays.toLocaleString("en")} day${item.overdueDays === 1 ? "" : "s"} ago`;
  return `${streak}; a check to keep it fresh came ${when}.`;
}

const PREREQUISITE_TEXT: Record<PrerequisiteStatus, string> = { focus: "weak", unsure: "unsure", not_started: "not practised yet" };
const PREREQUISITE_HINT: Record<PrerequisiteStatus, string> = { focus: "Weak", unsure: "Unsure", not_started: "Not practised" };
const PREREQUISITE_ICON: Record<PrerequisiteStatus, LucideIcon> = { focus: CircleAlert, unsure: CircleHelp, not_started: CircleDashed };

/** A recommendation in words: "Missed X; prerequisite Y is weak". */
export function recommendationText(r: PrerequisiteRecommendation): string {
  return `Missed ${r.concept}; prerequisite ${r.prerequisite} is ${PREREQUISITE_TEXT[r.prerequisiteStatus]}`;
}

const recommendationId = (r: PrerequisiteRecommendation) => `${r.prerequisite}\u0000${r.concept}`;

/** Runs `run` once at a time, and drops its result if the component has gone. */
function useStarter(onStart: (session: Session, message: string) => void) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = async (id: string, run: () => Promise<{ ok: true; value: { session: Session; message: string } } | { ok: false; error: string }>) => {
    if (busy) return;
    setBusy(id);
    setError(undefined);
    const result = await run();
    if (!mounted.current) return;
    setBusy(undefined);
    if (result.ok) onStart(result.value.session, result.value.message);
    else setError(result.error);
  };
  return { busy, error, start };
}

/** How many queued concepts the list shows. */
const SHOWN = 8;

type QueueFilter = "all" | DueReason;
const QUEUE_FILTERS: { value: QueueFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "missed", label: "Missed" },
  { value: "unsure", label: "Unsure" },
  { value: "retention", label: "Keep fresh" },
];

export function ReviewQueue({
  queue,
  onStart,
  evidence,
}: {
  queue: DueReviewQueue;
  onStart: (session: Session, message: string) => void;
  /** The graded evidence behind a concept, in words, for its peek. */
  evidence?: (concept: string) => string | undefined;
}) {
  const { busy, error, start } = useStarter(onStart);
  const [filter, setFilter] = useState<QueueFilter>("all");
  const recommendations = queue.recommendations ?? [];
  const drill = (r: PrerequisiteRecommendation) => void start(recommendationId(r), () => startDrill(r.prerequisite, r.concept));
  const review = (concepts: string[], id: string) => void start(id, () => startReview(concepts));

  const matching = filter === "all" ? queue.items : queue.items.filter((i) => i.reason === filter);
  const shown = matching.slice(0, SHOWN);
  const overflow = filter === "all" ? Math.max(0, queue.total - shown.length) : Math.max(0, matching.length - shown.length);
  const covered = queue.total === 1 ? "this concept" : queue.total <= MAX_REVIEW_CONCEPTS ? `these ${queue.total}` : `the first ${MAX_REVIEW_CONCEPTS}`;

  return (
    <div className="flex flex-col gap-6" data-testid="due-review">
      <section aria-labelledby="review-hero" className="bg-card shadow-paper flex flex-col gap-3 rounded-xl border p-5 sm:p-6">
        <p className={EYEBROW}>
          Spaced review{queue.total > 0 && <> · <span className="tabular-nums">{queue.total.toLocaleString("en")}</span> due</>}
        </p>
        <h3 id="review-hero" className="font-heading text-[1.35rem] leading-tight font-medium tracking-[-0.015em] text-balance">
          {queue.total === 0 ? "You're all caught up" : queue.total === 1 ? "One concept is ready for a fresh check" : `${queue.total.toLocaleString("en")} concepts are ready for a fresh check`}
        </h3>
        <p className="text-muted-foreground text-sm">
          {queue.total === 0
            ? "Nothing is due right now. Concepts come back here when an answer was wrong or unsure, or when it's time to check one stuck."
            : `A short session of fresh checks on ${covered}. One right answer clears an item.`}
        </p>
        {queue.total > 0 && (
          <Button type="button" className="self-start" disabled={Boolean(busy)} onClick={() => review(queue.items.slice(0, MAX_REVIEW_CONCEPTS).map((i) => i.concept), "batch")}>
            {busy === "batch" && <Spinner aria-hidden="true" />}
            Start review
            <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </section>

      {recommendations.length > 0 && (
        <section aria-labelledby="review-next" className="flex flex-col gap-2.5" data-testid="prerequisite-recommendations">
          <h3 id="review-next" className={EYEBROW}>What next</h3>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Prerequisites to drill first">
            {recommendations.map((r) => {
              const id = recommendationId(r);
              const Icon = PREREQUISITE_ICON[r.prerequisiteStatus];
              return (
                <li key={id} className="bg-card flex min-w-0 flex-col gap-3 rounded-lg border p-4" data-testid="prerequisite-recommendation">
                  <span className="sr-only">{recommendationText(r)}</span>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[0.875rem]" aria-hidden="true">
                    <span className="bg-sunken flex min-w-0 items-center gap-1.5 rounded-md border border-dashed px-2 py-1">
                      <Icon className={cn("size-3.5 shrink-0", r.prerequisiteStatus === "focus" ? "text-destructive" : "text-muted-foreground")} />
                      <span className="min-w-0 truncate">{r.prerequisite}</span>
                    </span>
                    <ArrowRight className="text-muted-foreground size-3.5 shrink-0" />
                    <span className="bg-sunken flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-1">
                      <CircleAlert className="text-destructive size-3.5 shrink-0" />
                      <span className="min-w-0 truncate">{r.concept}</span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground text-[0.8125rem]" aria-hidden="true">
                      {PREREQUISITE_HINT[r.prerequisiteStatus]} prerequisite · missed concept
                    </span>
                    <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={Boolean(busy)} onClick={() => drill(r)} aria-label={`Drill prerequisite ${r.prerequisite}`}>
                      {busy === id && <Spinner aria-hidden="true" />}
                      Drill first
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {queue.items.length > 0 && (
        <section aria-labelledby="review-queue" className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="review-queue" className={EYEBROW}>Queue</h3>
            <div className={SEGMENTED} role="group" aria-label="Show due concepts">
              {QUEUE_FILTERS.map(({ value, label }) => (
                <Button key={value} type="button" size="sm" variant="ghost" className={segment(filter === value)} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                  {label}
                </Button>
              ))}
            </div>
          </div>
          {shown.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nothing {QUEUE_FILTERS.find((f) => f.value === filter)?.label.toLowerCase()} in this queue.</p>
          ) : (
            <ul className="bg-card flex flex-col rounded-lg border px-2" aria-label="Concepts due for review">
              {shown.map((item) => (
                <QueueRow
                  key={item.concept}
                  item={item}
                  evidence={evidence?.(item.concept)}
                  recommendation={recommendations.find((r) => r.concept === item.concept)}
                  busy={busy}
                  onReview={() => review([item.concept], `review\u0000${item.concept}`)}
                  onDrill={drill}
                />
              ))}
            </ul>
          )}
          {overflow > 0 && (
            <p className="text-muted-foreground text-[0.8125rem]">And {overflow.toLocaleString("en")} more queued for later sessions.</p>
          )}
        </section>
      )}
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function QueueRow({
  item,
  evidence,
  recommendation,
  busy,
  onReview,
  onDrill,
}: {
  item: DueReviewItem;
  evidence?: string;
  recommendation?: PrerequisiteRecommendation;
  busy?: string;
  onReview: () => void;
  onDrill: (r: PrerequisiteRecommendation) => void;
}) {
  const Icon = REASON_ICON[item.reason];
  return (
    <PeekRow
      data-reason={item.reason}
      summary={
        <>
          <Icon aria-hidden="true" className={cn("size-4 shrink-0", REASON_ICON_CLASS[item.reason], item.reason === "unsure" && "[&_circle]:[stroke-dasharray:3_2]")} />
          <span className="min-w-0 flex-1 truncate">{item.concept}</span>
          <span className={cn("shrink-0 text-[0.8125rem]", item.reason === "missed" ? "text-destructive" : "text-muted-foreground")}>{dueText(item)}</span>
          <RelativeTime value={item.lastAttemptAt} className="hidden shrink-0 sm:inline" />
        </>
      }
    >
      {item.course && <p className={EYEBROW}>{item.course.title}</p>}
      <p>{dueDescription(item)}</p>
      {evidence && <p className="text-muted-foreground">Graded evidence: {evidence}</p>}
      <p className="text-muted-foreground">
        Last answered <time dateTime={item.lastAttemptAt}>{fullDate(item.lastAttemptAt)}</time>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={onReview}>
          {busy === `review\u0000${item.concept}` && <Spinner aria-hidden="true" />}
          Review this concept
        </Button>
        {recommendation && (
          <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => onDrill(recommendation)}>
            Drill {recommendation.prerequisite}
          </Button>
        )}
      </div>
    </PeekRow>
  );
}
