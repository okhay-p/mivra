import { Spinner } from "@/components/ui/spinner";
import type { ArtifactView, CourseLessonsView, LessonView } from "@mivra/protocol";
import { Check, CircleDashed, CornerUpLeft, HelpCircle, Pencil } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { MODEL_CHANGED, MODEL_TASKS_CHANGED, OPEN_SETTINGS, PROVIDERS_CHANGED, finishLesson, getLesson, getModelTasks, retryLesson, type ModelTaskView } from "./api.js";
import { ArtifactPart } from "./artifacts/ArtifactPart.js";
import { MilestoneCourseContext, MilestonePracticeContext } from "./artifacts/ProjectMilestone.js";
import { mergeViews } from "./chat-artifacts.js";
import { MathText } from "./MathText.js";
import { modelLabel, useModelPicker } from "./ModelPicker.js";

/**
 * Follows a lesson on the server: loads it, then keeps asking for the next change, which the server
 * holds until something does change. Sections appear as soon as they are written (ADR-011).
 */
export function useLesson(lessonId: string) {
  const [lesson, setLesson] = useState<LessonView>();
  const [error, setError] = useState<string>();
  const revision = useRef<string | undefined>(undefined);

  const apply = useCallback((value: { lesson: LessonView; revision: string }) => {
    revision.current = value.revision;
    setLesson(value.lesson);
    setError(undefined);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    revision.current = undefined;
    setLesson(undefined);
    void (async () => {
      let failures = 0;
      while (!controller.signal.aborted) {
        const result = await getLesson(lessonId, revision.current, controller.signal);
        if (controller.signal.aborted) return;
        if (result.ok) {
          failures = 0;
          apply(result.value);
          // A finished lesson is frozen: nothing more will change.
          if (result.value.lesson.status === "finished") return;
        } else {
          setError(result.error);
          await new Promise((r) => setTimeout(r, Math.min(10_000, 1000 * 2 ** failures++)));
        }
      }
    })();
    return () => controller.abort();
  }, [lessonId, apply]);

  return { lesson, error, apply };
}

/**
 * The model label for a lesson's header: the model recorded on its run once generation has started,
 * or the lesson task's effective model from Settings before any run exists.
 */
function useLessonModel(lesson: LessonView | undefined) {
  const picker = useModelPicker();
  // A failed lesson is carried on by the lesson model as it is now, not the one that wrote its earlier sections.
  const recorded = lesson?.status === "failed" ? null : (lesson?.model ?? null);
  const needsTask = Boolean(lesson && !recorded);
  const [taskModel, setTaskModel] = useState<string>();

  useEffect(() => {
    if (!needsTask) return;
    let stale = false;
    let seq = 0;
    const load = () => {
      const id = ++seq;
      void getModelTasks().then((result) => {
        if (stale || id !== seq || !result.ok) return;
        const task = result.value.find((t) => t.id === "lesson");
        if (task) setTaskModel(task.effective.model);
      });
    };
    const onTask = (event: Event) => {
      const task = (event as CustomEvent<ModelTaskView | undefined>).detail;
      if (!task) return load();
      if (task.id !== "lesson") return;
      seq++;
      setTaskModel(task.effective.model);
    };
    load();
    window.addEventListener(MODEL_CHANGED, load);
    window.addEventListener(MODEL_TASKS_CHANGED, onTask);
    window.addEventListener(PROVIDERS_CHANGED, load);
    return () => {
      stale = true;
      window.removeEventListener(MODEL_CHANGED, load);
      window.removeEventListener(MODEL_TASKS_CHANGED, onTask);
      window.removeEventListener(PROVIDERS_CHANGED, load);
    };
  }, [needsTask]);

  const id = recorded || taskModel;
  return id ? modelLabel(id, picker.view?.models, picker.view?.providers) : undefined;
}

/** How the topic list announces a lesson's state to a screen reader. */
function statusLabel(status: LessonView["status"] | undefined) {
  if (status === "finished") return " (finished)";
  if (status === "generating") return " (being written)";
  if (status === "failed") return " (stopped)";
  return status ? " (started)" : " (not started)";
}

/** The syllabus as a list of topics, each marked with where its lesson stands. */
export function TopicList({
  lessons,
  selectedId,
  onSelect,
}: {
  lessons: CourseLessonsView;
  selectedId: string | undefined;
  onSelect: (lessonId: string) => void;
}) {
  return (
    <nav aria-label="Lessons">
      <ol className="flex flex-col gap-1 text-sm">
        {lessons.topics.map((topic, i) => {
          const status = topic.lesson?.status;
          return (
            <li key={topic.topicId}>
              <button
                type="button"
                disabled={!topic.lesson}
                aria-current={topic.lesson?.id === selectedId ? "page" : undefined}
                onClick={() => topic.lesson && onSelect(topic.lesson.id)}
                className={cn(
                  "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left",
                  topic.lesson ? "hover:bg-accent" : "text-muted-foreground cursor-default",
                  topic.lesson?.id === selectedId && "bg-accent font-medium",
                )}
              >
                <span className="mt-0.5 shrink-0" aria-hidden>
                  {status === "finished" ? (
                    <Check className="text-success size-4" />
                  ) : status === "generating" ? (
                    <Spinner aria-hidden="true" />
                  ) : (
                    <CircleDashed className="size-4" />
                  )}
                </span>
                <span className="min-w-0 wrap-anywhere">
                  {i + 1}. {topic.title}
                  <span className="sr-only">{statusLabel(status)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * One lesson as a page: its sections in order, placeholders for those still being written, and the
 * way on once every check is answered.
 */
export type LessonSection = LessonView["sections"][number];

export function LessonPage({
  lessonId,
  nextTopic,
  onFinished,
  onStartNext,
  onExplain,
  onChange,
  onPracticeMilestone,
  onLoaded,
  onOpenSection,
  focusSectionId,
  courseComplete = false,
}: {
  lessonId: string;
  /** Whether the learner has reached the end of the syllabus. */
  courseComplete?: boolean;
  /** Opens an earlier lesson at one of its sections, from a link back. */
  onOpenSection?: (lessonId: string, sectionId: string) => void;
  /** Scrolls to this section once the lesson has loaded. */
  focusSectionId?: string;
  /** Ask the tutor about a section; the lesson stays as it is. */
  onExplain?: (section: LessonSection) => void;
  /** Ask the tutor to change a section, which makes a new version. */
  onChange?: (section: LessonSection) => void;
  /** Ask the tutor for a focused practice drill on a failed project milestone. */
  onPracticeMilestone?: (prompt: string) => void;
  /** The lesson as last loaded, for the tutor drawer. */
  onLoaded?: (lesson: LessonView) => void;
  /** The topic after this one, if it has no lesson yet. */
  nextTopic: { id: string; title: string } | undefined;
  onFinished: () => void;
  onStartNext: (topicId: string) => Promise<void>;
}) {
  const { lesson, error, apply } = useLesson(lessonId);
  const lessonModel = useLessonModel(lesson);
  const [updatedViews, setUpdatedViews] = useState<Record<string, ArtifactView>>({});
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;
  useEffect(() => {
    if (lesson) loaded.current?.(lesson);
  }, [lesson]);
  const hasLesson = Boolean(lesson);
  useEffect(() => {
    if (!hasLesson || !focusSectionId) return;
    const target = document.getElementById(`section-${focusSectionId}`);
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  }, [hasLesson, focusSectionId]);

  if (!lesson) {
    return error ? <p className="text-destructive m-auto p-6">{error}</p> : <p className="text-muted-foreground m-auto flex items-center gap-2 p-6" role="status"><Spinner aria-hidden="true" /> Loading the lesson…</p>;
  }

  const generating = lesson.status === "generating";
  const changeable = lesson.status === "ready";
  const changed = new Set(lesson.changedSectionIds);
  const pending = lesson.outline ? lesson.outline.sections.slice(lesson.sections.length) : [];
  const modelLine = lesson.status === "failed"
    ? `Lesson model: ${lessonModel}`
    : lesson.model
      ? generating
        ? `Writing with ${lessonModel}`
        : `Written by ${lessonModel}`
      : `Will be written by ${lessonModel}`;
  const run = async (action: () => Promise<{ ok: true; value: { lesson: LessonView; revision: string } } | { ok: false; error: string }>) => {
    setBusy(true);
    setActionError(undefined);
    const result = await action();
    setBusy(false);
    if (result.ok) apply(result.value);
    else setActionError(result.error);
    return result.ok;
  };

  return (
    <MilestoneCourseContext.Provider value={lesson.courseId}>
    <MilestonePracticeContext.Provider value={onPracticeMilestone}>
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 pb-16" aria-busy={generating} aria-labelledby="lesson-title">
      <header className="flex flex-col gap-1">
        <p className="text-muted-foreground text-sm">Lesson {lesson.position + 1}</p>
        <h2 id="lesson-title" className="font-heading text-2xl font-semibold">
          {lesson.outline?.title ?? lesson.topicTitle}
        </h2>
        {lessonModel && (
          <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs" data-lesson-model>
            <span>{modelLine}</span>
            <span aria-hidden="true">·</span>
            <Button
              type="button"
              variant="link"
              size="xs"
              className="text-muted-foreground hover:text-foreground h-auto p-0 text-xs font-normal"
              onClick={() => window.dispatchEvent(new Event(OPEN_SETTINGS))}
            >
              Model settings
            </Button>
          </p>
        )}
        {lesson.status === "finished" && <p className="text-muted-foreground text-sm">Finished. This lesson won't change.</p>}
        {lesson.changeReason && lesson.version && lesson.version > 1 && (
          <p className="text-muted-foreground text-sm" role="status">
            Version {lesson.version}: {lesson.changeReason}
          </p>
        )}
      </header>

      {!lesson.outline && generating && (
        <p className="text-muted-foreground flex items-center gap-2" role="status">
          <Spinner aria-hidden="true" /> Planning the lesson…
        </p>
      )}

      {lesson.sections.map((section) => (
        <section
          key={section.id}
          id={`section-${section.id}`}
          tabIndex={-1}
          aria-label={section.title}
          data-changed={changed.has(section.id) || undefined}
          className={cn("group flex min-w-0 flex-col gap-2", changed.has(section.id) && "bg-muted/60 -mx-3 rounded-lg px-3 py-2")}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-heading text-lg font-medium">{section.title}</h3>
            {changed.has(section.id) && <Badge variant="secondary">Changed in v{lesson.version}</Badge>}
            {(onExplain || (onChange && changeable)) && (
              <div className="ml-auto flex gap-1">
                {onExplain && (
                  <Button variant="ghost" size="xs" onClick={() => onExplain(section)} aria-label={`Explain: ${section.title}`}>
                    <HelpCircle aria-hidden /> Explain
                  </Button>
                )}
                {onChange && changeable && (
                  <Button variant="ghost" size="xs" onClick={() => onChange(section)} aria-label={`Change: ${section.title}`}>
                    <Pencil aria-hidden /> Change
                  </Button>
                )}
              </div>
            )}
          </div>
          {section.kind === "prose" ? (
            <>
              {section.revisits.length > 0 && (
                <ul className="flex flex-wrap gap-2 text-sm" aria-label="Revisits">
                  {section.revisits.map((link) => (
                    <li key={link.sectionId}>
                      <Button
                        variant="outline"
                        size="xs"
                        className="h-auto min-h-6 max-w-full py-1 text-left whitespace-normal"
                        onClick={() => onOpenSection?.(link.lessonId, link.sectionId)}
                        disabled={!onOpenSection}
                      >
                        <CornerUpLeft aria-hidden /> {link.lessonTitle}: {link.title}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <MathText text={section.markdown} citations />
            </>
          ) : (
            <ArtifactPart
              data={(section.artifact as { id?: string })?.id ? (updatedViews[(section.artifact as { id: string }).id] ?? section.artifact) : section.artifact}
              replyInProgress={false}
              onUpdate={(view) => setUpdatedViews((prev) => mergeViews(prev, { [view.id]: view }))}
              onRefresh={async () => {
                const result = await getLesson(lessonId);
                if (result.ok) apply(result.value);
              }}
            />
          )}
        </section>
      ))}

      {generating &&
        pending.map((section, i) => (
          <section key={`pending-${i}`} aria-label={`${section.title} (being written)`} className="flex flex-col gap-2">
            <h3 className="font-heading text-muted-foreground text-lg font-medium">{section.title}</h3>
            {i === 0 ? (
              <>
                <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status">
                  <Spinner aria-hidden="true" /> Writing…
                </p>
                <Skeleton className="h-16 w-full" />
              </>
            ) : (
              <Skeleton className="h-4 w-1/3" />
            )}
          </section>
        ))}

      {lesson.status === "failed" && (
        <Alert variant="destructive">
          <AlertTitle>{lesson.error}</AlertTitle>
          <AlertDescription>
            <p>The sections above are kept. Mivra can carry on from here{lesson.errorAction === "lesson-model" ? " once the lesson model can be used" : ""}.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {lesson.errorAction === "lesson-model" && (
                <Button size="sm" variant="outline" onClick={() => window.dispatchEvent(new Event(OPEN_SETTINGS))}>
                  Lesson model settings
                </Button>
              )}
              <Button size="sm" disabled={busy} onClick={() => void run(() => retryLesson(lessonId))}>
                Continue writing
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      {(lesson.status === "ready" || lesson.status === "finished") && (
        <footer className="flex flex-col gap-3 border-t pt-4" aria-live="polite">
          {lesson.status === "ready" ? (
            <>
              <p className="text-muted-foreground text-sm">
                {lesson.checks.answered} of {lesson.checks.total} checks answered.
                {!lesson.canFinish &&
                  (lesson.sections.some((s) => s.kind === "artifact" && (s.artifact as { kind?: string }).kind === "project_milestone")
                    ? " Answer every check and run mivra check on the milestone to finish; it doesn't have to pass."
                    : " Answer every check to finish; your score doesn't matter.")}
              </p>
              <Button
                className="self-start"
                disabled={!lesson.canFinish || busy}
                onClick={async () => {
                  if (await run(() => finishLesson(lessonId))) onFinished();
                }}
              >
                Finish lesson
              </Button>
            </>
          ) : !nextTopic ? (
            courseComplete ? <p className="font-medium">You've reached the end of the syllabus.</p> : null
          ) : (
            <Button
              className="h-auto min-h-9 max-w-full self-start text-left whitespace-normal"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onStartNext(nextTopic.id);
                setBusy(false);
              }}
            >
              Next lesson: {nextTopic.title}
            </Button>
          )}
          {actionError && <p className="text-destructive text-sm">{actionError}</p>}
        </footer>
      )}
      {error && <p className="text-destructive text-sm">{error}</p>}
    </article>
    </MilestonePracticeContext.Provider>
    </MilestoneCourseContext.Provider>
  );
}
