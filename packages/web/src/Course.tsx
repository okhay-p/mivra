import { MAX_DOCUMENT_BYTES, MAX_GOAL_CHARS, type CourseKind, type CourseView, type KnownSource, type MasteryRecord, type PlacementDepth, type SourceView } from "@mivra/protocol";
import { ArrowLeft, ArrowRight, ChevronDown, GraduationCap, MessageCircle, RotateCcw, Route } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { attachLibraryDocument, createSessionTextDocument, getCourseMastery, startCourse, startRoadmap, uploadDocument } from "./api.js";
import { UsingChatGptPlan } from "./ChatGpt.js";
import { FormatMenu, ModelPopover, type CourseFormat, PlacementMenu, SourceChips, SourcesPopover, placementTail, type PastedText, type SourceItem } from "./CoursePlan.js";
import { MasteryGroups, hasMastery, recordEvidenceText } from "./Mastery.js";
import { useModelPicker } from "./ModelPicker.js";
import { EYEBROW } from "./paper.js";

export interface StartedCourse {
  session: { id: string; title: string; updatedAt: string; courseId: string | null; icon?: string | null; roadmapId?: string | null; roadmapNodeId?: string | null };
  goal: string;
  /** Documents uploaded or attached with the course, read before the first message is sent, which they're shown with. */
  documentIds: string[];
}

/** Unfinished course plan kept by the app while the learner opens another view (e.g. Memory). */
export interface CoursePlanDraft {
  goal: string;
  /** A course's kind, or a learning roadmap (ADR-019). */
  kind: CourseFormat;
  depth: PlacementDepth;
  files: SourceItem[];
}

const isSourceFile = (file: File) => /\.(pdf|pptx)$/i.test(file.name);

/** The goal's remaining characters show once it's this long. */
const COUNTER_FROM = 200;

/**
 * The first screen: one question, which starts a course (ADR-011), and the course's plan read as a sentence whose
 * phrases change it (#162). Files attached here are uploaded and read before the placement interview's first turn,
 * so the tutor plans around them; if one can't be read, the learner retries it or starts without it.
 */
export function StartCourseForm({
  onStarted,
  onFreeChat,
  getDraft,
  onDraftChange,
}: {
  onStarted: (started: StartedCourse) => void;
  onFreeChat: () => void;
  getDraft?: () => CoursePlanDraft | undefined;
  onDraftChange?: (draft: CoursePlanDraft | undefined) => void;
}) {
  const goalId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [initial] = useState(() => getDraft?.());
  const nextKey = useRef((initial?.files.reduce((m, f) => Math.max(m, f.key + 1), 0)) ?? 0);
  // A learner who leaves while files are read has moved on: their course mustn't open, nor its first turn start.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [goal, setGoal] = useState(initial?.goal ?? "");
  const [kind, setKind] = useState<CourseFormat>(initial?.kind ?? "lessons");
  const roadmap = kind === "roadmap";
  // A roadmap's placement is domain-level: quick, thorough or skipped, never inherited.
  const courseKind: CourseKind = roadmap ? "lessons" : kind;
  const [depth, setDepth] = useState<PlacementDepth>(initial?.depth ?? "quick");
  const [files, setFiles] = useState<SourceItem[]>(() =>
    initial?.files.map((f) => ({ ...f, status: "waiting", error: undefined, documentId: undefined })) ?? [],
  );
  const [fileError, setFileError] = useState<string>();
  // Once made, the course is kept: retrying only attaches the sources that failed.
  const [created, setCreated] = useState<{ session: StartedCourse["session"]; goal: string }>();
  const draftChange = useRef(onDraftChange);
  draftChange.current = onDraftChange;
  useEffect(() => {
    if (created) {
      draftChange.current?.(undefined);
      return;
    }
    const empty = !goal && kind === "lessons" && depth === "quick" && files.length === 0;
    draftChange.current?.(empty ? undefined : { goal, kind, depth, files });
  }, [goal, kind, depth, files, created]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The selection is app-wide (ADR-012): the one chosen here writes the syllabus and teaches the course.
  const modelPicker = useModelPicker();
  const failed = files.filter((f) => f.status === "failed");
  const locked = busy || created !== undefined;
  const recovering = created !== undefined && failed.length > 0 && !busy;
  const changed = kind !== "lessons" || depth !== "quick" || files.length > 0;
  const hasGoal = goal.trim().length > 0;

  const update = (key: number, change: Partial<SourceItem>) => setFiles((prev) => prev.map((f) => (f.key === key ? ({ ...f, ...change } as SourceItem) : f)));

  const addFiles = (picked: File[]) => {
    setFileError(undefined);
    const accepted: SourceItem[] = [];
    for (const file of picked) {
      if (!isSourceFile(file)) setFileError(`${file.name} isn't a PDF or PowerPoint (.pptx) file.`);
      else if (file.size > MAX_DOCUMENT_BYTES) setFileError(`${file.name} is over the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MB limit.`);
      else accepted.push({ kind: "file", key: nextKey.current++, name: file.name, file, status: "waiting" });
    }
    setFiles((prev) => [...prev, ...accepted]);
  };

  const addLibrarySource = (source: SourceView) => {
    setFileError(undefined);
    setFiles((prev) =>
      prev.some((f) => f.kind === "library" && f.sourceId === source.id)
        ? prev
        : [...prev, { kind: "library", key: nextKey.current++, name: source.filename, sourceId: source.id, status: "waiting" }],
    );
  };

  const addPastedText = (input: PastedText) => {
    setFileError(undefined);
    const name = input.title?.trim() || (input.kind === "markdown" ? "Pasted note.md" : "Pasted text.txt");
    setFiles((prev) => [...prev, { kind: "text", key: nextKey.current++, name, title: input.title, content: input.content, textKind: input.kind, status: "waiting" }]);
  };

  const finish = (course: { session: StartedCourse["session"]; goal: string }, uploaded: SourceItem[]) =>
    mounted.current &&
    onStarted({ ...course, documentIds: uploaded.flatMap((f) => (f.status === "ready" && f.documentId ? [f.documentId] : [])) });

  /** Attaches each waiting or failed source in turn, waiting for it to be ready; returns the items as they ended. */
  const uploadAll = async (sessionId: string, list: SourceItem[]) => {
    const done: SourceItem[] = [];
    for (const item of list) {
      if (item.status === "ready") {
        done.push(item);
        continue;
      }
      update(item.key, { status: "reading", error: undefined });
      const result =
        item.kind === "file"
          ? await uploadDocument(sessionId, item.file)
          : item.kind === "library"
            ? await attachLibraryDocument(sessionId, item.sourceId)
            : await createSessionTextDocument(sessionId, { title: item.title, content: item.content, kind: item.textKind });
      if (!mounted.current) return done;
      const next: SourceItem = result.ok ? { ...item, status: "ready", documentId: result.value.id, error: undefined } : { ...item, status: "failed", error: result.error };
      update(item.key, next);
      done.push(next);
    }
    return done;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = goal.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(undefined);
    let course = created;
    if (!course) {
      const result = roadmap ? await startRoadmap(text, depth === "inherit" ? "quick" : depth) : await startCourse(text, kind, depth);
      if (!mounted.current) return;
      if (!result.ok) {
        setBusy(false);
        return setError(result.error);
      }
      course = { session: result.value.session, goal: text };
      setCreated(course);
    }
    const uploaded = await uploadAll(course.session.id, files);
    if (!mounted.current) return;
    setBusy(false);
    // A file that couldn't be read waits for the learner: retry it, or start without it.
    if (uploaded.every((f) => f.status === "ready")) finish(course, uploaded);
  };

  const startWithout = () => {
    if (created) finish(created, files);
  };

  const removeFile = (key: number) => setFiles((prev) => prev.filter((f) => f.key !== key));

  const reset = () => {
    setKind("lessons");
    setDepth("quick");
    setFiles([]);
    setFileError(undefined);
  };

  const view = modelPicker.view;
  const onPlan = view?.current.model.startsWith("chatgpt:") ?? false;

  return (
    <form onSubmit={submit} className="m-auto flex w-full max-w-[720px] flex-col gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <div className="flex flex-col gap-3">
        <h2 className="font-heading text-muted-foreground text-lg leading-snug font-normal tracking-[-0.01em]">
          <label htmlFor={goalId}>What do you want to learn?</label>
        </h2>
        <input
          id={goalId}
          aria-describedby={`${goalId}-description${error ? ` ${goalId}-error` : ""}`}
          aria-invalid={Boolean(error)}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          maxLength={MAX_GOAL_CHARS}
          placeholder={roadmap ? "Systems programming" : "Calculus for machine learning"}
          disabled={locked}
          autoFocus
          className={cn(
            "font-heading text-foreground placeholder:text-muted-foreground/55 w-full min-w-0 border-0 border-b-2 border-border-strong bg-transparent pb-2 text-[1.75rem] leading-tight tracking-[-0.02em] transition-colors outline-none sm:text-[2.25rem]",
            "focus-visible:border-primary aria-invalid:border-destructive disabled:opacity-70",
          )}
        />
        <div className="flex items-baseline justify-between gap-4 text-[0.875rem]">
          <p id={`${goalId}-description`} className="text-muted-foreground">
            One line is enough. Mivra works out the rest with you.
          </p>
          {goal.length > COUNTER_FROM && (
            <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums" aria-live="polite" aria-label={`${MAX_GOAL_CHARS - goal.length} characters left`}>
              {MAX_GOAL_CHARS - goal.length}
            </span>
          )}
        </div>
        {error && (
          <p id={`${goalId}-error`} role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
      </div>

      <section
        aria-labelledby={`${goalId}-plan`}
        className={cn(
          "bg-card border-border-strong shadow-paper flex flex-col gap-4 rounded-xl border p-5 transition-opacity duration-200 sm:p-6",
          !hasGoal && "opacity-60 focus-within:opacity-100 hover:opacity-100",
        )}
      >
        <h3 id={`${goalId}-plan`} className={EYEBROW}>
          {roadmap ? "Your roadmap" : "Your course"}
        </h3>
        <p className="font-heading text-foreground/90 text-[1.2rem] leading-[1.75] sm:text-[1.35rem]">
          {roadmap ? "Mivra will plan this as " : "Mivra will teach this as "}
          <FormatMenu kind={kind} disabled={locked} onChange={setKind} />
          {roadmap ? " of course-sized steps" : ""}, starting with <PlacementMenu depth={depth} kind={courseKind} disabled={locked} onChange={setDepth} />
          {placementTail(depth, courseKind)}, built from{" "}
          <SourcesPopover items={files} disabled={busy || recovering} onChooseFile={() => fileInput.current?.click()} onDropFiles={addFiles} onPickLibrary={addLibrarySource} onPasteText={addPastedText} />
          , {roadmap ? "planned by" : "taught by"} <ModelPopover state={modelPicker} disabled={locked} />.
        </p>
        <input
          ref={fileInput}
          type="file"
          accept=".pdf,.pptx"
          multiple
          className="hidden"
          data-testid="course-document-input"
          onChange={(e) => {
            const picked = [...(e.target.files ?? [])];
            // Cleared so choosing the same file again still fires a change.
            e.target.value = "";
            addFiles(picked);
          }}
        />
        <SourceChips items={files} busy={busy} onRemove={removeFile} />
        {fileError && (
          <p role="alert" className="text-destructive text-sm">
            {fileError}
          </p>
        )}
        {modelPicker.error ? (
          <p role="alert" className="text-destructive text-sm">
            {modelPicker.error}
          </p>
        ) : view?.unavailable && (
          <p role="alert" className="text-destructive text-sm">
            {view.unavailable}
          </p>
        )}
        {recovering && (
          <div role="alert" className="bg-sunken/60 flex flex-col gap-2 rounded-lg border p-3">
            <p className="text-sm">
              {failed.length === 1 ? "A file couldn't be read." : `${failed.length} files couldn't be read.`} Try again, remove it, or start without it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm">
                Try again
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={startWithout}>
                Start without {failed.length === 1 ? "it" : "them"}
              </Button>
            </div>
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3 border-t border-dashed pt-4">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {/* OpenAI's guidelines: say when replies use the learner's plan, with a way to manage it (ADR-015). */}
            {onPlan && <UsingChatGptPlan />}
            {changed && !locked && (
              <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={reset}>
                <RotateCcw aria-hidden />
                Reset to defaults
              </Button>
            )}
          </div>
          <Button type="submit" className="h-10 px-5 max-sm:w-full sm:ml-auto" disabled={!hasGoal || busy || failed.length > 0}>
            {busy && <Spinner aria-hidden="true" />}
            {busy ? (created ? "Reading files…" : "Starting…") : roadmap ? "Start roadmap" : "Start course"}
            {!busy && <ArrowRight aria-hidden />}
          </Button>
        </div>
      </section>

      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground self-center" onClick={onFreeChat}>
        <MessageCircle aria-hidden />
        Or just chat
      </Button>
    </form>
  );
}

const sourceLabel: Record<KnownSource, string> = { memory: "From memory", test: "From the test", guess: "Guessed" };

/**
 * Where the course stands, and its syllabus once written. The page header carries the course's title; the goal the
 * learner typed shows only inside the syllabus, labelled as such, so it never reads as a second title (#133).
 */
export function CourseBar({
  course,
  roadmapTitle,
  onOpenRoadmap,
  children,
  onUndo,
  onTurnIntoRoadmap,
}: {
  course: CourseView;
  /** Live roadmap title from the sidebar when available, falling back to `course.roadmap?.title`. */
  roadmapTitle?: string;
  /** Navigates back to the parent roadmap session (ADR-019). */
  onOpenRoadmap?: (sessionId: string) => void;
  children?: ReactNode;
  onUndo?: () => Promise<string | undefined>;
  /** Starts a roadmap for the course's goal, when the tutor suggested one (ADR-019); answers with an error, if any. */
  onTurnIntoRoadmap?: () => Promise<string | undefined>;
}) {
  const [open, setOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string>();
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string>();
  const syllabus = course.syllabus;
  const parentRoadmap = course.roadmap ?? null;
  const parentTitle = roadmapTitle ?? parentRoadmap?.title;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="bg-sunken/60 shrink-0 border-b" aria-label="Course" role="region">
      <div className="mx-auto flex max-w-3xl items-center gap-x-2 gap-y-1 px-4 py-2 text-sm max-sm:flex-wrap">
        {parentRoadmap && parentTitle && onOpenRoadmap && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground -ml-1.5 max-w-[16rem] min-w-0 gap-1 px-1.5"
              onClick={() => onOpenRoadmap(parentRoadmap.sessionId)}
              title={parentTitle}
              data-roadmap-back
            >
              <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{parentTitle}</span>
            </Button>
            <span className="text-border-strong shrink-0 select-none" aria-hidden>
              /
            </span>
          </>
        )}
        <GraduationCap className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <Badge variant="outline" className="border-border-strong bg-card shrink-0 font-mono text-[0.6875rem] font-medium tracking-[0.06em] uppercase">
          {course.status === "interviewing" ? "Placement interview" : course.status === "complete" ? "Complete" : "In progress"}
        </Badge>
        {course.kind === "project" && (
          <Badge variant="outline" className="border-border-strong bg-card shrink-0 font-mono text-[0.6875rem] font-medium tracking-[0.06em] uppercase">
            Project
          </Badge>
        )}
        {(course.authoredBy || syllabus?.source === "external") && (
          <Badge variant="outline" className="border-border-strong bg-card text-muted-foreground shrink-0 font-mono text-[0.6875rem] font-medium tracking-[0.06em] uppercase">
            {course.authoredBy ? `By ${course.authoredBy}` : "External"}
          </Badge>
        )}
        {syllabus && (
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="ml-auto shrink-0">
              Syllabus · {syllabus.topics.length} {course.kind === "project" ? "milestones" : "topics"}
              <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
            </Button>
          </CollapsibleTrigger>
        )}
        {children && <div className={cn("flex shrink-0 gap-2", !syllabus && "ml-auto")}>{children}</div>}
      </div>
      {course.roadmapSuggestion && onTurnIntoRoadmap && (
        <div className="mx-auto max-w-3xl px-4 pb-2" data-roadmap-suggestion>
          <div role="note" className="bg-card border-border-strong flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm">
            <Route className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1 wrap-anywhere">
              <span className="font-medium">This goal may be bigger than one course.</span>{" "}
              <span className="text-muted-foreground">{course.roadmapSuggestion.reason}</span>
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={converting}
              onClick={async () => {
                setConverting(true);
                setConvertError(undefined);
                const error = await onTurnIntoRoadmap();
                setConverting(false);
                setConvertError(error);
              }}
            >
              {converting ? <Spinner aria-hidden /> : <Route aria-hidden />}
              Turn this into a roadmap
            </Button>
            {convertError && (
              <p role="alert" className="text-destructive basis-full">
                {convertError}
              </p>
            )}
          </div>
        </div>
      )}
      {syllabus?.canUndo && (
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-4 pb-2 text-sm" role="status">
          <span>
            Mivra changed the plan: {syllabus.reason}
          </span>
          {onUndo && (
            <Button
              variant="outline"
              size="xs"
              disabled={undoing}
              onClick={async () => {
                setUndoing(true);
                setUndoError(await onUndo());
                setUndoing(false);
              }}
            >
              Undo
            </Button>
          )}
          {undoError && <span className="text-destructive">{undoError}</span>}
        </div>
      )}
      {syllabus && (
        <CollapsibleContent>
          {/* The panel's own border frames the scroll area, so its lower edge stays visible however far the topics
              scroll, and the chat below never reads as part of the syllabus (#106). */}
          <div className="mx-auto max-w-3xl px-4 pt-1 pb-4">
            <div
              className="bg-card border-border-strong shadow-paper focus-visible:ring-ring/50 flex max-h-[50svh] flex-col gap-4 overflow-y-auto overscroll-contain rounded-xl border px-4 py-3 outline-none focus-visible:ring-[3px]"
              role="region"
              aria-label="Syllabus"
              // It scrolls, so the keyboard can reach it.
              tabIndex={0}
            >
              <p className="text-muted-foreground wrap-anywhere">
                <span className="text-foreground font-medium">Your goal:</span> {course.goal}
              </p>
              {syllabus.reason && syllabus.version > 1 && (
                <p className="text-muted-foreground" role="status">
                  Version {syllabus.version}
                  {syllabus.source === "adaptive" ? " (changed by Mivra)" : ""}: {syllabus.reason}
                </p>
              )}
              <ol className="flex flex-col" aria-label="Syllabus topics">
                {syllabus.topics.map((topic, i) => (
                  <li
                    key={topic.id}
                    className={cn("flex gap-3 border-t py-3 first:border-t-0", syllabus.changedTopicIds.includes(topic.id) && "bg-sunken -mx-4 px-4")}
                  >
                    {/* The list numbers its items for screen readers. */}
                    <span aria-hidden="true" className="bg-sunken text-muted-foreground ring-border-strong mt-0.5 grid size-6 shrink-0 place-items-center rounded-full font-mono text-[0.7rem] font-medium ring-1 ring-inset">
                      {i + 1}
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
                      <p className="font-heading text-[1.0625rem] leading-snug font-medium">
                        {topic.title}
                        {syllabus.changedTopicIds.includes(topic.id) && (
                          <Badge variant="secondary" className="ml-2 align-middle">
                            Changed in v{syllabus.version}
                          </Badge>
                        )}
                        {topic.requestedByLearner && (
                          <Badge variant="secondary" className="ml-2 align-middle">
                            You asked for this
                          </Badge>
                        )}
                      </p>
                      <p className="text-muted-foreground">{topic.summary}</p>
                      <p className="text-muted-foreground text-[0.8125rem] italic">Why: {topic.reason}</p>
                    </div>
                  </li>
                ))}
              </ol>
              {open && <CourseMastery courseId={course.id} />}
              {syllabus.known.length > 0 && (
                <div className="border-t pt-3">
                  <p className={cn(EYEBROW, "mb-2")}>What Mivra thinks you know</p>
                  <ul className="flex flex-col" aria-label="What Mivra thinks you know">
                    {syllabus.known.map((k, i) => (
                      <li key={i} className="flex flex-wrap items-baseline gap-x-2 border-t py-1.5 first:border-t-0 wrap-anywhere">
                        <span>{k.concept}</span>
                        <Badge variant="outline" className="text-xs">
                          {sourceLabel[k.source]}
                        </Badge>
                        <span className="text-muted-foreground">{k.note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

/**
 * Where the learner stands on this course's concepts: their answers in its placement and its lessons, and the
 * syllabus concepts they haven't answered on yet. Loaded each time the syllabus opens, so it's never stale for long.
 */
function CourseMastery({ courseId }: { courseId: string }) {
  const [record, setRecord] = useState<MasteryRecord>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stale = false;
    setRecord(undefined);
    setError(undefined);
    void getCourseMastery(courseId).then((result) => {
      if (stale) return;
      if (result.ok) setRecord(result.value);
      else setError(result.error);
    });
    return () => {
      stale = true;
    };
  }, [courseId]);
  if (error) return <p className="text-destructive border-t pt-3 text-sm">Couldn't load your progress: {error}</p>;
  if (!record || !hasMastery(record)) return null;
  return (
    <div className="flex flex-col gap-3 border-t pt-3" data-testid="course-mastery">
      <div className="flex flex-col gap-0.5">
        <p className={EYEBROW}>Your progress</p>
        <p className="text-muted-foreground text-[0.8125rem]">{recordEvidenceText(record)}</p>
      </div>
      <MasteryGroups record={record} order={["focus", "strengths", "practicing", "unsure", "notStarted"]} label="Your progress by concept" />
    </div>
  );
}
