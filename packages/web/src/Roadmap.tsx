import type { CourseKind, MasteryStatus, RoadmapAssertion, RoadmapDerivedStatus, RoadmapNodeView, RoadmapView } from "@mivra/protocol";
import { ArrowRight, ArrowUpRight, Check, CircleCheck, CircleDashed, CircleDot, Clock, HelpCircle, Info, Link2, MessagesSquare, Pencil, Route, SkipForward, Unlink, Undo2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { getRoadmap, startCourse, undoRoadmapChange, updateRoadmapNode } from "./api.js";
import type { StartedCourse } from "./Course.js";
import { CourseIcon } from "./CourseIcon.js";
import { MASTERY_ICON, MASTERY_LABEL, MasteryBadge } from "./Mastery.js";
import { EYEBROW, PAPER_SHEET, PAPER_SHEET_HEADER, PAPER_SHEET_TITLE, SEGMENTED, segment } from "./paper.js";
import { prerequisitesByNode, roadmapTiers } from "./roadmap-layout.js";

/** A course the learner could link to a roadmap node: one not linked to any node yet. */
export interface LinkableCourse {
  courseId: string;
  title: string;
  icon?: string | null;
}

/** What the roadmap asks of the app's chat, which lives in App.tsx. */
export interface RoadmapChatOptions {
  /** Called whenever the chat settles, e.g. to pick up a roadmap the interview has just written. */
  onSettled: () => void;
  /** Folds away the placement interview, up to and including this reply. */
  foldThroughMessageId?: string | null;
  placeholder?: string;
  /** Text to put in the message box, sent at once if `send`. Applied once; `onPromptUsed` clears it. */
  prompt?: { text: string; send: boolean; nonce: number };
  onPromptUsed?: () => void;
}

/** A roadmap's placement is stale after this many days (ADR-019), as the server's tutor instructions count it. */
const STALE_DAYS = 90;
const DAY_MS = 86_400_000;

/** "Planned 4 months ago" once a roadmap's placement is stale, or undefined while it is fresh. */
export function stalePlacementLabel(date: string | undefined, now: Date = new Date()): string | undefined {
  if (!date) return undefined;
  const days = Math.floor((now.getTime() - Date.parse(date)) / DAY_MS);
  if (!Number.isFinite(days) || days <= STALE_DAYS) return undefined;
  if (days < 365) return `Planned ${Math.floor(days / 30)} months ago`;
  const years = Math.floor(days / 365);
  return `Planned ${years === 1 ? "a year" : `${years} years`} ago`;
}

const STATUS_LABEL: Record<RoadmapDerivedStatus, string> = { not_started: "Not started", in_progress: "In progress", done: "Done" };
const STATUS_ICON = { not_started: CircleDashed, in_progress: CircleDot, done: CircleCheck } as const;
// Grading colours only (ADR-008): a finished course is a success; the rest stay muted.
const STATUS_CLASS: Record<RoadmapDerivedStatus, string> = {
  not_started: "border-border text-muted-foreground border-dashed",
  in_progress: "border-border-strong text-foreground",
  done: "border-success/40 bg-success/10 text-success",
};
const ASSERTION_LABEL: Record<NonNullable<RoadmapAssertion>, string> = { known: "Known", skipped: "Skipped" };
const KIND_LABEL = { lessons: "Lessons", project: "Project" } as const;
const MONO_BADGE = "border-border-strong bg-card font-mono text-[0.6875rem] font-medium tracking-[0.06em] uppercase";

function StatusBadge({ status }: { status: RoadmapDerivedStatus }) {
  const Icon = STATUS_ICON[status];
  return (
    <Badge variant="outline" className={STATUS_CLASS[status]} data-status={status}>
      <Icon aria-hidden />
      {STATUS_LABEL[status]}
    </Badge>
  );
}

function AssertionBadge({ assertion }: { assertion: NonNullable<RoadmapAssertion> }) {
  return (
    <Badge variant="secondary" className={cn(assertion === "skipped" && "text-muted-foreground")} data-assertion={assertion}>
      {assertion === "known" ? <Check aria-hidden /> : <SkipForward aria-hidden />}
      {ASSERTION_LABEL[assertion]}
    </Badge>
  );
}

/**
 * A roadmap's session (ADR-019): its domain-level placement interview runs as a chat; once the tutor writes the
 * roadmap, the page becomes the roadmap in layered tiers and the chat moves into a drawer.
 */
export function RoadmapSession({
  sessionId,
  courses,
  linkedCoursesKey,
  renderChat,
  onChanged,
  onOpenSession,
  onStartedCourse,
}: {
  sessionId: string;
  /** Courses not linked to any roadmap node yet. */
  courses: LinkableCourse[];
  /**
   * Changes whenever a course linked to this roadmap is renamed or deleted elsewhere (say, from the sidebar), so the
   * roadmap reloads rather than show a course that's gone.
   */
  linkedCoursesKey?: string;
  renderChat: (options: RoadmapChatOptions) => ReactNode;
  /** The roadmap's title or its links changed, so the sidebar should reload. */
  onChanged: () => void;
  onOpenSession: (sessionId: string) => void;
  onStartedCourse?: (started: StartedCourse) => void;
}) {
  const [roadmap, setRoadmap] = useState<RoadmapView>();
  const [error, setError] = useState<string>();
  const [tutorOpen, setTutorOpen] = useState(false);
  // When the tutor was last opened: a press that began before it (say on Explain, while the drawer was closing)
  // mustn't close the drawer its click has just reopened, as beside a lesson (ADR-011).
  const openedAt = useRef(0);
  const openTutor = () => {
    openedAt.current = performance.now();
    setTutorOpen(true);
  };
  const [prompt, setPrompt] = useState<RoadmapChatOptions["prompt"]>();
  // Each prompt gets a new nonce, so a chat that stayed mounted applies a repeat of the last one too.
  const promptNonce = useRef(0);
  const ask = (text: string, send: boolean) => {
    setPrompt({ text, send, nonce: ++promptNonce.current });
    openTutor();
  };
  const active = roadmap?.status === "active";
  // Ctrl+K (or ⌘K) opens and closes the tutor beside the roadmap.
  useEffect(() => {
    if (!active) return;
    const toggle = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openedAt.current = performance.now();
        setTutorOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [active]);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const wasInterviewing = useRef(false);

  // Only the latest request lands, so a slow older one can't overwrite newer state.
  const latestRequest = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++latestRequest.current;
    const found = await getRoadmap(sessionId);
    if (request !== latestRequest.current) return;
    if (!found.ok) return setError(found.error);
    setError(undefined);
    // The interview's reply wrote the roadmap and its title: the sidebar and header follow.
    if (wasInterviewing.current && found.value.status !== "interviewing") changed.current();
    wasInterviewing.current = found.value.status === "interviewing";
    setRoadmap(found.value);
  }, [sessionId]);
  useEffect(() => {
    void refresh();
  }, [refresh, linkedCoursesKey]);

  if (error) return <p className="text-destructive m-auto p-6 text-center">{error}</p>;
  if (!roadmap) return null;

  if (roadmap.status === "interviewing") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <RoadmapBar roadmap={roadmap} />
        {renderChat({ onSettled: () => void refresh() })}
      </div>
    );
  }

  const stale = stalePlacementLabel(roadmap.placementSummary?.date);
  const refreshPrompt = `My roadmap was ${stale?.toLowerCase() ?? "planned a while ago"}. Please refresh the steps I haven't started, keeping the ones I've started as they are.`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <RoadmapBar roadmap={roadmap}>
        {stale && (
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            title="Ask the tutor to refresh the steps you haven't started"
            onClick={() => ask(refreshPrompt, true)}
            data-stale-placement
          >
            <Clock aria-hidden />
            {stale}
            <span className="max-sm:hidden">· Refresh</span>
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={openTutor} data-tutor-trigger>
          <MessagesSquare aria-hidden /> Tutor
        </Button>
      </RoadmapBar>
      {roadmap.change?.source === "tutor" && (
        <RoadmapChangeBanner
          key={roadmap.change.version}
          roadmap={roadmap}
          onUndone={(next) => {
            setRoadmap(next);
            changed.current();
          }}
        />
      )}
      <RoadmapGraph
        roadmap={roadmap}
        courses={courses}
        onUpdated={(next, linksChanged) => {
          setRoadmap(next);
          if (linksChanged) changed.current();
        }}
        onOpenSession={onOpenSession}
        onStartedCourse={onStartedCourse}
        onExplain={(node) => ask(`Explain "${node.title}": what it covers and how it fits my roadmap.`, true)}
        onChange={(node) => ask(`Change "${node.title}": `, false)}
      />
      <Sheet open={tutorOpen} onOpenChange={setTutorOpen}>
        <SheetContent
          className="flex w-full flex-col gap-0 p-0 sm:max-w-lg"
          onPointerDownOutside={(e) => {
            if (e.detail.originalEvent.timeStamp < openedAt.current) e.preventDefault();
          }}
        >
          <SheetHeader className="border-b">
            <SheetTitle className="font-heading">Tutor</SheetTitle>
            <SheetDescription>
              Ask anything and the roadmap stays as it is, or ask for a change to the steps you haven't started. <kbd className="text-xs">Ctrl K</kbd> opens and closes this.
            </SheetDescription>
          </SheetHeader>
          {renderChat({
            onSettled: () => void refresh(),
            foldThroughMessageId: roadmap.interviewMessageId,
            placeholder: "Ask the tutor…",
            prompt,
            onPromptUsed: () => setPrompt(undefined),
          })}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** The tutor's latest change and its reason, with Undo while none of the steps it touched has started (ADR-019). */
function RoadmapChangeBanner({ roadmap, onUndone }: { roadmap: RoadmapView; onUndone: (roadmap: RoadmapView) => void }) {
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string>();
  const change = roadmap.change!;
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-3" data-roadmap-change>
      <div role="status" className="bg-muted/60 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm">
        <p className="min-w-0 flex-1 wrap-anywhere">
          <span className="font-medium">Mivra changed the roadmap (version {change.version}):</span> {change.reason}
          {change.removedTitles.length > 0 && <span className="text-muted-foreground"> Removed: {change.removedTitles.join(", ")}.</span>}
        </p>
        {change.canUndo ? (
          <Button
            size="xs"
            variant="outline"
            disabled={undoing}
            onClick={async () => {
              setUndoing(true);
              setError(undefined);
              const result = await undoRoadmapChange(roadmap.id, change.version);
              setUndoing(false);
              if (!result.ok) return setError(result.error);
              onUndone(result.value);
            }}
          >
            {undoing ? <Spinner aria-hidden /> : <Undo2 aria-hidden />}
            Undo
          </Button>
        ) : (
          <span className="text-muted-foreground text-xs">A step it changed has started, so it can't be undone.</span>
        )}
        {error && (
          <p role="alert" className="text-destructive basis-full">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function RoadmapBar({ roadmap, children }: { roadmap: RoadmapView; children?: ReactNode }) {
  const done = roadmap.nodes.filter((n) => n.status === "done").length;
  return (
    <div className="bg-sunken/60 shrink-0 border-b" role="region" aria-label="Roadmap">
      <div className="mx-auto flex max-w-5xl items-center gap-x-2 gap-y-1 px-4 py-2 text-sm max-sm:flex-wrap">
        <Route className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <Badge variant="outline" className={cn(MONO_BADGE, "shrink-0")}>
          {roadmap.status === "interviewing" ? "Placement interview" : "Roadmap"}
        </Badge>
        {(roadmap.authoredBy || roadmap.origin === "external") && (
          <Badge variant="outline" className={cn(MONO_BADGE, "text-muted-foreground shrink-0")}>
            {roadmap.authoredBy ? `By ${roadmap.authoredBy}` : "External"}
          </Badge>
        )}
        {roadmap.status === "active" && (
          <span className="text-muted-foreground tabular-nums">
            {done} of {roadmap.nodes.length} done
          </span>
        )}
        {children && <div className="ml-auto flex shrink-0 gap-2">{children}</div>}
      </div>
    </div>
  );
}

/**
 * The roadmap drawn as layered topological tiers (ADR-019): every recommended prerequisite sits in a tier above the
 * steps that build on it. Prerequisites are advice, never locks: every step can be opened and acted on.
 */
export function RoadmapGraph({
  roadmap,
  courses,
  onUpdated,
  onOpenSession,
  onStartedCourse,
  onExplain,
  onChange,
}: {
  roadmap: RoadmapView;
  courses: LinkableCourse[];
  /** The server's roadmap after a node changed; `linksChanged` when a course was linked or unlinked. */
  onUpdated: (roadmap: RoadmapView, linksChanged: boolean) => void;
  onOpenSession: (sessionId: string) => void;
  onStartedCourse?: (started: StartedCourse) => void;
  /** Ask the tutor about a step; the roadmap stays as it is. */
  onExplain?: (node: RoadmapNodeView) => void;
  /** Ask the tutor to change a step that hasn't started, which makes a new version. */
  onChange?: (node: RoadmapNodeView) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  // Highlighted while the tutor's change is the latest version, as a lesson highlights its changed sections.
  const changedKeys = new Set(roadmap.change?.source === "tutor" ? roadmap.change.changedNodeKeys : []);
  const tiers = roadmapTiers(roadmap.nodes, roadmap.edges);
  const prerequisites = prerequisitesByNode(roadmap.nodes, roadmap.edges);
  const selected = roadmap.nodes.find((n) => n.id === selectedId);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="roadmap-scroll">
      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6">
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground wrap-anywhere">
            <span className="text-foreground font-medium">Your goal:</span> {roadmap.goal}
          </p>
          <p className="text-muted-foreground text-[0.8125rem]">Steps higher up are recommended first, but you can take any step whenever you like.</p>
        </div>
        <ol className="flex flex-col" aria-label="Roadmap tiers">
          {tiers.map((tier, t) => (
            <li key={t} className="relative flex gap-3 pb-6 last:pb-0" data-tier={t + 1}>
              {/* The rail joining one tier to the next. */}
              <div className="flex shrink-0 flex-col items-center" aria-hidden>
                <span className="bg-sunken text-muted-foreground ring-border-strong grid size-7 place-items-center rounded-full font-mono text-[0.75rem] font-medium ring-1 ring-inset">
                  {t + 1}
                </span>
                {t < tiers.length - 1 && <span className="border-border-strong mt-1 w-px flex-1 border-l border-dashed" />}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <p className={cn(EYEBROW, "pt-1.5")}>{t === 0 ? "Start here" : `Tier ${t + 1}`}</p>
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={`Tier ${t + 1}`}>
                  {tier.map((node) => (
                    <li key={node.id} className="min-w-0">
                      <NodeCard
                        node={node}
                        prerequisites={prerequisites.get(node.nodeKey) ?? []}
                        changedIn={changedKeys.has(node.nodeKey) ? roadmap.change!.version : undefined}
                        onOpen={() => setSelectedId(node.id)}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <NodeSheet
        roadmap={roadmap}
        node={selected}
        prerequisites={prerequisites}
        courses={courses}
        onClose={() => setSelectedId(undefined)}
        onSelect={setSelectedId}
        onUpdated={onUpdated}
        onOpenSession={onOpenSession}
        onStartedCourse={onStartedCourse}
        onExplain={
          onExplain &&
          ((node) => {
            setSelectedId(undefined);
            onExplain(node);
          })
        }
        onChange={
          onChange &&
          ((node) => {
            setSelectedId(undefined);
            onChange(node);
          })
        }
      />
    </div>
  );
}

function NodeCard({
  node,
  prerequisites,
  changedIn,
  onOpen,
}: {
  node: RoadmapNodeView;
  prerequisites: RoadmapNodeView[];
  /** The version whose tutor change added or changed this step, while it is the latest. */
  changedIn?: number;
  onOpen: () => void;
}) {
  const concepts = Object.entries(node.conceptState);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      data-node-key={node.nodeKey}
      data-changed={changedIn !== undefined || undefined}
      aria-label={`${node.title}: ${STATUS_LABEL[node.status]}${node.assertion ? `, ${ASSERTION_LABEL[node.assertion]}` : ""}${changedIn !== undefined ? `, changed in version ${changedIn}` : ""}`}
      className={cn(
        "bg-card border-border-strong shadow-paper flex h-full w-full min-w-0 flex-col gap-2 rounded-xl border p-4 text-left transition-colors outline-none",
        "hover:bg-accent/40 focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        node.status === "done" && "border-success/40",
        node.assertion === "skipped" && "opacity-70",
        changedIn !== undefined && "bg-muted/60 ring-border-strong ring-1",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={MONO_BADGE}>
          {KIND_LABEL[node.suggestedKind]}
        </Badge>
        <StatusBadge status={node.status} />
        {node.assertion && <AssertionBadge assertion={node.assertion} />}
        {changedIn !== undefined && <Badge variant="secondary">Changed in v{changedIn}</Badge>}
      </div>
      <p className="font-heading text-[1.0625rem] leading-snug font-medium wrap-anywhere">{node.title}</p>
      <p className="text-muted-foreground line-clamp-2 text-[0.8125rem] wrap-anywhere">{node.goal}</p>
      {prerequisites.length > 0 && (
        <p className="text-muted-foreground line-clamp-2 text-xs wrap-anywhere">
          <span className="font-medium">Recommended before:</span> {prerequisites.map((p) => p.title).join(", ")}
        </p>
      )}
      {concepts.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Concept mastery">
          {concepts.slice(0, 3).map(([concept, summary]) => (
            <ConceptChip key={concept} concept={concept} status={summary.status} />
          ))}
          {concepts.length > 3 && <span className="text-muted-foreground text-xs">+{concepts.length - 3}</span>}
        </div>
      )}
      {node.course && (
        <p className="text-muted-foreground mt-auto flex min-w-0 items-center gap-1.5 pt-1 text-xs">
          <CourseIcon icon={node.course.icon} className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{node.course.title}</span>
        </p>
      )}
    </button>
  );
}

/** A seed concept and the learner's mastery of it, compact enough for a card: the status's icon and colour, then the name. */
function ConceptChip({ concept, status }: { concept: string; status: MasteryStatus }) {
  const Icon = MASTERY_ICON[status];
  return (
    <Badge variant="outline" className={cn("max-w-full", MASTERY_CHIP_CLASS[status])} data-mastery={status} title={`${concept}: ${MASTERY_LABEL[status]}`}>
      <Icon aria-hidden />
      <span className="truncate">{concept}</span>
      <span className="sr-only">: {MASTERY_LABEL[status]}</span>
    </Badge>
  );
}

// Grading colours only (ADR-008), as on the mastery badges.
const MASTERY_CHIP_CLASS: Record<MasteryStatus, string> = {
  strength: "border-success/40 bg-success/10 text-success",
  focus: "border-destructive/40 bg-destructive/10 text-destructive",
  practicing: "border-border-strong text-muted-foreground",
  unsure: "border-border-strong text-muted-foreground border-dashed",
  not_started: "border-border text-muted-foreground border-dashed",
};

type Busy = "known" | "skipped" | "clear" | "link" | "unlink" | "start";

function NodeSheet({
  roadmap,
  node,
  prerequisites: prerequisitesByKey,
  courses,
  onClose,
  onSelect,
  onUpdated,
  onOpenSession,
  onStartedCourse,
  onExplain,
  onChange,
}: {
  roadmap: RoadmapView;
  node: RoadmapNodeView | undefined;
  /** Every node's recommended prerequisites, by node key. */
  prerequisites: Map<string, RoadmapNodeView[]>;
  courses: LinkableCourse[];
  onClose: () => void;
  onSelect: (nodeId: string) => void;
  onUpdated: (roadmap: RoadmapView, linksChanged: boolean) => void;
  onOpenSession: (sessionId: string) => void;
  onStartedCourse?: (started: StartedCourse) => void;
  onExplain?: (node: RoadmapNodeView) => void;
  onChange?: (node: RoadmapNodeView) => void;
}) {
  const languageId = useId();
  const [busy, setBusy] = useState<Busy>();
  const [error, setError] = useState<string>();
  const defaultLanguage = roadmap.placementSummary?.preferredLanguage ?? "";
  const [kind, setKind] = useState<CourseKind>(node?.suggestedKind ?? "lessons");
  const [placement, setPlacement] = useState<"inherit" | "quick">("inherit");
  const [language, setLanguage] = useState(defaultLanguage);
  // Kept while the sheet slides shut, so its content doesn't vanish mid-animation.
  const [shown, setShown] = useState(node);
  const lastNodeId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (node) {
      setShown(node);
      if (node.id !== lastNodeId.current) {
        lastNodeId.current = node.id;
        setKind(node.suggestedKind);
        setPlacement("inherit");
        setLanguage(defaultLanguage);
      }
    }
    setError(undefined);
  }, [node, defaultLanguage]);
  const current = node ?? shown;
  // From the node still shown, so the list doesn't empty while the sheet slides shut.
  const prerequisites = (current && prerequisitesByKey.get(current.nodeKey)) ?? [];

  const patch = async (action: Busy, body: { assertion?: RoadmapAssertion; courseId?: string | null }) => {
    if (!current || busy) return;
    setBusy(action);
    setError(undefined);
    const result = await updateRoadmapNode(roadmap.id, current.id, body);
    setBusy(undefined);
    if (!result.ok) return setError(result.error);
    onUpdated(result.value, body.courseId !== undefined);
  };

  const startNodeCourse = async () => {
    if (!current || busy) return;
    setBusy("start");
    setError(undefined);
    const trimmedLang = language.trim();
    let preferredLanguage: string | null | undefined;
    if (kind === "project") {
      if (trimmedLang) preferredLanguage = trimmedLang;
      else if (defaultLanguage) preferredLanguage = null;
    }
    const result = await startCourse(current.goal, kind, placement, {
      roadmapNodeId: current.id,
      ...(preferredLanguage !== undefined ? { preferredLanguage } : {}),
    });
    setBusy(undefined);
    if (!result.ok) return setError(result.error);
    onClose();
    onStartedCourse?.({ session: result.value.session, goal: current.goal, documentIds: [] });
  };

  const unfinished = prerequisites.filter((p) => p.status !== "done" && p.assertion === null);
  const concepts = current?.conceptKeys ?? [];

  return (
    <Sheet open={Boolean(node)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className={cn("w-full overflow-y-auto sm:max-w-md", PAPER_SHEET)}>
        {current && (
          <>
            <SheetHeader className={PAPER_SHEET_HEADER}>
              <div className="flex flex-wrap items-center gap-1.5 pr-8">
                <Badge variant="outline" className={MONO_BADGE}>
                  {KIND_LABEL[current.suggestedKind]}
                </Badge>
                <StatusBadge status={current.status} />
                {current.assertion && <AssertionBadge assertion={current.assertion} />}
              </div>
              <SheetTitle className={cn(PAPER_SHEET_TITLE, "wrap-anywhere")}>{current.title}</SheetTitle>
              <SheetDescription className="wrap-anywhere">{current.goal}</SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-6 px-5 py-5 text-sm">
              <section className="flex flex-col gap-2" aria-labelledby="roadmap-node-prerequisites">
                <h3 id="roadmap-node-prerequisites" className={EYEBROW}>
                  Recommended before
                </h3>
                {prerequisites.length === 0 ? (
                  <p className="text-muted-foreground">Nothing: this is a good place to start.</p>
                ) : (
                  <>
                    <ul className="flex flex-col gap-1">
                      {prerequisites.map((p) => (
                        <li key={p.id} className="flex min-w-0 items-center gap-2">
                          <Button variant="link" size="sm" className="h-auto min-w-0 shrink justify-start p-0 text-left whitespace-normal wrap-anywhere" onClick={() => onSelect(p.id)}>
                            {p.title}
                          </Button>
                          <span className="ml-auto flex shrink-0 gap-1">
                            <StatusBadge status={p.status} />
                            {p.assertion && <AssertionBadge assertion={p.assertion} />}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground text-[0.8125rem]" role="note">
                      {unfinished.length > 0
                        ? "Some recommended steps aren't done yet. That's advice, not a lock: you can still take this step now."
                        : "You've covered what's recommended first."}
                    </p>
                  </>
                )}
              </section>

              {concepts.length > 0 && (
                <section className="flex flex-col gap-2" aria-labelledby="roadmap-node-concepts">
                  <h3 id="roadmap-node-concepts" className={EYEBROW}>
                    Concepts
                  </h3>
                  <ul className="flex flex-col gap-1.5" aria-label="Concepts in this step">
                    {concepts.map((concept) => {
                      const summary = current.conceptState[concept];
                      return (
                        <li key={concept} className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 wrap-anywhere">{concept}</span>
                          <span className="ml-auto shrink-0">
                            {summary ? <MasteryBadge status={summary.status} /> : <span className="text-muted-foreground text-xs">No answers yet</span>}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              <section className="flex flex-col gap-2" aria-labelledby="roadmap-node-course">
                <h3 id="roadmap-node-course" className={EYEBROW}>
                  Course
                </h3>
                {current.course ? (
                  <div className="bg-sunken/60 flex flex-col gap-2 rounded-lg border p-3">
                    <p className="flex min-w-0 items-center gap-2 font-medium">
                      <CourseIcon icon={current.course.icon} className="size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 wrap-anywhere">{current.course.title}</span>
                    </p>
                    {current.course.topicCount > 0 && (
                      <p className="text-muted-foreground text-xs tabular-nums">
                        {current.course.lessonsFinished} of {current.course.topicCount} {current.course.kind === "project" ? "milestones" : "lessons"} finished
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => onOpenSession(current.course!.sessionId)}>
                        Open course <ArrowUpRight aria-hidden />
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy !== undefined} onClick={() => void patch("unlink", { courseId: null })}>
                        {busy === "unlink" ? <Spinner aria-hidden /> : <Unlink aria-hidden />}
                        Unlink course
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {unfinished.length > 0 && (
                      <div
                        role="note"
                        data-prerequisite-warning
                        className="bg-sunken/80 border-border-strong text-muted-foreground flex items-start gap-2 rounded-lg border px-3 py-2 text-[0.8125rem]"
                      >
                        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        <p className="min-w-0 wrap-anywhere">
                          <span className="text-foreground font-medium">Recommended first:</span>{" "}
                          {unfinished.map((p) => p.title).join(", ")}. You can still start this course now — prerequisites are advice, never a lock.
                        </p>
                      </div>
                    )}
                    <div className="bg-sunken/60 flex flex-col gap-3 rounded-lg border p-3">
                      <div className="flex flex-col gap-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-muted-foreground text-xs font-medium">Format</span>
                          <div role="group" aria-label="Course format" className={SEGMENTED}>
                            {(["lessons", "project"] as const).map((k) => (
                              <Button
                                key={k}
                                type="button"
                                size="xs"
                                variant="ghost"
                                disabled={busy !== undefined}
                                aria-pressed={kind === k}
                                className={segment(kind === k)}
                                onClick={() => setKind(k)}
                              >
                                {KIND_LABEL[k]}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-muted-foreground text-xs font-medium">Placement</span>
                          <div role="group" aria-label="Placement" className={SEGMENTED}>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy !== undefined}
                              aria-pressed={placement === "inherit"}
                              className={segment(placement === "inherit")}
                              onClick={() => setPlacement("inherit")}
                            >
                              From roadmap
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy !== undefined}
                              aria-pressed={placement === "quick"}
                              className={segment(placement === "quick")}
                              onClick={() => setPlacement("quick")}
                            >
                              Quick check
                            </Button>
                          </div>
                        </div>
                        {kind === "project" && (
                          <div className="flex flex-col gap-1">
                            <label htmlFor={languageId} className="text-muted-foreground text-xs font-medium">
                              Language
                            </label>
                            <Input
                              id={languageId}
                              value={language}
                              onChange={(e) => setLanguage(e.target.value)}
                              maxLength={80}
                              disabled={busy !== undefined}
                              placeholder="Any language (e.g. C, Rust, Python)"
                              className="bg-card h-8 text-sm"
                            />
                            {defaultLanguage && language.trim() === defaultLanguage && (
                              <p className="text-muted-foreground text-xs">Inherited from your roadmap. Edit to override for this project.</p>
                            )}
                          </div>
                        )}
                      </div>
                      <Button size="sm" className="w-full" disabled={busy !== undefined} onClick={() => void startNodeCourse()}>
                        {busy === "start" ? <Spinner aria-hidden /> : null}
                        {busy === "start" ? "Starting…" : "Start course"}
                        {busy !== "start" && <ArrowRight aria-hidden />}
                      </Button>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={busy !== undefined || courses.length === 0}>
                          <Button size="sm" variant="outline" className="self-start">
                            {busy === "link" ? <Spinner aria-hidden /> : <Link2 aria-hidden />}
                            Link existing course
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-[min(22rem,calc(100vw-2rem))]">
                          <DropdownMenuLabel className={cn(EYEBROW, "px-2 pt-1.5 pb-1")}>Your courses</DropdownMenuLabel>
                          <DropdownMenuSeparator />
                          {courses.map((c) => (
                            <DropdownMenuItem key={c.courseId} onSelect={() => void patch("link", { courseId: c.courseId })}>
                              <CourseIcon icon={c.icon} aria-hidden />
                              <span className="min-w-0 truncate">{c.title}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {courses.length === 0 && (
                        <p className="text-muted-foreground text-xs">No course to link yet: each one you have is already in a roadmap, or you haven't started one.</p>
                      )}
                    </div>
                  </div>
                )}
              </section>

              <section className="flex flex-col gap-2" aria-labelledby="roadmap-node-progress">
                <h3 id="roadmap-node-progress" className={EYEBROW}>
                  Your progress
                </h3>
                <p className="text-muted-foreground text-[0.8125rem]">
                  {current.assertion === "known"
                    ? "You've marked this as known. Mivra still checks it if a later answer shows a gap."
                    : current.assertion === "skipped"
                      ? "You've skipped this step. You can come back to it any time."
                      : "Already know this, or not interested? Mark it, and the roadmap moves on around it."}
                </p>
                <div className="flex flex-wrap gap-2">
                  {current.assertion !== "known" && (
                    <Button size="sm" variant="outline" disabled={busy !== undefined} onClick={() => void patch("known", { assertion: "known" })}>
                      {busy === "known" ? <Spinner aria-hidden /> : <Check aria-hidden />}
                      Mark as known
                    </Button>
                  )}
                  {current.assertion !== "skipped" && (
                    <Button size="sm" variant="outline" disabled={busy !== undefined} onClick={() => void patch("skipped", { assertion: "skipped" })}>
                      {busy === "skipped" ? <Spinner aria-hidden /> : <SkipForward aria-hidden />}
                      Skip
                    </Button>
                  )}
                  {current.assertion && (
                    <Button size="sm" variant="ghost" disabled={busy !== undefined} onClick={() => void patch("clear", { assertion: null })}>
                      {busy === "clear" ? <Spinner aria-hidden /> : <Undo2 aria-hidden />}
                      {current.assertion === "known" ? "Clear “Known”" : "Clear “Skipped”"}
                    </Button>
                  )}
                </div>
              </section>
              {(onExplain || onChange) && (
                <section className="flex flex-col gap-2" aria-labelledby="roadmap-node-tutor">
                  <h3 id="roadmap-node-tutor" className={EYEBROW}>
                    Ask the tutor
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {onExplain && (
                      <Button size="sm" variant="outline" onClick={() => onExplain(current)} aria-label={`Explain: ${current.title}`}>
                        <HelpCircle aria-hidden /> Explain
                      </Button>
                    )}
                    {onChange && current.status === "not_started" && (
                      <Button size="sm" variant="outline" onClick={() => onChange(current)} aria-label={`Change: ${current.title}`}>
                        <Pencil aria-hidden /> Change
                      </Button>
                    )}
                  </div>
                  {current.status !== "not_started" && (
                    <p className="text-muted-foreground text-[0.8125rem]">This step has started, so the tutor keeps it as it is.</p>
                  )}
                </section>
              )}
              {error && (
                <p className="text-destructive" role="alert">
                  {error}
                </p>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
