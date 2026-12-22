import type { CourseSummaryView, DueReviewQueue, MasteryRecord, MemoryKind, MemoryView } from "@mivra/protocol";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Brain, CircleAlert, CircleCheck, FileText, MessageSquare, Search, Terminal } from "lucide-react";
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldLabel, FieldDescription, FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { deleteImportedMemories, deleteMemory, editMemory, getDueReviews, getMastery, listCourses, listMemories, type Session } from "./api.js";
import { ReviewQueue } from "./Review.js";
import { evidenceText, hasMastery } from "./Mastery.js";
import { MasteryChapter, masteryCount } from "./MemoryRecord.js";
import { CourseIcon } from "./CourseIcon.js";
import { ExportVault } from "./ExportVault.js";
import { RelativeTime } from "./RelativeTime.js";
import { EYEBROW, SEGMENTED, segment } from "./paper.js";

/**
 * The Memory screen (issue #164): a full main-pane dossier in four chapters. The graded record (the review queue and
 * mastery) stays apart from what Mivra has inferred about the learner, which they can check, correct or delete
 * (ADR-009), and their courses, which come from the courses themselves rather than from memories (issue #135).
 */

const KIND_LABEL: Record<MemoryKind, string> = { goal: "Goal", preference: "Preference", misconception: "Misconception", known: "Known" };
const CATEGORIES: { kind: MemoryKind; label: string }[] = [
  { kind: "goal", label: "Goals" },
  { kind: "preference", label: "Preferences" },
  { kind: "misconception", label: "Misconceptions" },
  { kind: "known", label: "Known" },
];

type Origin = "all" | "import" | "other";
const ORIGINS: { value: Origin; label: string }[] = [
  { value: "all", label: "All" },
  { value: "import", label: "From notes" },
  { value: "other", label: "From learning" },
];
const fromOrigin = (origin: Origin, memory: MemoryView) => origin === "all" || (origin === "import") === (memory.basis === "import");

const basisLabel = (memory: MemoryView) =>
  memory.basis === "import"
    ? memory.source
      ? `From your note ${memory.source.title}`
      : "From your notes"
    : memory.basis === "wrong_answer"
      ? "From a wrong answer"
      : memory.basis === "learner"
        ? "Marked as known"
        : memory.basis === "external"
          ? memory.authoredBy
            ? `From ${memory.authoredBy}`
            : "From CLI"
          : "From chat";
const BasisIcon = ({ memory }: { memory: MemoryView }) => {
  const Icon =
    memory.basis === "import"
      ? FileText
      : memory.basis === "wrong_answer"
        ? CircleAlert
        : memory.basis === "learner"
          ? CircleCheck
          : memory.basis === "external"
            ? Terminal
            : MessageSquare;
  return <Icon aria-hidden="true" className="size-3.5 shrink-0" />;
};

type Chapter = "review" | "mastery" | "notes" | "courses";

/** A value that loads on its own and may fail on its own. */
type Loaded<T> = { value?: T; error?: string };

export function MemoryPanel({
  onOpenCourse,
  onStartReview,
  onLeave,
  onDueTotal,
}: {
  onOpenCourse: (sessionId: string) => void;
  /** Opens a review or drill session just started here, which sends `message` to begin. */
  onStartReview?: (session: Session, message: string) => void;
  /** Leaves the screen, from the empty state. */
  onLeave?: () => void;
  /** The due count changed, for the badge beside Memory. */
  onDueTotal?: (total: number) => void;
}) {
  const [mastery, setMastery] = useState<Loaded<MasteryRecord>>({});
  const [memories, setMemories] = useState<Loaded<MemoryView[]>>({});
  const [courses, setCourses] = useState<Loaded<CourseSummaryView[]>>({});
  const [due, setDue] = useState<Loaded<DueReviewQueue>>({});
  const [picked, setPicked] = useState<Chapter>();
  const dueTotal = useRef(onDueTotal);
  dueTotal.current = onDueTotal;

  useEffect(() => {
    let stale = false;
    // Each part loads and fails apart, so a failed course list never hides memories the learner can correct.
    const load = () => {
      void getMastery().then((result) => !stale && setMastery(result.ok ? { value: result.value } : { error: result.error }));
      void listMemories().then((result) => !stale && setMemories((prev) => (result.ok ? { value: result.value } : { ...prev, error: result.error })));
      void listCourses().then((result) => !stale && setCourses(result.ok ? { value: result.value } : { error: result.error }));
      void getDueReviews().then((result) => {
        if (stale) return;
        setDue(result.ok ? { value: result.value } : { error: result.error });
        if (result.ok) dueTotal.current?.(result.value.total);
      });
    };
    load();
    // A check answered in another tab releases held memories.
    window.addEventListener("focus", load);
    return () => {
      stale = true;
      window.removeEventListener("focus", load);
    };
  }, []);

  const settled = [mastery, memories, courses, due].every((part) => part.value !== undefined || part.error !== undefined);
  const record = mastery.value && hasMastery(mastery.value) ? mastery.value : undefined;
  const empty = settled && !record && memories.value?.length === 0 && courses.value?.length === 0;

  const counts: Record<Chapter, number | undefined> = {
    review: due.value?.total,
    mastery: mastery.value ? masteryCount(mastery.value) : undefined,
    notes: memories.value?.length,
    courses: courses.value?.length,
  };
  // Open on what needs the learner: reviews due first, then their record, notes and courses.
  const auto: Chapter = (counts.review ?? 0) > 0 ? "review" : record ? "mastery" : (counts.notes ?? 0) > 0 ? "notes" : (counts.courses ?? 0) > 0 ? "courses" : "review";
  const chapter = picked ?? auto;

  const evidence = (concept: string) => {
    const r = mastery.value;
    const found = r && [...r.focus, ...r.strengths, ...r.practicing, ...r.unsure].find((c) => c.concept === concept);
    return found ? evidenceText(found) : undefined;
  };
  const courseOf = (concept: string) => due.value?.items.find((i) => i.concept === concept)?.course?.title;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="memory-screen">
      <div className="mx-auto flex w-full max-w-[840px] flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-2">
            <h2 className="font-heading text-[2rem] leading-tight font-medium tracking-[-0.02em]">Memory</h2>
            <p className="text-muted-foreground max-w-[34rem] text-[0.95rem] leading-relaxed">
              Your graded mastery record stays separate from what Mivra notes about you. Notes can be wrong — edit or delete anything here.
            </p>
          </div>
          {!empty && <ExportVault variant="header" />}
        </header>

        <div className="flex flex-col gap-1" aria-live="polite">
          {memories.error && <p className="text-destructive text-sm">{memories.error}</p>}
          {courses.error && <p className="text-destructive text-sm">Couldn't load your courses: {courses.error}</p>}
          {mastery.error && <p className="text-destructive text-sm">Couldn't load your record: {mastery.error}</p>}
          {due.error && <p className="text-destructive text-sm">Couldn't load your reviews: {due.error}</p>}
        </div>

        {!settled ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status">
            <Spinner aria-hidden="true" /> Loading your memory…
          </p>
        ) : empty ? (
          <Empty className="bg-sunken/50 border border-dashed p-6 md:p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Brain aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No memories yet</EmptyTitle>
              <EmptyDescription>Start a conversation or course. As you learn, Mivra can remember your goals, preferences and concepts to revisit.</EmptyDescription>
            </EmptyHeader>
            {onLeave && (
              <EmptyContent>
                <Button variant="outline" onClick={onLeave}>
                  Back to learning
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : (
          <Chapters chapter={chapter} counts={counts} onPick={setPicked}>
            {chapter === "review" &&
              (due.value ? (
                <ReviewQueue queue={due.value} onStart={(session, message) => onStartReview?.(session, message)} evidence={evidence} />
              ) : (
                <p className="text-muted-foreground text-sm">Your review queue isn't available right now.</p>
              ))}
            {chapter === "mastery" &&
              (mastery.value ? (
                record ? (
                  <MasteryChapter record={mastery.value} courses={courses.value} courseOf={courseOf} />
                ) : (
                  <p className="text-muted-foreground text-sm">No graded answers yet. Your record fills in as you answer checks.</p>
                )
              ) : (
                <p className="text-muted-foreground text-sm">Your record isn't available right now.</p>
              ))}
            {chapter === "notes" &&
              (memories.value ? (
                <TutorNotes memories={memories.value} onChange={(update) => setMemories((prev) => ({ ...prev, value: prev.value && update(prev.value) }))} />
              ) : (
                <p className="text-muted-foreground text-sm">Your notes aren't available right now.</p>
              ))}
            {chapter === "courses" &&
              (courses.value ? <Courses courses={courses.value} onOpen={onOpenCourse} /> : <p className="text-muted-foreground text-sm">Your courses aren't available right now.</p>)}
          </Chapters>
        )}
      </div>
    </div>
  );
}

const CHAPTERS: { value: Chapter; label: string }[] = [
  { value: "review", label: "Review queue" },
  { value: "mastery", label: "Mastery record" },
  { value: "notes", label: "Tutor notes" },
  { value: "courses", label: "Courses" },
];

function Chapters({ chapter, counts, onPick, children }: { chapter: Chapter; counts: Record<Chapter, number | undefined>; onPick: (chapter: Chapter) => void; children: ReactNode }) {
  const base = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const index = CHAPTERS.findIndex((c) => c.value === chapter);
    const next = e.key === "ArrowRight" ? index + 1 : e.key === "ArrowLeft" ? index - 1 : e.key === "Home" ? 0 : e.key === "End" ? CHAPTERS.length - 1 : undefined;
    if (next === undefined) return;
    e.preventDefault();
    const target = (next + CHAPTERS.length) % CHAPTERS.length;
    onPick(CHAPTERS[target]!.value);
    tabs.current[target]?.focus();
  };
  return (
    <div className="flex flex-col gap-6">
      <div role="tablist" aria-label="Memory chapters" className="-mb-px flex gap-1 overflow-x-auto border-b" onKeyDown={onKeyDown}>
        {CHAPTERS.map((c, i) => {
          const selected = c.value === chapter;
          const count = counts[c.value];
          return (
            <button
              key={c.value}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${c.value}`}
              aria-selected={selected}
              aria-controls={`${base}-panel-${c.value}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onPick(c.value)}
              className={cn(
                "focus-visible:ring-ring/50 flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pt-1 pb-2.5 text-[0.875rem] font-medium whitespace-nowrap outline-none focus-visible:ring-[3px]",
                selected ? "border-foreground text-foreground" : "text-muted-foreground hover:text-foreground border-transparent",
              )}
            >
              {c.label}
              {count !== undefined && (
                <span className="bg-sunken text-muted-foreground rounded-full border px-1.5 font-mono text-[0.6875rem] tabular-nums">
                  <span className="sr-only">(</span>
                  {count.toLocaleString("en")}
                  <span className="sr-only">)</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      {CHAPTERS.map((c) => (
        <div key={c.value} role="tabpanel" id={`${base}-panel-${c.value}`} aria-labelledby={`${base}-tab-${c.value}`} hidden={c.value !== chapter} tabIndex={0} className="outline-none" data-chapter={c.value}>
          {c.value === chapter && children}
        </div>
      ))}
    </div>
  );
}

const COURSE_STATUS = { interviewing: "Setting up", active: "In progress", complete: "Complete" } as const;

function Courses({ courses, onOpen }: { courses: CourseSummaryView[]; onOpen: (sessionId: string) => void }) {
  if (courses.length === 0) return <p className="text-muted-foreground text-sm">No courses yet. Start one with New course.</p>;
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Your courses">
      {courses.map((course) => {
        const unit = course.kind === "project" ? "milestones" : "lessons";
        const setup = course.status === "interviewing";
        const percent = course.topicCount > 0 ? Math.round((course.lessonsFinished / course.topicCount) * 100) : 0;
        return (
          <li key={course.id} className="bg-card flex min-w-0 flex-col gap-3 rounded-lg border p-4" data-testid="course-card">
            <div className="flex items-center justify-between gap-2">
              <span className={cn(EYEBROW, "flex items-center gap-1.5")}>
                <CourseIcon icon={course.icon} className="size-3.5 shrink-0" aria-hidden="true" />
                {course.kind === "project" ? "Repo project" : "Lessons"}
              </span>
              <Badge variant="outline" className={cn(course.status === "complete" && "border-success/40 bg-success/10 text-success", setup && "border-dashed")}>
                {COURSE_STATUS[course.status]}
              </Badge>
            </div>
            <h3 className="font-heading text-[1.15rem] leading-snug font-medium wrap-anywhere">{course.title}</h3>
            {setup ? (
              <p className="text-muted-foreground text-[0.8125rem]">Placement interview in progress</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <div className="text-muted-foreground flex items-center justify-between gap-2 text-[0.8125rem]">
                  <span>
                    <span className="font-mono tabular-nums">
                      {course.lessonsFinished.toLocaleString("en")}/{course.topicCount.toLocaleString("en")}
                    </span>{" "}
                    {unit} finished
                  </span>
                  {course.completedAt && <RelativeTime value={course.completedAt} prefix="Completed " />}
                </div>
                <div className="bg-sunken h-1.5 w-full overflow-hidden rounded-full" aria-hidden="true">
                  <div className={cn("h-full rounded-full", course.status === "complete" ? "bg-success" : "bg-muted-foreground/60")} style={{ width: `${percent}%` }} />
                </div>
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-auto self-start"
              aria-label={`${setup ? "Continue setting up" : "Open"} ${course.title}`}
              onClick={() => onOpen(course.sessionId)}
            >
              {setup ? "Continue setup" : "Open"}
              <ArrowRight aria-hidden="true" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function TutorNotes({ memories, onChange }: { memories: MemoryView[]; onChange: (update: (all: MemoryView[]) => MemoryView[]) => void }) {
  const [origin, setOrigin] = useState<Origin>("all");
  const [kind, setKind] = useState<MemoryKind | "all">("all");
  const [query, setQuery] = useState("");
  const fromNotes = memories.filter((m) => m.basis === "import").length;
  const inOrigin = memories.filter((m) => fromOrigin(origin, m));
  const categories = CATEGORIES.filter((c) => inOrigin.some((m) => m.kind === c.kind));
  const needle = query.trim().toLowerCase();
  const shown = inOrigin.filter(
    (m) => (kind === "all" || m.kind === kind) && (!needle || [m.text, m.concept, m.source?.title].some((t) => t?.toLowerCase().includes(needle))),
  );

  if (memories.length === 0) return <p className="text-muted-foreground text-sm">No memories yet. As you learn, Mivra can remember your goals, preferences and concepts to revisit.</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative min-w-0 sm:max-w-[18rem] sm:flex-1">
          <Search aria-hidden="true" className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input type="search" aria-label="Search notes" placeholder="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} className="bg-card h-8 pl-8" />
        </div>
        {fromNotes > 0 && (
          <div className={SEGMENTED} role="group" aria-label="Show memories">
            {ORIGINS.map(({ value, label }) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant="ghost"
                className={segment(origin === value)}
                aria-pressed={origin === value}
                onClick={() => {
                  setOrigin(value);
                  setKind("all");
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
      </div>
      {origin === "import" && fromNotes > 0 && (
        <DeleteImported
          count={fromNotes}
          onDeleted={() => {
            onChange((all) => all.filter((m) => m.basis !== "import"));
            setOrigin("all");
          }}
        />
      )}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Category">
          {[{ kind: "all" as const, label: "All" }, ...categories].map((c) => (
            <Button
              key={c.kind}
              type="button"
              size="xs"
              variant="outline"
              aria-pressed={kind === c.kind}
              onClick={() => setKind(c.kind)}
              className={cn("rounded-full", kind === c.kind ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background dark:bg-foreground dark:hover:bg-foreground/90" : "bg-card dark:bg-card")}
            >
              {c.label}
            </Button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">No notes match.</p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Tutor notes">
          {shown.map((memory) => (
            <MemoryEntry
              key={memory.id}
              memory={memory}
              onChange={(next) => onChange((all) => all.map((m) => (m.id === next.id ? next : m)))}
              onDelete={() => onChange((all) => all.filter((m) => m.id !== memory.id))}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Deletes every memory drawn from imported notes (ADR-014) at once, after asking. */
function DeleteImported({ count, onDeleted }: { count: number; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    const result = await deleteImportedMemories();
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setConfirming(false);
    onDeleted();
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Delete all {count.toLocaleString("en")} memories drawn from your notes? Your notes stay imported.</span>
          <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>
            {busy && <Spinner aria-hidden="true" />}
            Yes, delete all
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setConfirming(true)}>
          Delete all from notes
        </Button>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const QUIET = "h-7 bg-card dark:bg-card border-border-strong dark:border-border-strong hover:bg-sunken dark:hover:bg-sunken";

function MemoryEntry({ memory, onChange, onDelete }: { memory: MemoryView; onChange: (memory: MemoryView) => void; onDelete: () => void }) {
  const inputId = useId();
  const [mode, setMode] = useState<"view" | "edit" | "confirm-delete">("view");
  const [draft, setDraft] = useState(memory.text ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const result = await editMemory(memory.id, draft);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onChange(result.value);
    setMode("view");
  };
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    const result = await deleteMemory(memory.id);
    setBusy(false);
    if (result.ok) onDelete();
    else setError(result.error);
  };

  return (
    <li className="bg-card flex flex-col gap-2.5 rounded-lg border p-4 text-[0.95rem] leading-snug wrap-anywhere" data-kind={memory.kind}>
      <div className="flex items-center justify-between gap-2">
        <span className={EYEBROW}>{KIND_LABEL[memory.kind]}</span>
        <RelativeTime value={memory.createdAt} />
      </div>
      {mode === "edit" ? (
        <form onSubmit={save} className="flex flex-col gap-2">
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor={inputId}>Memory text</FieldLabel>
            <Textarea
              id={inputId}
              aria-describedby={`${inputId}-description${error ? ` ${inputId}-error` : ""}`}
              aria-invalid={Boolean(error)}
              value={draft}
              maxLength={300}
              onChange={(e) => setDraft(e.target.value)}
              autoFocus
            />
            <FieldDescription id={`${inputId}-description`} className="flex justify-between gap-2">
              <span>Correct what Mivra should remember. Up to 300 characters.</span>
              <span className="font-mono tabular-nums" aria-live="polite">
                {draft.length}/300
              </span>
            </FieldDescription>
            {error && (
              <FieldError id={`${inputId}-error`} role="alert">
                {error}
              </FieldError>
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
              {busy && <Spinner aria-hidden="true" />}
              {busy ? "Saving…" : "Save"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setDraft(memory.text ?? "");
                setError(undefined);
                setMode("view");
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : memory.held ? (
        <p className="text-muted-foreground italic">Hidden until you answer the check in that session.</p>
      ) : (
        <p>{memory.text}</p>
      )}
      {mode !== "edit" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
          <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-2 text-[0.8125rem]">
            {!memory.held && (
              <span className="flex max-w-full min-w-0 items-center gap-1.5" title={memory.source ? `${memory.source.importName}: ${memory.source.path}` : undefined}>
                <BasisIcon memory={memory} />
                <span className="truncate">{basisLabel(memory)}</span>
              </span>
            )}
            {memory.editedAt && (
              <Badge variant="outline">
                <RelativeTime value={memory.editedAt} prefix="Edited " className="text-inherit" />
              </Badge>
            )}
          </div>
          {mode === "confirm-delete" ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-sm">Delete permanently?</span>
              <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>
                Yes, delete
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setMode("view")}>
                Keep
              </Button>
            </div>
          ) : (
            <div className="flex gap-1.5">
              {!memory.held && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={QUIET}
                  onClick={() => {
                    setDraft(memory.text ?? "");
                    setMode("edit");
                  }}
                >
                  Edit
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" className={QUIET} onClick={() => setMode("confirm-delete")}>
                Delete
              </Button>
            </div>
          )}
        </div>
      )}
      {error && mode !== "edit" && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
