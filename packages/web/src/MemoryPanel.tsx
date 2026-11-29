import type { CourseSummaryView, MasteryRecord, MemoryKind, MemoryView } from "@mivra/protocol";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Brain } from "lucide-react";
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldLabel, FieldDescription, FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { deleteImportedMemories, deleteMemory, editMemory, getMastery, listCourses, listMemories, type Session } from "./api.js";
import { DueReview } from "./Review.js";
import { MasteryGroups, hasMastery, recordEvidenceText } from "./Mastery.js";
import { CourseIcon } from "./CourseIcon.js";
import { ExportVault } from "./ExportVault.js";
import { EYEBROW, PAPER_SHEET, PAPER_SHEET_HEADER, PAPER_SHEET_TITLE, SEGMENTED, segment } from "./paper.js";

const SECTIONS: { kind: MemoryKind; title: string }[] = [
  { kind: "goal", title: "Goals" },
  { kind: "preference", title: "Preferences" },
  { kind: "misconception", title: "Misconceptions" },
  { kind: "known", title: "Known from your notes" },
];

type Filter = "all" | "import" | "other";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "import", label: "From notes" },
  { value: "other", label: "From learning" },
];
const matches = (filter: Filter, memory: MemoryView) => filter === "all" || (filter === "import") === (memory.basis === "import");

const basisLabel = (memory: MemoryView) =>
  memory.basis === "import" ? (memory.source ? `From your note ${memory.source.title}` : "From your notes") : memory.basis === "wrong_answer" ? "From a wrong answer" : "From chat";

/**
 * Everything Mivra has inferred about the learner, for them to check, correct or delete (ADR-009), and their courses,
 * which come from the courses themselves rather than from memories (issue #135).
 */
export function MemoryPanel({
  open,
  onOpenChange,
  onOpenCourse,
  onStartReview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenCourse: (sessionId: string) => void;
  /** Opens a review session just started from the "Due for review" list, which sends `message` to begin. */
  onStartReview?: (session: Session, message: string) => void;
}) {
  const [memories, setMemories] = useState<MemoryView[]>();
  const [courses, setCourses] = useState<CourseSummaryView[]>();
  const [memoryError, setMemoryError] = useState<string>();
  const [courseError, setCourseError] = useState<string>();
  const [mastery, setMastery] = useState<MasteryRecord>();
  const [masteryError, setMasteryError] = useState<string>();
  const [filter, setFilter] = useState<Filter>("all");
  const fromNotes = memories?.filter((m) => m.basis === "import").length ?? 0;
  const shown = memories?.filter((m) => matches(filter, m));

  useEffect(() => {
    if (!open) return;
    let stale = false;
    setMemories(undefined);
    setCourses(undefined);
    setMastery(undefined);
    setFilter("all");
    // Memories and courses load and fail apart, so a failed course list never hides memories the learner can correct.
    const load = () => {
      setMemoryError(undefined);
      setCourseError(undefined);
      setMasteryError(undefined);
      void getMastery().then((result) => {
        if (stale) return;
        if (result.ok) setMastery(result.value);
        else setMasteryError(result.error);
      });
      void listMemories().then((result) => {
        if (stale) return;
        if (result.ok) setMemories(result.value);
        else setMemoryError(result.error);
      });
      void listCourses().then((result) => {
        if (stale) return;
        if (result.ok) setCourses(result.value);
        else setCourseError(result.error);
      });
    };
    load();
    // A check answered in another tab releases held memories.
    window.addEventListener("focus", load);
    return () => {
      stale = true;
      window.removeEventListener("focus", load);
    };
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className={cn("w-full overflow-y-auto sm:max-w-md", PAPER_SHEET)}
        // The opening button isn't the Sheet's trigger, and on mobile it unmounts with the sidebar.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const target = document.querySelector<HTMLElement>("[data-memory-trigger]") ?? document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
          target?.focus();
        }}
      >
        <SheetHeader className={PAPER_SHEET_HEADER}>
          <SheetTitle className={PAPER_SHEET_TITLE}>Memory</SheetTitle>
          <SheetDescription>Your record from graded answers, and what Mivra has noted about you across sessions. Notes can be wrong, so correct or delete anything here.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-5 py-5" aria-live="polite">
          {memoryError && <p className="text-destructive text-sm">{memoryError}</p>}
          {courseError && <p className="text-destructive text-sm">Couldn't load your courses: {courseError}</p>}
          {masteryError && <p className="text-destructive text-sm">Couldn't load your record: {masteryError}</p>}
          {mastery && hasMastery(mastery) && onStartReview && (
            <DueReview
              onStart={(session, message) => {
                onStartReview(session, message);
                onOpenChange(false);
              }}
            />
          )}
          {mastery && hasMastery(mastery) && (
            <section aria-labelledby="memory-record" className="flex flex-col gap-3 border-b pb-5" data-testid="learner-record">
              <div className="flex flex-col gap-0.5">
                <h2 id="memory-record" className={EYEBROW}>Your record</h2>
                <p className="text-muted-foreground text-[0.8125rem]">From your graded answers: {recordEvidenceText(mastery)}.</p>
              </div>
              <MasteryGroups record={mastery} order={["strengths", "focus", "practicing", "unsure"]} label="Your record by concept" />
            </section>
          )}
          {!memories && !memoryError && <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status"><Spinner aria-hidden="true" /> Loading memories…</p>}
          {courses && courses.length > 0 && (
            <section aria-labelledby="memory-courses" className="flex flex-col gap-1.5">
              <h2 id="memory-courses" className={EYEBROW}>Courses</h2>
              <ul className="flex flex-col gap-0.5">
                {courses.map((course) => (
                  <CourseEntry
                    key={course.id}
                    course={course}
                    onOpen={() => {
                      onOpenCourse(course.sessionId);
                      onOpenChange(false);
                    }}
                  />
                ))}
              </ul>
              {memories?.length === 0 && (
                <p className="text-muted-foreground border-t pt-4 text-sm">No memories yet. As you learn, Mivra can remember your goals, preferences and concepts to revisit.</p>
              )}
            </section>
          )}
          {memories?.length === 0 && !courses && courseError && (
            <p className="text-muted-foreground text-sm">No memories yet. As you learn, Mivra can remember your goals, preferences and concepts to revisit.</p>
          )}
          {memories?.length === 0 && courses?.length === 0 && (
            <Empty className="bg-sunken/50 border border-dashed p-6 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Brain aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>No memories yet</EmptyTitle>
                <EmptyDescription>Start a conversation or course. As you learn, Mivra can remember your goals, preferences and concepts to revisit.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent><Button variant="outline" onClick={() => onOpenChange(false)}>Back to learning</Button></EmptyContent>
            </Empty>
          )}
          {fromNotes > 0 && (
            <ImportedFilter
              filter={filter}
              onFilter={setFilter}
              count={fromNotes}
              onDeleted={() => {
                setMemories((all) => all?.filter((m) => m.basis !== "import"));
                setFilter("all");
              }}
            />
          )}
          {shown &&
            SECTIONS.map(({ kind, title }) => {
              const entries = shown.filter((m) => m.kind === kind);
              return entries.length > 0 ? (
                <section key={kind} className="flex flex-col gap-1.5 [section+&]:border-t [section+&]:pt-4 [section+div+&]:border-t [section+div+&]:pt-4">
                  <h2 className={EYEBROW}>{title}</h2>
                  <ul className="flex flex-col gap-0.5">
                    {entries.map((memory) => (
                      <MemoryEntry
                        key={memory.id}
                        memory={memory}
                        onChange={(next) => setMemories((all) => all?.map((m) => (m.id === next.id ? next : m)))}
                        onDelete={() => setMemories((all) => all?.filter((m) => m.id !== memory.id))}
                      />
                    ))}
                  </ul>
                </section>
              ) : null;
            })}
          {memories && memories.length > 0 && (
            <div className="border-t pt-4">
              <ExportVault />
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

const STATUS_LABEL = { interviewing: "Setting up", active: "In progress", complete: "Complete" } as const;

/** One course: where it stands, and a way back into it. */
function CourseEntry({ course, onOpen }: { course: CourseSummaryView; onOpen: () => void }) {
  const unit = course.kind === "project" ? "milestones" : "lessons";
  return (
    <li className="hover:bg-sunken focus-within:bg-sunken -mx-2.5 flex items-start gap-3 rounded-lg px-2.5 py-2.5 text-[0.95rem] leading-snug transition-colors">
      <CourseIcon icon={course.icon} className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="wrap-anywhere">{course.title}</p>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem]">
          <Badge variant="outline">{STATUS_LABEL[course.status]}</Badge>
          {course.status !== "interviewing" && (
            <span>
              {course.lessonsFinished} of {course.topicCount} {unit} finished
            </span>
          )}
          {course.completedAt && <span className="font-mono text-[0.72rem]">{new Date(course.completedAt).toLocaleDateString()}</span>}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 shrink-0 bg-card dark:bg-card border-border-strong dark:border-border-strong hover:bg-sunken dark:hover:bg-sunken"
        aria-label={`${course.status === "interviewing" ? "Continue setting up" : "Open"} ${course.title}`}
        onClick={onOpen}
      >
        {course.status === "interviewing" ? "Continue" : "Open"}
      </Button>
    </li>
  );
}

/** Shows only the memories drawn from imported notes (ADR-014), or the others, and deletes all of the first at once. */
function ImportedFilter({ filter, onFilter, count, onDeleted }: { filter: Filter; onFilter: (filter: Filter) => void; count: number; onDeleted: () => void }) {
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
      <div className={SEGMENTED} role="group" aria-label="Show memories">
        {FILTERS.map(({ value, label }) => (
          <Button key={value} type="button" size="sm" variant="ghost" className={segment(filter === value)} aria-pressed={filter === value} onClick={() => onFilter(value)}>
            {label}
          </Button>
        ))}
      </div>
      {filter === "import" &&
        (confirming ? (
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
        ))}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function MemoryEntry({
  memory,
  onChange,
  onDelete,
}: {
  memory: MemoryView;
  onChange: (memory: MemoryView) => void;
  onDelete: () => void;
}) {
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
    <li className="hover:bg-sunken focus-within:bg-sunken -mx-2.5 flex flex-col gap-1.5 rounded-lg px-2.5 py-2.5 text-[0.95rem] leading-snug wrap-anywhere transition-colors">
      {mode === "edit" ? (
        <form onSubmit={save} className="flex flex-col gap-2">
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor={inputId}>Memory text</FieldLabel>
            <Textarea id={inputId} aria-describedby={`${inputId}-description${error ? ` ${inputId}-error` : ""}`} aria-invalid={Boolean(error)} value={draft} maxLength={300} onChange={(e) => setDraft(e.target.value)} autoFocus />
            <FieldDescription id={`${inputId}-description`}>Correct what Mivra should remember. Up to 300 characters.</FieldDescription>
            {error && <FieldError id={`${inputId}-error`} role="alert">{error}</FieldError>}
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
      ) : (
        <>
          {memory.held ? <p className="text-muted-foreground italic">Hidden until you answer the check in that session.</p> : <p>{memory.text}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {!memory.held && (
              <span className="text-muted-foreground max-w-full truncate text-[0.8125rem]" title={memory.source ? `${memory.source.importName}: ${memory.source.path}` : undefined}>
                {basisLabel(memory)}
              </span>
            )}
            {memory.editedAt && <Badge variant="outline">Edited by you</Badge>}
            <span className="text-muted-foreground font-mono text-[0.72rem]">{new Date(memory.createdAt).toLocaleDateString()}</span>
          </div>
          {mode === "confirm-delete" ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">Delete permanently?</span>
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
                  className="h-7 bg-card dark:bg-card border-border-strong dark:border-border-strong hover:bg-sunken dark:hover:bg-sunken"
                  onClick={() => {
                    setDraft(memory.text ?? "");
                    setMode("edit");
                  }}
                >
                  Edit
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 bg-card dark:bg-card border-border-strong dark:border-border-strong hover:bg-sunken dark:hover:bg-sunken"
                onClick={() => setMode("confirm-delete")}
              >
                Delete
              </Button>
            </div>
          )}
        </>
      )}
      {error && mode !== "edit" && <p className="text-destructive" role="alert">{error}</p>}
    </li>
  );
}
