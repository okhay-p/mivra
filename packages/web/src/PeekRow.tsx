import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A quiet, one-line row that unfolds its full detail underneath on click (issue #164): the summary is a button with
 * `aria-expanded`, and the peek below it sits on a hairline rule.
 */
export function PeekRow({ summary, children, className, ...rest }: { summary: ReactNode; children: ReactNode; className?: string } & Record<`data-${string}`, string | undefined>) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className={cn("border-t first:border-t-0", className)} {...rest}>
      <button
        type="button"
        className="hover:bg-sunken focus-visible:ring-ring/50 flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-2 text-left text-[0.9rem] leading-snug outline-none focus-visible:ring-[3px]"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {summary}
        <ChevronDown aria-hidden="true" className={cn("text-muted-foreground size-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div id={id} className="border-border mb-2 ml-1 flex flex-col gap-2 border-l py-1 pl-4 text-[0.8125rem]" data-testid="peek">
          {children}
        </div>
      )}
    </li>
  );
}
