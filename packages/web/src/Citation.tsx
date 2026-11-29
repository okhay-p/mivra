import type { ResolvedCitation } from "@mivra/protocol";
import { createContext, useContext, useEffect, useState } from "react";
import { resolveCitations } from "./api.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";

/**
 * Where citation markers are shown as receipts, with each ref's number in the text. Only replies and lesson prose
 * provide one: the server checked their markers against the passages it showed the model (citations.ts). Anywhere
 * else a marker shows as nothing.
 */
export const CitationContext = createContext<Map<string, number> | undefined>(undefined);

type Loaded = { state: "loading" } | { state: "failed"; error: string } | { state: "ready"; citation: ResolvedCitation };

function usePassage(ref: string, open: boolean): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  // Read on every opening, not kept: a source deleted or re-imported since must show as such.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoaded({ state: "loading" });
    void resolveCitations([ref]).then((result) => {
      if (!live) return;
      const citation = result.ok ? result.value.find((c) => c.ref === ref) : undefined;
      if (citation) setLoaded({ state: "ready", citation });
      else setLoaded({ state: "failed", error: result.ok ? "The server didn't return this passage." : result.error });
    });
    return () => {
      live = false;
    };
  }, [ref, open]);
  return loaded;
}

function PassageBody({ loaded }: { loaded: Loaded }) {
  if (loaded.state === "loading") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Reading the passage…
      </p>
    );
  }
  if (loaded.state === "failed") return <p className="text-sm text-muted-foreground">Couldn't load this passage: {loaded.error}</p>;
  const { citation } = loaded;
  const isNote = citation.kind === "note";
  const heading = (
    <div className="flex flex-col gap-0.5">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{isNote ? "Your note" : "Your document"}</p>
      {citation.source && <p className="text-sm font-semibold break-words text-foreground">{citation.source}</p>}
      {citation.locator && <p className="text-xs break-words text-muted-foreground">{citation.locator}</p>}
    </div>
  );
  if (citation.status === "ok") {
    return (
      <div className="flex flex-col gap-2">
        {heading}
        <blockquote data-testid="citation-passage" className="max-h-64 overflow-auto border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-foreground">
          {citation.text}
        </blockquote>
        <p className="text-xs text-muted-foreground">{isNote ? "As it is in your notes now." : "As it is in the uploaded file."}</p>
      </div>
    );
  }
  const why =
    citation.status === "missing"
      ? isNote
        ? "This note has been deleted or moved since, so the passage can't be shown."
        : "This document has been deleted since, so the passage can't be shown."
      : citation.status === "changed"
        ? isNote
          ? "This note was imported again without that heading, so the cited passage isn't there any more."
          : "This page has no text now, so the cited passage can't be shown."
        : "This isn't a passage Mivra can show.";
  return (
    <div className="flex flex-col gap-2">
      {heading}
      <p data-testid="citation-unavailable" className="text-sm text-muted-foreground">
        {why}
      </p>
    </div>
  );
}

/** A passage receipt: a small numbered button that opens the cited passage. */
function CitationReceipt({ refId, number }: { refId: string; number: number }) {
  const [open, setOpen] = useState(false);
  const loaded = usePassage(refId, open);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-citation-ref={refId}
          aria-label={`Show source ${number}`}
          className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-1 items-center justify-center rounded-sm bg-muted px-1 align-baseline text-[0.65rem] leading-none font-medium text-muted-foreground tabular-nums transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {number}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]" aria-label={`Source ${number}`}>
        <PassageBody loaded={loaded} />
      </PopoverContent>
    </Popover>
  );
}

/** A marker in rendered markdown: a receipt where citations are shown, otherwise nothing. */
export function CitationMarker({ refId }: { refId: string }) {
  const order = useContext(CitationContext);
  const number = order?.get(refId);
  return number === undefined ? null : <CitationReceipt refId={refId} number={number} />;
}
