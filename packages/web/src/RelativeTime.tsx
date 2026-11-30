import { cn } from "@/lib/utils";

/**
 * Dates as people say them ("today", "2d ago", "3w ago"), with the exact date kept on hover (issue #164).
 * A plain YYYY-MM-DD is a local calendar day; anything else is parsed as a timestamp.
 */

const DAY = 86_400_000;

export function parseDate(value: string): Date {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Whole calendar days from `value` to `now`; 0 for today and for anything in the future. */
export function daysAgo(value: string, now: Date = new Date()): number {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return 0;
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(date)) / DAY));
}

/** "today", "1d ago" … "6d ago", "1w ago" … "4w ago", "1mo ago" … "11mo ago", then "1y ago". */
export function relativeDate(value: string, now: Date = new Date()): string {
  const days = daysAgo(value, now);
  if (days === 0) return "today";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.max(1, Math.floor(days / 30))}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/** The exact date, in the learner's locale. */
export function fullDate(value: string): string {
  const date = parseDate(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

export function RelativeTime({ value, prefix, className }: { value: string; prefix?: string; className?: string }) {
  const exact = fullDate(value);
  return (
    <time dateTime={value} title={exact} className={cn("text-muted-foreground font-mono text-[0.72rem] whitespace-nowrap tabular-nums", className)}>
      {prefix}
      {relativeDate(value)}
    </time>
  );
}
