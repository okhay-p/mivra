import { MAX_DOCUMENT_BYTES, MAX_GOAL_CHARS, type CourseKind, type CourseView, type KnownSource, type MasteryRecord, type PlacementDepth, type SourceView } from "@mivra/protocol";
import { Check, ChevronDown, CircleAlert, ClipboardPaste, FileText, GraduationCap, Library, Paperclip, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { attachLibraryDocument, createSessionTextDocument, getCourseMastery, startCourse, uploadDocument } from "./api.js";
import { MasteryGroups, hasMastery, recordEvidenceText } from "./Mastery.js";
import { ModelPicker, useModelPicker } from "./ModelPicker.js";
import { SourcePickerDialog } from "./SourcesPanel.js";
import { EYEBROW } from "./paper.js";

export interface StartedCourse {
  session: { id: string; title: string; updatedAt: string; courseId: string | null };
  goal: string;
  /** Documents uploaded or attached with the course, read before the first message is sent, which they're shown with. */
  documentIds: string[];
}

/** A source picked on the start form (uploaded file, library source, or pasted text), and how attaching it went. */
type SourceItem =
  | { kind: "file"; key: number; name: string; file: File; status: "waiting" | "reading" | "ready" | "failed"; documentId?: string; error?: string }
  | { kind: "library"; key: number; name: string; sourceId: string; status: "waiting" | "reading" | "ready" | "failed"; documentId?: string; error?: string }
  | { kind: "text"; key: number; name: string; title?: string; content: string; textKind: "text" | "markdown"; status: "waiting" | "reading" | "ready" | "failed"; documentId?: string; error?: string };

const depthChoices: { value: PlacementDepth; label: string; description: string }[] = [
  { value: "quick", label: "Quick check", description: "About 3 questions." },
  { value: "thorough", label: "Thorough", description: "Up to 8 questions, for a closer fit." },
  { value: "skip", label: "I'm new, skip placement", description: "No questions: start from the basics." },
];

const isSourceFile = (file: File) => /\.(pdf|pptx)$/i.test(file.name);

/**
 * The first screen: one question, which starts a course (ADR-011). Files attached here are uploaded and read before
 * the placement interview's first turn, so the tutor plans around them; if one can't be read, the learner retries
 * it or starts without it.
 */
export function StartCourseForm({ onStarted, onFreeChat }: { onStarted: (started: StartedCourse) => void; onFreeChat: () => void }) {
  const goalId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const nextKey = useRef(0);
  // A learner who leaves while files are read has moved on: their course mustn't open, nor its first turn start.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [goal, setGoal] = useState("");
  const [kind, setKind] = useState<CourseKind>("lessons");
  const [depth, setDepth] = useState<PlacementDepth>("quick");
  const [files, setFiles] = useState<SourceItem[]>([]);
  const [fileError, setFileError] = useState<string>();
  const [picker, setPicker] = useState<{ open: boolean; mode: "library" | "paste" }>({ open: false, mode: "library" });
  // Once made, the course is kept: retrying only attaches the sources that failed.
  const [created, setCreated] = useState<{ session: StartedCourse["session"]; goal: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The selection is app-wide (ADR-012): the one chosen here writes the syllabus and teaches the course.
  const modelPicker = useModelPicker();
  const failed = files.filter((f) => f.status === "failed");
  const locked = busy || created !== undefined;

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

  const addLibrarySource = async (source: SourceView): Promise<string | undefined> => {
    setFileError(undefined);
    setFiles((prev) =>
      prev.some((f) => f.kind === "library" && f.sourceId === source.id)
        ? prev
        : [...prev, { kind: "library", key: nextKey.current++, name: source.filename, sourceId: source.id, status: "waiting" }],
    );
    return undefined;
  };

  const addPastedText = async (input: { title?: string; content: string; kind: "text" | "markdown" }): Promise<string | undefined> => {
    setFileError(undefined);
    const name = input.title?.trim() || (input.kind === "markdown" ? "Pasted note.md" : "Pasted text.txt");
    setFiles((prev) => [...prev, { kind: "text", key: nextKey.current++, name, title: input.title, content: input.content, textKind: input.kind, status: "waiting" }]);
    return undefined;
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
      const result = await startCourse(text, kind, depth);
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

  return (
    <form onSubmit={submit} className="m-auto flex w-full max-w-xl flex-col gap-5 p-4 sm:p-6">
      <div className="flex flex-col gap-2 text-center">
        <h2 className="font-heading text-[2rem] leading-[1.08] font-normal tracking-[-0.024em] text-balance">What do you want to learn?</h2>
        <FieldDescription id={`${goalId}-description`} className="text-center text-[0.95rem]">
          Mivra asks a few quick questions to see what you already know, then plans a course of short lessons.
        </FieldDescription>
      </div>
      <Field data-invalid={Boolean(error)} className="bg-card border-border-strong shadow-paper rounded-xl border p-4 sm:p-5">
        <FieldLabel htmlFor={goalId} className={EYEBROW}>
          Learning goal
        </FieldLabel>
        <div className="flex gap-2 max-[480px]:flex-col">
          <Input
            id={goalId}
            aria-describedby={`${goalId}-description${error ? ` ${goalId}-error` : ""}`}
            aria-invalid={Boolean(error)}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            maxLength={MAX_GOAL_CHARS}
            placeholder="e.g. Calculus for machine learning"
            className="bg-card dark:bg-card h-10 text-base md:text-base"
            disabled={created !== undefined}
            autoFocus
          />
          <Button type="submit" className="h-10 px-5" disabled={!goal.trim() || busy || failed.length > 0}>
            {busy && <Spinner aria-hidden="true" />}
            {busy ? (created ? "Reading files…" : "Starting…") : "Start"}
          </Button>
        </div>
        {error && <FieldError id={`${goalId}-error`} role="alert">{error}</FieldError>}
        <div className="flex items-start gap-2.5 pt-1">
          <Checkbox
            id={`${goalId}-project`}
            aria-describedby={`${goalId}-project-description`}
            checked={kind === "project"}
            onCheckedChange={(checked) => setKind(checked === true ? "project" : "lessons")}
            disabled={locked}
            className="mt-0.5"
          />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor={`${goalId}-project`} className="font-normal">
              Build it as a project in my own repository
            </FieldLabel>
            <FieldDescription id={`${goalId}-project-description`} className="text-[0.8125rem]">
              Milestones instead of lessons, in any language you have installed, each checked with <code className="font-mono text-xs">mivra check</code>.
            </FieldDescription>
          </div>
        </div>
        <fieldset className="flex flex-col gap-2 pt-2" disabled={locked}>
          <legend className={cn(EYEBROW, "mb-2")}>Placement</legend>
          <RadioGroup value={depth} onValueChange={(value) => setDepth(value as PlacementDepth)} disabled={locked} aria-label="Placement" className="gap-2">
            {depthChoices.map((choice) => (
              <div key={choice.value} className="flex items-start gap-2.5">
                <RadioGroupItem value={choice.value} id={`${goalId}-depth-${choice.value}`} aria-describedby={`${goalId}-depth-${choice.value}-description`} className="mt-0.5" />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor={`${goalId}-depth-${choice.value}`} className="font-normal">
                    {choice.label}
                  </FieldLabel>
                  <FieldDescription id={`${goalId}-depth-${choice.value}-description`} className="text-[0.8125rem]">
                    {choice.value === "skip" && kind === "project" ? "No quiz: Mivra only asks which language you'll use." : choice.description}
                  </FieldDescription>
                </div>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        <div className="flex flex-col gap-2 pt-2">
          <span className={EYEBROW}>Sources</span>
          <FieldDescription className="text-[0.8125rem]">Optional: a textbook or slides to build the course around. Read before the first question.</FieldDescription>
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
          {files.length > 0 && (
            <ul aria-label="Course sources" aria-live="polite" className="flex flex-col gap-1.5 text-sm">
              {files.map((item) => (
                <li key={item.key} className="bg-muted flex min-w-0 flex-col gap-0.5 rounded-md border py-1 pr-1 pl-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {item.status === "reading" ? (
                      <Spinner className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : item.status === "ready" ? (
                      <Check className="text-success size-3.5 shrink-0" aria-hidden />
                    ) : item.status === "failed" ? (
                      <CircleAlert className="text-destructive size-3.5 shrink-0" aria-hidden />
                    ) : (
                      <FileText className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate" title={item.name}>
                      {item.name}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-xs">
                      {item.status === "reading" ? "Reading…" : item.status === "ready" ? "Ready" : item.status === "failed" ? "Couldn't read" : ""}
                    </span>
                    {item.status !== "ready" && item.status !== "reading" && !busy && (
                      <Button type="button" variant="ghost" size="icon" className="size-6" aria-label={`Remove ${item.name}`} onClick={() => removeFile(item.key)}>
                        <X aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                  {item.error && <span className="text-destructive text-xs">{item.error}</span>}
                </li>
              ))}
            </ul>
          )}
          {fileError && (
            <p role="alert" className="text-destructive text-sm">
              {fileError}
            </p>
          )}
          {created && failed.length > 0 && !busy ? (
            <div role="alert" className="flex flex-col gap-2">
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
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
                <Paperclip aria-hidden="true" />
                Attach PDF or PowerPoint
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setPicker({ open: true, mode: "library" })}>
                <Library aria-hidden="true" />
                From library
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setPicker({ open: true, mode: "paste" })}>
                <ClipboardPaste aria-hidden="true" />
                Paste text
              </Button>
            </div>
          )}
          <SourcePickerDialog
            open={picker.open}
            onOpenChange={(open) => setPicker((p) => ({ ...p, open }))}
            initialMode={picker.mode}
            excludeIds={files.flatMap((f) => (f.kind === "library" ? [f.sourceId] : []))}
            onPickLibrary={addLibrarySource}
            onPasteText={addPastedText}
          />
        </div>
      </Field>
      <div className="flex justify-center">
        <ModelPicker state={modelPicker} disabled={busy} />
      </div>
      <Button type="button" variant="link" className="text-muted-foreground self-center" onClick={onFreeChat}>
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
export function CourseBar({ course, children, onUndo }: { course: CourseView; children?: ReactNode; onUndo?: () => Promise<string | undefined> }) {
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string>();
  const syllabus = course.syllabus;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="bg-sunken/60 shrink-0 border-b" aria-label="Course" role="region">
      <div className="mx-auto flex max-w-3xl items-center gap-x-2 gap-y-1 px-4 py-2 text-sm max-sm:flex-wrap">
        <GraduationCap className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <Badge variant="outline" className="border-border-strong bg-card shrink-0 font-mono text-[0.6875rem] font-medium tracking-[0.06em] uppercase">
          {course.status === "interviewing" ? "Placement interview" : course.status === "complete" ? "Complete" : "In progress"}
        </Badge>
        {course.kind === "project" && (
          <Badge variant="outline" className="border-border-strong bg-card shrink-0 font-mono text-[0.6875rem] font-medium tracking-[0.06em] uppercase">
            Project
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
