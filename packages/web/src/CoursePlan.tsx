import { MAX_DOCUMENT_BYTES, MAX_TEXT_SOURCE_CHARS, MAX_TEXT_SOURCE_TITLE_CHARS, type CourseKind, type PlacementDepth, type SourceView } from "@mivra/protocol";
import { Check, ChevronDown, CircleAlert, FileText, Plus, Star, Upload, X } from "lucide-react";
import { forwardRef, useEffect, useId, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { listSources } from "./api.js";
import { EFFORT_LABELS, ModelList, modelLabel, selectionFor, shortModelName, type ModelPickerState } from "./ModelPicker.js";
import { KIND_LABEL, sourceSizeLabel } from "./SourcesPanel.js";
import { EYEBROW, SEGMENTED, segment } from "./paper.js";

/*
 * The start form's course plan, read as one sentence (#162): "Mivra will teach this as [short lessons], starting with
 * [a quick check] of about 3 questions, built from [general knowledge], taught by [a model]." Each bracketed phrase
 * is a button that opens its own menu or popover.
 */

/** A source picked on the start form (uploaded file, library source, or pasted text), and how attaching it went. */
export type SourceItem =
  | { kind: "file"; key: number; name: string; file: File; status: "waiting" | "reading" | "ready" | "failed"; documentId?: string; error?: string }
  | { kind: "library"; key: number; name: string; sourceId: string; status: "waiting" | "reading" | "ready" | "failed"; documentId?: string; error?: string }
  | { kind: "text"; key: number; name: string; title?: string; content: string; textKind: "text" | "markdown"; status: "waiting" | "reading" | "ready" | "failed"; documentId?: string; error?: string };

export type PastedText = { title?: string; content: string; kind: "text" | "markdown" };

/** One phrase of the sentence that opens a menu: bold, with a dashed amber underline and a small chevron. */
export const SentenceToken = forwardRef<HTMLButtonElement, ComponentProps<"button">>(function SentenceToken({ className, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "text-foreground decoration-primary/55 -mx-[0.2em] inline rounded-md px-[0.2em] py-px text-left font-semibold wrap-anywhere underline decoration-dashed decoration-1 underline-offset-[0.3em] transition-colors outline-none",
        "hover:bg-accent hover:text-accent-foreground hover:decoration-accent-foreground/60 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground",
        "focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:no-underline disabled:opacity-70",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDown className="-mr-[0.1em] inline size-[0.7em] translate-y-[-0.05em] opacity-60" aria-hidden />
    </button>
  );
});

/**
 * What the start form makes: a course of either kind, or a learning roadmap (ADR-019). A roadmap is a separate form
 * mode with its own endpoint, never a `CourseKind`.
 */
export type CourseFormat = CourseKind | "roadmap";

const FORMATS: { value: CourseFormat; phrase: string; label: string; description: ReactNode }[] = [
  { value: "lessons", phrase: "short lessons", label: "Short lessons", description: "Short lessons with check-ins, planned around what you already know." },
  {
    value: "project",
    phrase: "a project in my repo",
    label: "A project in my own repository",
    description: (
      <>
        Milestones in your own repository, in any language you have installed, each checked with <code className="font-mono text-xs">mivra check</code>.
      </>
    ),
  },
  {
    value: "roadmap",
    phrase: "a learning roadmap",
    label: "A learning roadmap",
    description: "For a broad field: a map of course-sized steps, mixing lessons and projects, that you take in any order.",
  },
];

const PLACEMENTS: { value: PlacementDepth; phrase: string; label: string; description: string }[] = [
  { value: "quick", phrase: "a quick check", label: "Quick check", description: "About 3 questions." },
  { value: "thorough", phrase: "a thorough check", label: "Thorough", description: "Up to 8 questions, for a closer fit." },
  { value: "skip", phrase: "no placement", label: "I'm new, skip placement", description: "No questions: start from the basics." },
];

/** What follows the placement phrase in the sentence. */
export function placementTail(depth: PlacementDepth, kind: CourseKind): string {
  if (depth === "quick") return " of about 3 questions";
  if (depth === "thorough") return " of up to 8 questions";
  if (depth === "inherit") return " (from your roadmap)";
  return kind === "project" ? " (just which language you'll use)" : " (from the basics)";
}

const MENU = "w-[min(22rem,calc(100vw-2rem))] p-1";
const MENU_ITEM = "items-start py-2 [&>span:first-child]:top-2.5";

function ChoiceMenu<T extends string>({
  name,
  value,
  phrase,
  disabled,
  choices,
  onChange,
}: {
  name: string;
  value: T;
  phrase: string;
  disabled?: boolean;
  choices: { value: T; label: string; description: ReactNode }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <SentenceToken aria-label={`${name}: ${phrase}. Change ${name.toLowerCase()}`}>{phrase}</SentenceToken>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={MENU}>
        <DropdownMenuLabel className={cn(EYEBROW, "px-2 pt-1.5 pb-1")}>{name}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
          {choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.value} value={choice.value} className={MENU_ITEM} aria-label={choice.label} aria-describedby={`${id}-${choice.value}`}>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">{choice.label}</span>
                <span id={`${id}-${choice.value}`} className="text-muted-foreground text-[0.8125rem] leading-snug">
                  {choice.description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FormatMenu({ kind, disabled, onChange }: { kind: CourseFormat; disabled?: boolean; onChange: (kind: CourseFormat) => void }) {
  const phrase = FORMATS.find((f) => f.value === kind)!.phrase;
  return <ChoiceMenu name="Format" value={kind} phrase={phrase} disabled={disabled} choices={FORMATS} onChange={onChange} />;
}

export function PlacementMenu({ depth, kind, disabled, onChange }: { depth: PlacementDepth; kind: CourseKind; disabled?: boolean; onChange: (depth: PlacementDepth) => void }) {
  const phrase = PLACEMENTS.find((p) => p.value === depth)?.phrase ?? "from your roadmap";
  const choices = PLACEMENTS.map((p) => (p.value === "skip" && kind === "project" ? { ...p, description: "No quiz: Mivra only asks which language you'll use." } : p));
  return <ChoiceMenu name="Placement" value={depth} phrase={phrase} disabled={disabled} choices={choices} onChange={onChange} />;
}

type SourceTab = "upload" | "library" | "paste";
const SOURCE_TABS: { value: SourceTab; label: string }[] = [
  { value: "upload", label: "Upload" },
  { value: "library", label: "Library" },
  { value: "paste", label: "Paste" },
];

/**
 * "built from [general knowledge]": one popover to upload a file, pick from the Source Library or paste text. The
 * paste fields sit in a plain container rather than a form, since the popover renders inside the start form's tree
 * and a nested form's submit would bubble up to start the course.
 */
export function SourcesPopover({
  items,
  disabled,
  onChooseFile,
  onDropFiles,
  onPickLibrary,
  onPasteText,
}: {
  items: SourceItem[];
  disabled?: boolean;
  /** Opens the file chooser. */
  onChooseFile: () => void;
  onDropFiles: (files: File[]) => void;
  onPickLibrary: (source: SourceView) => void;
  onPasteText: (input: PastedText) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<SourceTab>("upload");
  const phrase = items.length === 0 ? "general knowledge" : items.length === 1 ? "1 source" : `${items.length} sources`;
  const attached = new Set(items.flatMap((f) => (f.kind === "library" ? [f.sourceId] : [])));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <SentenceToken aria-label={`Sources: ${phrase}. Add sources`}>{phrase}</SentenceToken>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Add sources" className="flex w-[min(26rem,calc(100vw-2rem))] flex-col gap-3 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className={EYEBROW}>Sources</span>
          <div role="tablist" aria-label="Add a source by" className={SEGMENTED}>
            {SOURCE_TABS.map((t) => (
              <Button
                key={t.value}
                type="button"
                role="tab"
                id={`${id}-tab-${t.value}`}
                aria-selected={tab === t.value}
                aria-controls={`${id}-panel`}
                variant="ghost"
                className={segment(tab === t.value)}
                onClick={() => setTab(t.value)}
              >
                {t.label}
              </Button>
            ))}
          </div>
        </div>
        <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${tab}`}>
          {tab === "upload" ? (
            <UploadPanel
              onChooseFile={onChooseFile}
              onDropFiles={(files) => {
                onDropFiles(files);
                setOpen(false);
              }}
            />
          ) : tab === "library" ? (
            <LibraryPanel attached={attached} onPick={onPickLibrary} />
          ) : (
            <PastePanel
              onAdd={(input) => {
                onPasteText(input);
                setOpen(false);
              }}
            />
          )}
        </div>
        <p className="text-muted-foreground text-xs">Optional: a textbook or slides to build the course around. Read before the first question.</p>
      </PopoverContent>
    </Popover>
  );
}

function UploadPanel({ onChooseFile, onDropFiles }: { onChooseFile: () => void; onDropFiles: (files: File[]) => void }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cn(
        "border-border-strong bg-sunken/60 flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center transition-colors",
        over && "border-primary bg-accent text-accent-foreground",
      )}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = [...e.dataTransfer.files];
        if (files.length > 0) onDropFiles(files);
      }}
    >
      <Upload className="text-muted-foreground size-5" aria-hidden />
      <p className="text-sm font-medium">Drop a PDF or PowerPoint here</p>
      <p className="text-muted-foreground text-xs">.pdf or .pptx, up to {MAX_DOCUMENT_BYTES / (1024 * 1024)} MB each</p>
      <Button type="button" variant="outline" size="sm" className="mt-1" onClick={onChooseFile}>
        Choose file…
      </Button>
    </div>
  );
}

function LibraryPanel({ attached, onPick }: { attached: Set<string>; onPick: (source: SourceView) => void }) {
  const [sources, setSources] = useState<SourceView[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stale = false;
    void listSources().then((result) => {
      if (stale) return;
      if (result.ok) setSources(result.value);
      else setError(result.error);
    });
    return () => {
      stale = true;
    };
  }, []);

  if (error)
    return (
      <p role="alert" className="text-destructive py-3 text-sm">
        {error}
      </p>
    );
  if (!sources)
    return (
      <p role="status" className="text-muted-foreground flex items-center gap-2 py-3 text-sm">
        <Spinner aria-hidden="true" /> Loading library…
      </p>
    );
  if (sources.length === 0) return <p className="text-muted-foreground py-3 text-sm">Your Source Library is empty. Upload a PDF or PowerPoint, or paste text.</p>;
  return (
    <ul aria-label="Library sources" className="flex max-h-64 flex-col gap-1 overflow-y-auto">
      {sources.map((source) => {
        const isAttached = attached.has(source.id);
        return (
          <li key={source.id} className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium" title={source.filename}>
                {source.filename}
              </span>
              <span className="text-muted-foreground text-xs">
                {KIND_LABEL[source.kind]} · {sourceSizeLabel(source)}
              </span>
            </span>
            <Button type="button" size="xs" variant={isAttached ? "ghost" : "outline"} disabled={isAttached} aria-label={isAttached ? `${source.filename} attached` : `Attach ${source.filename}`} onClick={() => onPick(source)}>
              {isAttached ? <Check aria-hidden /> : <Plus aria-hidden />}
              {isAttached ? "Attached" : "Attach"}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function PastePanel({ onAdd }: { onAdd: (input: PastedText) => void }) {
  const id = useId();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [kind, setKind] = useState<"markdown" | "text">("text");
  const [error, setError] = useState<string>();
  const add = () => {
    if (!content.trim()) return setError("Paste some text or Markdown to add.");
    if (content.length > MAX_TEXT_SOURCE_CHARS) return setError(`This text is over the ${MAX_TEXT_SOURCE_CHARS.toLocaleString("en")} character limit.`);
    onAdd({ title: title.trim() || undefined, content, kind });
  };
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${id}-title`} className="sr-only">
        Title (optional)
      </label>
      <Input id={`${id}-title`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={MAX_TEXT_SOURCE_TITLE_CHARS} placeholder="Title (optional)" className="h-8" />
      <label htmlFor={`${id}-content`} className="sr-only">
        Text to add
      </label>
      <Textarea
        id={`${id}-content`}
        value={content}
        onChange={(e) => {
          setContent(e.target.value);
          setError(undefined);
        }}
        rows={5}
        placeholder="Paste notes, a chapter excerpt, or Markdown…"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        className="max-h-56"
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <div role="group" aria-label="Format" className={SEGMENTED}>
          {(["text", "markdown"] as const).map((k) => (
            <Button key={k} type="button" variant="ghost" aria-pressed={kind === k} className={segment(kind === k)} onClick={() => setKind(k)}>
              {k === "text" ? "Text" : "Markdown"}
            </Button>
          ))}
        </div>
        <Button type="button" size="sm" disabled={!content.trim()} onClick={add}>
          Add text
        </Button>
      </div>
    </div>
  );
}

/** The sources as removable pills beneath the sentence, each showing how reading it went. */
export function SourceChips({ items, busy, onRemove }: { items: SourceItem[]; busy: boolean; onRemove: (key: number) => void }) {
  if (items.length === 0) return null;
  const errors = items.filter((f) => f.error);
  return (
    <div className="flex flex-col gap-1.5">
      <ul aria-label="Course sources" aria-live="polite" className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <li
            key={item.key}
            className={cn(
              "bg-sunken inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border pl-2.5 text-[0.8125rem]",
              item.status === "failed" && "border-destructive/50",
              item.status !== "ready" && item.status !== "reading" && !busy ? "pr-1" : "pr-2.5",
            )}
          >
            {item.status === "reading" ? (
              <Spinner className="size-3.5 shrink-0" aria-hidden="true" />
            ) : item.status === "ready" ? (
              <Check className="text-success size-3.5 shrink-0" aria-hidden />
            ) : item.status === "failed" ? (
              <CircleAlert className="text-destructive size-3.5 shrink-0" aria-hidden />
            ) : (
              <FileText className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
            )}
            <span className="min-w-0 truncate" title={item.name}>
              {item.name}
            </span>
            {item.status === "reading" && <span className="text-muted-foreground shrink-0 text-xs">Reading…</span>}
            {item.status === "ready" && <span className="sr-only">Ready</span>}
            {item.status === "failed" && <span className="sr-only">Couldn't read</span>}
            {item.status !== "ready" && item.status !== "reading" && !busy && (
              <Button type="button" variant="ghost" size="icon" className="hover:bg-accent size-5 shrink-0 rounded-full" aria-label={`Remove ${item.name}`} onClick={() => onRemove(item.key)}>
                <X className="size-3" aria-hidden="true" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {errors.map((item) => (
        <p key={item.key} className="text-destructive text-xs wrap-anywhere">
          <span className="font-medium">{item.name}:</span> <span>{item.error}</span>
        </p>
      ))}
    </div>
  );
}

/** "taught by [GPT-6.1-Sol at medium effort]": the app-wide model and effort (ADR-012), searchable, with pinning. */
export function ModelPopover({ state, disabled }: { state: ModelPickerState; disabled?: boolean }) {
  const { view, error, refresh, choose, togglePin } = state;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  if (!view)
    return (
      <SentenceToken disabled aria-label="Model: loading">
        {error ? "the chosen model" : "…"}
      </SentenceToken>
    );

  const current = view.models.find((m) => m.id === view.current.model);
  const efforts = current?.reasoning?.efforts ?? [];
  const defaultEffort = current?.reasoning?.defaultEffort;
  const effort = view.current.effort ?? defaultEffort;
  const effortWords = efforts.length > 0 ? ` at ${effort ? EFFORT_LABELS[effort].toLowerCase() : "default"} effort` : "";
  const phrase = `${shortModelName(view.current.model, view.models)}${effortWords}`;
  const name = modelLabel(view.current.model, view.models, view.providers);
  const pinned = view.pinned.includes(view.current.model);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void refresh();
        else setQuery("");
      }}
    >
      <PopoverTrigger asChild disabled={disabled}>
        <SentenceToken aria-label={efforts.length > 0 ? `Model: ${name},${effortWords}. Change model and effort` : `Model: ${name}. Change model`}>{phrase}</SentenceToken>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Model and effort" className="w-[min(28rem,calc(100vw-2rem))] p-0">
        <ModelList
          view={view}
          query={query}
          onQueryChange={setQuery}
          onPick={(model) => {
            const next = selectionFor(view.current, model);
            if (next.model !== view.current.model || next.effort !== view.current.effort) void choose(next);
            setQuery("");
            // A model that can reason stays open on its effort choices.
            if (!model.reasoning?.efforts.length) setOpen(false);
          }}
        />
        <div className="flex flex-col gap-2 border-t px-3 py-2.5">
          {efforts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className={EYEBROW}>Effort</span>
              <div role="group" aria-label="Reasoning effort" className={SEGMENTED}>
                <Button type="button" variant="ghost" aria-pressed={view.current.effort === null} className={segment(view.current.effort === null)} onClick={() => void choose({ model: view.current.model, effort: null })}>
                  Default{defaultEffort ? ` (${EFFORT_LABELS[defaultEffort]})` : ""}
                </Button>
                {efforts.map((e) => (
                  <Button key={e} type="button" variant="ghost" aria-pressed={view.current.effort === e} className={segment(view.current.effort === e)} onClick={() => void choose({ model: view.current.model, effort: e })}>
                    {EFFORT_LABELS[e]}
                  </Button>
                ))}
              </div>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground min-w-0 truncate text-xs">{name}</span>
            <Button type="button" variant="ghost" size="xs" className="text-muted-foreground shrink-0" aria-pressed={pinned} onClick={() => void togglePin(view.current.model)}>
              <Star className={cn(pinned && "fill-current")} aria-hidden />
              {pinned ? "Pinned" : "Pin"}
            </Button>
          </div>
          {/* Announced by the card, which shows the same message while this is closed. */}
          {(error ?? view.unavailable) && <p className="text-destructive text-xs">{error ?? view.unavailable}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
