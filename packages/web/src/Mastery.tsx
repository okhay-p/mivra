import type { ConceptMastery, MasteryRecord, MasteryStatus, MasterySummary } from "@mivra/protocol";
import { CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleHelp, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EYEBROW } from "./paper.js";

/**
 * The learner's mastery record (Phase 1A), as the memory panel, a course's syllabus and the concept graph show it.
 * Grading colours only: success for strengths, destructive for focus areas, muted for the rest (ADR-008). Each status
 * has its own icon too, so colour is never the only cue.
 */

export const MASTERY_LABEL: Record<MasteryStatus, string> = {
  strength: "Strength",
  focus: "Focus area",
  practicing: "Practicing",
  unsure: "Unsure",
  not_started: "Not started",
};

export const MASTERY_ICON: Record<MasteryStatus, LucideIcon> = {
  strength: CircleCheck,
  focus: CircleAlert,
  practicing: CircleDot,
  unsure: CircleHelp,
  not_started: CircleDashed,
};

const BADGE_CLASS: Record<MasteryStatus, string> = {
  strength: "border-success/40 bg-success/10 text-success",
  focus: "border-destructive/40 bg-destructive/10 text-destructive",
  practicing: "border-border-strong text-muted-foreground",
  unsure: "border-border-strong text-muted-foreground border-dashed",
  not_started: "border-border text-muted-foreground border-dashed",
};

/** Fill and stroke classes for a status's mark on the concept graph. */
export const MASTERY_MARK_CLASS: Record<MasteryStatus, string> = {
  strength: "fill-success stroke-card",
  focus: "fill-destructive stroke-card",
  practicing: "fill-muted-foreground stroke-card",
  unsure: "fill-card stroke-muted-foreground",
  not_started: "fill-card stroke-muted-foreground",
};

export function MasteryBadge({ status, className }: { status: MasteryStatus; className?: string }) {
  const Icon = MASTERY_ICON[status];
  return (
    <Badge variant="outline" className={cn(BADGE_CLASS[status], className)} data-mastery={status}>
      <Icon aria-hidden="true" />
      {MASTERY_LABEL[status]}
    </Badge>
  );
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** What a concept's status rests on, in words: the grader's verdicts, reviews and "Not sure" answers apart. */
export function evidenceText(m: MasterySummary): string {
  const graded = m.correct + m.incorrect;
  const parts: string[] = [];
  if (graded > 0) parts.push(`${m.correct.toLocaleString("en")} of ${plural(graded, "answer")} right`);
  if (m.modelJudged > 0) parts.push(`${m.modelApproved.toLocaleString("en")} of ${plural(m.modelJudged, "code review")} approved`);
  if (m.unsure > 0) parts.push(`${m.unsure.toLocaleString("en")} not sure`);
  return parts.join(" · ") || "Not answered yet";
}

/** The evidence behind a whole record, in one line. */
export function recordEvidenceText(record: MasteryRecord): string {
  const { graded, modelJudged, unsure, recent, recentDays } = record.evidence;
  const parts = [plural(graded, "graded answer")];
  if (modelJudged > 0) parts.push(plural(modelJudged, "code review"));
  if (unsure > 0) parts.push(`${unsure.toLocaleString("en")} not sure`);
  parts.push(`${recent.toLocaleString("en")} in the last ${recentDays} days`);
  return parts.join(" · ");
}

type Group = { key: Exclude<keyof MasteryRecord, "scope" | "courseId" | "evidence" | "truncated">; title: string; hint: string };

const GROUPS: Record<Group["key"], Group> = {
  strengths: { key: "strengths", title: "Strengths", hint: "Mostly right, more than once, recently." },
  focus: { key: "focus", title: "Focus areas", hint: "The latest answer was wrong, or most were." },
  practicing: { key: "practicing", title: "Practicing", hint: "Answered, but not enough yet to call it." },
  unsure: { key: "unsure", title: "Unsure", hint: "You said “Not sure” last time." },
  notStarted: { key: "notStarted", title: "Not started", hint: "In the syllabus, not answered on yet." },
};

/** How many concepts a group lists before "Show all". */
const SHOWN = 8;

/** The record's groups, in the order given, each listing its concepts with the evidence behind them. Empty groups are left out. */
export function MasteryGroups({ record, order, label }: { record: MasteryRecord; order: Group["key"][]; label: string }) {
  const groups = order.map((key) => GROUPS[key]).filter((g) => record[g.key].length > 0);
  return (
    <div className="flex flex-col gap-4" role="group" aria-label={label} data-testid="mastery-groups">
      {groups.map((g) => (
        <MasteryGroup key={g.key} group={g} concepts={record[g.key]} />
      ))}
      {record.truncated && <p className="text-muted-foreground text-[0.8125rem]">Your oldest answers aren't counted here: the history is longer than Mivra reads at once.</p>}
    </div>
  );
}

function MasteryGroup({ group, concepts }: { group: Group; concepts: ConceptMastery[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? concepts : concepts.slice(0, SHOWN);
  const id = `mastery-${group.key}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5" data-testid={`mastery-${group.key}`}>
      <div className="flex items-baseline gap-2">
        <h3 id={id} className={EYEBROW}>
          {group.title} <span className="tabular-nums">({concepts.length.toLocaleString("en")})</span>
        </h3>
        <span className="text-muted-foreground truncate text-[0.75rem]">{group.hint}</span>
      </div>
      <ul className="flex flex-col">
        {shown.map((c) => (
          <li key={c.concept} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t py-1.5 text-[0.9rem] leading-snug first:border-t-0">
            <MasteryBadge status={c.status} className="shrink-0" />
            <span className="min-w-0 wrap-anywhere">{c.concept}</span>
            <span className="text-muted-foreground ml-auto text-[0.8125rem]">
              {c.status === "not_started" && c.topics?.length ? `In ${c.topics.join(", ")}` : evidenceText(c)}
              {c.lastSeen && <span className="font-mono text-[0.72rem]"> · {c.lastSeen}</span>}
            </span>
          </li>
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

/** Whether a record has anything to show. */
export const hasMastery = (r: MasteryRecord) => r.strengths.length + r.focus.length + r.practicing.length + r.unsure.length + r.notStarted.length > 0;
