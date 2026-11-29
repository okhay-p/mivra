import { MAX_TEXT_SOURCE_CHARS, MAX_TEXT_SOURCE_TITLE_CHARS, type DocumentKind, type SourceView } from "@mivra/protocol";
import { BookOpen, ClipboardPaste, FileText, Library, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { attachLibraryDocument, createTextSource, deleteSource, listSources } from "./api.js";

export const KIND_LABEL: Record<DocumentKind, string> = {
  pdf: "PDF",
  pptx: "Slides",
  markdown: "Markdown",
  text: "Text",
};

export function sourceSizeLabel(source: Pick<SourceView, "kind" | "pageCount" | "pagesWithText">): string {
  const unit = source.kind === "pptx" ? "slide" : source.kind === "pdf" ? "page" : "section";
  const count = `${source.pageCount} ${unit}${source.pageCount === 1 ? "" : "s"}`;
  return source.pagesWithText < source.pageCount ? `${count}, ${source.pagesWithText} with text` : count;
}

function attachmentLabel(count: number): string {
  if (count === 0) return "Not attached";
  return count === 1 ? "Used in 1 session" : `Used in ${count} sessions`;
}

/**
 * Reusable form for pasting a text or Markdown source (ADR-018).
 * Returns an error string from `onSubmit` to keep the form open with that error.
 */
export function PasteTextForm({
  submitLabel = "Save source",
  onSubmit,
  onCancel,
}: {
  submitLabel?: string;
  onSubmit: (input: { title?: string; content: string; kind: "text" | "markdown" }) => Promise<string | undefined>;
  onCancel?: () => void;
}) {
  const formId = useId();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"markdown" | "text">("markdown");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!content.trim()) {
      setError("Paste some text or Markdown to save.");
      return;
    }
    if (content.length > MAX_TEXT_SOURCE_CHARS) {
      setError(`This text is over the ${MAX_TEXT_SOURCE_CHARS.toLocaleString("en")} character limit.`);
      return;
    }
    setBusy(true);
    setError(undefined);
    const err = await onSubmit({ title: title.trim() || undefined, content, kind });
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <Field>
        <FieldLabel htmlFor={`${formId}-title`}>Title (optional)</FieldLabel>
        <Input
          id={`${formId}-title`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={MAX_TEXT_SOURCE_TITLE_CHARS}
          placeholder={kind === "markdown" ? "e.g. Lecture 4 notes.md" : "e.g. Chapter 2 excerpt"}
          disabled={busy}
        />
      </Field>
      <Field>
        <FieldLabel>Format</FieldLabel>
        <RadioGroup value={kind} onValueChange={(v) => setKind(v as "markdown" | "text")} className="flex gap-4" disabled={busy}>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="markdown" id={`${formId}-kind-md`} />
            <FieldLabel htmlFor={`${formId}-kind-md`} className="font-normal">
              Markdown
            </FieldLabel>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="text" id={`${formId}-kind-text`} />
            <FieldLabel htmlFor={`${formId}-kind-text`} className="font-normal">
              Plain text
            </FieldLabel>
          </div>
        </RadioGroup>
      </Field>
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor={`${formId}-content`}>Content</FieldLabel>
        <Textarea
          id={`${formId}-content`}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={7}
          placeholder="Paste notes, a chapter excerpt, or Markdown text…"
          disabled={busy}
          aria-invalid={Boolean(error)}
        />
        <FieldDescription>
          Stored locally in your Source Library and indexed for search. Treated as untrusted reference text.
        </FieldDescription>
        {error && <FieldError role="alert">{error}</FieldError>}
      </Field>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" disabled={busy || !content.trim()}>
          {busy && <Spinner aria-hidden="true" />}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/**
 * Source Library panel (ADR-018): browse all uploaded PDFs/PPTX and pasted text/Markdown sources,
 * paste new text sources, attach existing sources to the open chat/course, or permanently delete them.
 */
export function SourcesPanel({
  open,
  onOpenChange,
  activeSessionId,
  onLibraryChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeSessionId?: string;
  onLibraryChanged?: () => void;
}) {
  const [sources, setSources] = useState<SourceView[]>();
  const [error, setError] = useState<string>();
  const [pasting, setPasting] = useState(false);
  const [attachingId, setAttachingId] = useState<string>();
  const [deletingId, setDeletingId] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let stale = false;
    setSources(undefined);
    setError(undefined);
    setPasting(false);
    setConfirmDeleteId(undefined);
    void listSources().then((result) => {
      if (stale) return;
      if (result.ok) setSources(result.value);
      else setError(result.error);
    });
    return () => {
      stale = true;
    };
  }, [open]);

  const handlePaste = async (input: { title?: string; content: string; kind: "text" | "markdown" }) => {
    const result = await createTextSource(input);
    if (!result.ok) return result.error;
    setSources((prev = []) => [result.value, ...prev]);
    setPasting(false);
    return undefined;
  };

  const handleAttach = async (source: SourceView) => {
    if (!activeSessionId || attachingId) return;
    setError(undefined);
    setAttachingId(source.id);
    const result = await attachLibraryDocument(activeSessionId, source.id);
    setAttachingId(undefined);
    if (!result.ok) return setError(result.error);
    // Refresh attachment counts and notify the active session view to reload its document chips.
    const refreshed = await listSources();
    if (refreshed.ok) setSources(refreshed.value);
    onLibraryChanged?.();
  };

  const handleDelete = async (id: string) => {
    setError(undefined);
    setDeletingId(id);
    const result = await deleteSource(id);
    setDeletingId(undefined);
    setConfirmDeleteId(undefined);
    if (!result.ok) return setError(result.error);
    setSources((prev) => prev?.filter((s) => s.id !== id));
    onLibraryChanged?.();
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const target = document.querySelector<HTMLElement>("[data-sources-trigger]") ?? document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
          target?.focus();
        }}
      >
        <SheetHeader>
          <SheetTitle className="font-heading">Source library</SheetTitle>
          <SheetDescription>
            Textbooks, slides and pasted notes kept across your courses and chats. Deleting a chat keeps its sources here.
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4" aria-live="polite">
          {!pasting && (
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setPasting(true)}>
              <ClipboardPaste aria-hidden="true" />
              Paste text or Markdown
            </Button>
          )}
          {pasting && (
            <div className="bg-muted/40 rounded-lg border p-3">
              <PasteTextForm submitLabel="Save to library" onSubmit={handlePaste} onCancel={() => setPasting(false)} />
            </div>
          )}
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          )}
          {!sources && !error && (
            <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status">
              <Spinner aria-hidden="true" /> Loading sources…
            </p>
          )}
          {sources?.length === 0 && !pasting && (
            <Empty className="border p-6 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookOpen aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>No sources yet</EmptyTitle>
                <EmptyDescription>
                  Upload a PDF or slide deck in any chat or course, or paste text and Markdown here to reuse across sessions.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" onClick={() => setPasting(true)}>
                  <ClipboardPaste aria-hidden="true" />
                  Paste text or Markdown
                </Button>
              </EmptyContent>
            </Empty>
          )}
          {sources && sources.length > 0 && (
            <ul aria-label="Source library" className="flex flex-col gap-2">
              {sources.map((source) => (
                <li key={source.id} className="bg-card flex flex-col gap-2 rounded-lg border p-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
                      <span className="truncate font-medium" title={source.filename}>
                        {source.filename}
                      </span>
                    </div>
                    <Badge variant="secondary" className="shrink-0">
                      {KIND_LABEL[source.kind]}
                    </Badge>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span>{sourceSizeLabel(source)}</span>
                    <span>{attachmentLabel(source.attachmentCount)}</span>
                  </div>
                  {confirmDeleteId === source.id ? (
                    <div className="bg-destructive-surface text-destructive flex flex-col gap-2 rounded-md border p-2 text-xs">
                      <p>
                        Permanently delete “{source.filename}” from the library?
                        {source.attachmentCount > 0 ? " It will be detached from every session using it." : ""}
                      </p>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={deletingId === source.id}
                          onClick={() => void handleDelete(source.id)}
                        >
                          {deletingId === source.id && <Spinner aria-hidden="true" />}
                          Delete permanently
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={deletingId === source.id}
                          onClick={() => setConfirmDeleteId(undefined)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {activeSessionId && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={attachingId !== undefined}
                          onClick={() => void handleAttach(source)}
                        >
                          {attachingId === source.id ? <Spinner aria-hidden="true" /> : <Plus aria-hidden="true" />}
                          Attach to chat
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground hover:text-destructive ml-auto"
                        aria-label={`Delete ${source.filename} from library`}
                        onClick={() => setConfirmDeleteId(source.id)}
                      >
                        <Trash2 aria-hidden="true" />
                        Delete
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Dialog for attaching an existing Source Library document or pasting a new text/Markdown source
 * into a chat session or new course (ADR-018).
 */
export function SourcePickerDialog({
  open,
  onOpenChange,
  initialMode = "library",
  excludeIds = [],
  onPickLibrary,
  onPasteText,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: "library" | "paste";
  excludeIds?: string[];
  onPickLibrary: (source: SourceView) => Promise<string | undefined>;
  onPasteText: (input: { title?: string; content: string; kind: "text" | "markdown" }) => Promise<string | undefined>;
}) {
  const [mode, setMode] = useState<"library" | "paste">(initialMode);
  const [sources, setSources] = useState<SourceView[]>();
  const [error, setError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setError(undefined);
    setBusyId(undefined);
    let stale = false;
    setSources(undefined);
    void listSources().then((result) => {
      if (stale) return;
      if (result.ok) setSources(result.value);
      else setError(result.error);
    });
    return () => {
      stale = true;
    };
  }, [open, initialMode]);

  const available = sources?.filter((s) => !excludeIds.includes(s.id));

  const pick = async (source: SourceView) => {
    if (busyId) return;
    setError(undefined);
    setBusyId(source.id);
    const err = await onPickLibrary(source);
    setBusyId(undefined);
    if (err) setError(err);
    else onOpenChange(false);
  };

  const paste = async (input: { title?: string; content: string; kind: "text" | "markdown" }) => {
    const err = await onPasteText(input);
    if (!err) onOpenChange(false);
    return err;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-heading">Add a source</DialogTitle>
          <DialogDescription>Attach an existing document from your Source Library or paste text and Markdown.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2 border-b pb-3" role="tablist" aria-label="Source method">
          <Button
            type="button"
            role="tab"
            aria-selected={mode === "library"}
            variant={mode === "library" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setMode("library")}
          >
            <Library aria-hidden="true" />
            From library
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={mode === "paste"}
            variant={mode === "paste" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setMode("paste")}
          >
            <ClipboardPaste aria-hidden="true" />
            Paste text
          </Button>
        </div>
        {mode === "library" ? (
          <div className="flex max-h-80 flex-col gap-2 overflow-y-auto" aria-live="polite">
            {error && (
              <p className="text-destructive text-sm" role="alert">
                {error}
              </p>
            )}
            {!available && !error && (
              <p className="text-muted-foreground flex items-center gap-2 py-4 text-sm" role="status">
                <Spinner aria-hidden="true" /> Loading library…
              </p>
            )}
            {available && available.length === 0 && (
              <p className="text-muted-foreground py-4 text-sm">
                {sources && sources.length > 0
                  ? "Every source in your library is already attached here."
                  : "Your Source Library is empty. Upload a PDF/PPTX or switch to Paste text."}
              </p>
            )}
            {available && available.length > 0 && (
              <ul aria-label="Library sources" className="flex flex-col gap-1.5">
                {available.map((source) => (
                  <li key={source.id} className="bg-muted/40 flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate font-medium" title={source.filename}>
                        {source.filename}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {KIND_LABEL[source.kind]} · {sourceSizeLabel(source)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId !== undefined}
                      onClick={() => void pick(source)}
                    >
                      {busyId === source.id ? <Spinner aria-hidden="true" /> : <Plus aria-hidden="true" />}
                      Attach
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <PasteTextForm submitLabel="Attach text" onSubmit={paste} />
        )}
        {mode === "library" && (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
