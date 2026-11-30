import type { ConceptMastery, CourseSummaryView, MasteryRecord, MasteryStatus } from "@mivra/protocol";
import { CircleCheck, CircleHelp, Code } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { getCourseMastery } from "./api.js";
import { MASTERY_ICON, hasMastery, plural, recordEvidenceText } from "./Mastery.js";
import { EYEBROW } from "./paper.js";
import { PeekRow } from "./PeekRow.js";
import { RelativeTime, fullDate } from "./RelativeTime.js";

/**
 * The mastery record chapter of the Memory screen (issue #164): graded evidence only, kept apart from the tutor's
 * notes (ADR-009). Grading tokens only, never amber (ADR-008): success for strengths, destructive for focus areas,
 * muted for the rest, and each status keeps its icon so colour is never the only cue.
 */

type GroupKey = "focus" | "strengths" | "practicing" | "unsure" | "notStarted";
const GROUPS: { key: GroupKey; status: MasteryStatus; title: string; hint: string }[] = [
  { key: "focus", status: "focus", title: "Focus areas", hint: "The latest answer was wrong, or most were." },
  { key: "strengths", status: "strength", title: "Strengths", hint: "Mostly right, more than once, recently." },
  { key: "practicing", status: "practicing", title: "Practicing", hint: "Answered, but not enough yet to call it." },
  { key: "unsure", status: "unsure", title: "Unsure", hint: "You said “Not sure” last time." },
  { key: "notStarted", status: "not_started", title: "Not started", hint: "In the syllabus, not answered on yet." },
];

const ICON_CLASS: Record<MasteryStatus, string> = {
  strength: "text-success",
  focus: "text-destructive",
  practicing: "text-muted-foreground",
  unsure: "text-muted-foreground",
  not_started: "text-muted-foreground",
};

/** Distribution bar segments, strictly grading tokens. */
const BAR: { key: GroupKey; label: string; className: string }[] = [
  { key: "strengths", label: "Strengths", className: "bg-success" },
  { key: "practicing", label: "Practicing", className: "bg-muted-foreground/60" },
  { key: "unsure", label: "Unsure", className: "bg-muted-foreground/25" },
  { key: "focus", label: "Focus areas", className: "bg-destructive" },
];

/** Concepts in a record, across its groups. */
export const masteryCount = (r: MasteryRecord) => r.strengths.length + r.focus.length + r.practicing.length + r.unsure.length + r.notStarted.length;

/** How many concepts a group lists before "Show all". */
const SHOWN = 8;

export function MasteryChapter({ record: globalRecord, courses, courseOf }: { record: MasteryRecord; courses?: CourseSummaryView[]; courseOf?: (concept: string) => string | undefined }) {
  const selectId = useId();
  const choices = courses?.filter((c) => c.status !== "interviewing") ?? [];
  const [courseId, setCourseId] = useState("");
  const [courseRecord, setCourseRecord] = useState<MasteryRecord>();
  const [courseError, setCourseError] = useState<string>();
  useEffect(() => {
    setCourseRecord(undefined);
    setCourseError(undefined);
    if (!courseId) return;
    let stale = false;
    void getCourseMastery(courseId).then((result) => {
      if (stale) return;
      if (result.ok) setCourseRecord(result.value);
      else setCourseError(result.error);
    });
    return () => {
      stale = true;
    };
  }, [courseId]);
  const course = choices.find((c) => c.id === courseId);
  const record = courseId ? courseRecord : globalRecord;

  return (
    <div className="flex flex-col gap-6" data-testid="learner-record">
      <section aria-label="Graded evidence" className="bg-card shadow-paper flex flex-col gap-4 rounded-xl border p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <p className={EYEBROW}>Graded evidence</p>
            <p className="text-sm">{record ? `From your graded answers: ${recordEvidenceText(record)}.` : `Loading ${course?.title ?? "the course"}…`}</p>
          </div>
          {choices.length > 0 && (
            <div className="flex items-center gap-2 text-[0.8125rem]">
              <label htmlFor={selectId} className="text-muted-foreground">
                Course
              </label>
              <select
                id={selectId}
                value={courseId}
                onChange={(e) => setCourseId(e.target.value)}
                className="bg-card border-border-strong focus-visible:ring-ring/50 h-8 max-w-[14rem] min-w-0 truncate rounded-md border px-2 outline-none focus-visible:ring-[3px]"
              >
                <option value="">All courses</option>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {record && <DistributionBar record={record} />}
      </section>
      {courseError && <p className="text-destructive text-sm">Couldn't load that course's record: {courseError}</p>}
      {courseId && !record && !courseError && (
        <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status">
          <Spinner aria-hidden="true" /> Loading the course's record…
        </p>
      )}
      {record && !hasMastery(record) && <p className="text-muted-foreground text-sm">Nothing graded here yet.</p>}
      {record && (
        <div className="flex flex-col gap-6" role="group" aria-label="Your record by concept" data-testid="mastery-groups">
          {GROUPS.filter((g) => record[g.key].length > 0).map((g) => (
            <MasteryGroup key={g.key} group={g} concepts={record[g.key]} courseOf={(concept) => course?.title ?? courseOf?.(concept)} />
          ))}
          {record.truncated && <p className="text-muted-foreground text-[0.8125rem]">Your oldest answers aren't counted here: the history is longer than Mivra reads at once.</p>}
        </div>
      )}
    </div>
  );
}

function DistributionBar({ record }: { record: MasteryRecord }) {
  const segments = BAR.map((b) => ({ ...b, count: record[b.key].length }));
  const total = segments.reduce((n, s) => n + s.count, 0);
  if (total === 0) return null;
  const summary = segments.map((s) => `${s.label} ${s.count.toLocaleString("en")}`).join(", ");
  return (
    <div className="flex flex-col gap-2">
      <div className="bg-sunken flex h-2.5 w-full overflow-hidden rounded-full" role="img" aria-label={`Mastery distribution: ${summary}`} data-testid="mastery-distribution">
        {segments
          .filter((s) => s.count > 0)
          .map((s) => (
            <span key={s.key} className={cn("h-full", s.className)} style={{ width: `${(s.count / total) * 100}%` }} data-segment={s.key} />
          ))}
      </div>
      <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem]" aria-hidden="true">
        {segments.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className={cn("size-2 rounded-full", s.className)} />
            {s.label} <span className="font-mono tabular-nums">{s.count.toLocaleString("en")}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MasteryGroup({ group, concepts, courseOf }: { group: (typeof GROUPS)[number]; concepts: ConceptMastery[]; courseOf: (concept: string) => string | undefined }) {
  const [all, setAll] = useState(false);
  const shown = all ? concepts : concepts.slice(0, SHOWN);
  const id = `mastery-${group.key}`;
  const Icon = MASTERY_ICON[group.status];
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2" data-testid={`mastery-${group.key}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 id={id} className="flex items-center gap-1.5 text-[0.95rem] font-medium" data-mastery={group.status}>
          <Icon aria-hidden="true" className={cn("size-4 shrink-0 self-center", ICON_CLASS[group.status])} />
          {group.title}
          <span className="bg-sunken text-muted-foreground rounded-full border px-1.5 font-mono text-[0.6875rem] tabular-nums">{concepts.length.toLocaleString("en")}</span>
        </h3>
        <span className="text-muted-foreground text-[0.75rem]">{group.hint}</span>
      </div>
      <ul className="bg-card flex flex-col rounded-lg border px-2">
        {shown.map((c) => (
          <ConceptRow key={c.concept} concept={c} course={courseOf(c.concept)} />
        ))}
      </ul>
      {concepts.length > SHOWN && (
        <Button type="button" variant="link" size="sm" className="text-muted-foreground h-auto self-start p-0" onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all ${concepts.length.toLocaleString("en")}`}
        </Button>
      )}
    </section>
  );
}

function ConceptRow({ concept: c, course }: { concept: ConceptMastery; course?: string }) {
  const graded = c.correct + c.incorrect;
  return (
    <PeekRow
      data-concept={c.concept}
      summary={
        <>
          <span className="min-w-0 flex-1 truncate">{c.concept}</span>
          <MasteryPips concept={c} />
          {c.lastSeen ? <RelativeTime value={c.lastSeen} className="hidden shrink-0 sm:inline" /> : null}
        </>
      }
    >
      {c.status === "not_started" && c.topics?.length ? <p>In {c.topics.join(", ")}</p> : null}
      {c.status !== "not_started" && (
        <ul className="flex flex-col gap-1">
          {graded > 0 && (
            <li className="flex items-center gap-1.5">
              <CircleCheck aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
              <span className="font-mono tabular-nums">
                {c.correct.toLocaleString("en")}/{graded.toLocaleString("en")}
              </span>{" "}
              {graded === 1 ? "answer" : "answers"} right
            </li>
          )}
          {c.modelJudged > 0 && (
            <li className="flex items-center gap-1.5">
              <Code aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
              <span className="font-mono tabular-nums">
                {c.modelApproved.toLocaleString("en")}/{c.modelJudged.toLocaleString("en")}
              </span>{" "}
              {c.modelJudged === 1 ? "code review" : "code reviews"} approved
            </li>
          )}
          {c.unsure > 0 && (
            <li className="flex items-center gap-1.5">
              <CircleHelp aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
              <span className="font-mono tabular-nums">{c.unsure.toLocaleString("en")}</span> marked not sure
            </li>
          )}
        </ul>
      )}
      {course && <p className={EYEBROW}>{course}</p>}
      {c.lastSeen && (
        <p className="text-muted-foreground">
          Last answered <time dateTime={c.lastSeen}>{fullDate(c.lastSeen)}</time>
        </p>
      )}
    </PeekRow>
  );
}

/**
 * Five pips for a concept's scored answers: success for right, destructive for wrong, muted where there's no answer
 * yet, and hollow dashed when nothing was scored (only "Not sure", or not started).
 */
export function MasteryPips({ concept: c }: { concept: ConceptMastery }) {
  const total = c.correct + c.incorrect + c.modelJudged;
  const right = c.correct + c.modelApproved;
  const label =
    total === 0 ? (c.unsure > 0 ? `No scored answers yet; ${plural(c.unsure, "Not sure answer")}` : "No scored answers yet") : `${right.toLocaleString("en")} of ${plural(total, "scored answer")} right`;
  const filled = Math.min(5, total);
  let good = total === 0 ? 0 : Math.round((right / total) * filled);
  if (right > 0 && good === 0) good = 1;
  if (right < total && good === filled) good = filled - 1;
  const pips = Array.from({ length: 5 }, (_, i) => (total === 0 ? "hollow" : i < good ? "right" : i < filled ? "wrong" : "empty"));
  return (
    <span role="img" aria-label={label} title={label} className="flex shrink-0 items-center gap-1" data-testid="mastery-pips">
      {pips.map((p, i) => (
        <span
          key={i}
          data-pip={p}
          className={cn(
            "size-2 rounded-full",
            p === "right" && "bg-success",
            p === "wrong" && "bg-destructive",
            p === "empty" && "bg-muted-foreground/25",
            p === "hollow" && "border-muted-foreground border border-dashed",
          )}
        />
      ))}
    </span>
  );
}
