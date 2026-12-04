export interface SessionGroup<T> {
  label: string;
  sessions: T[];
}

/** Groups sessions by last activity for the sidebar, keeping their order and dropping empty groups. */
export function groupSessions<T extends { updatedAt: string }>(sessions: T[], now = new Date()): SessionGroup<T>[] {
  // Calendar arithmetic, not 24-hour steps, so daylight saving changes don't move the boundaries.
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
  const groups: SessionGroup<T>[] = [
    { label: "Today", sessions: [] },
    { label: "Previous 7 days", sessions: [] },
    { label: "Older", sessions: [] },
  ];
  for (const session of sessions) {
    const at = new Date(session.updatedAt).getTime();
    const group = at >= today ? groups[0] : at >= weekAgo ? groups[1] : groups[2];
    group!.sessions.push(session);
  }
  return groups.filter((group) => group.sessions.length > 0);
}

/** What the sidebar needs to know of a session to place it. */
export interface GroupableSession {
  id: string;
  updatedAt: string;
  courseId: string | null;
  roadmapId?: string | null;
}

/** A roadmap's own session: it backs a roadmap and teaches no course. */
export const isRoadmapSession = (s: GroupableSession) => Boolean(s.roadmapId) && !s.courseId;

/**
 * One top-level sidebar entry: a free chat or standalone course, or a roadmap with the courses linked to its nodes
 * (ADR-019). `updatedAt` is the entry's last activity: for a roadmap, the latest of the roadmap and its courses.
 */
export type SidebarEntry<T> =
  | { kind: "session"; id: string; updatedAt: string; session: T }
  | { kind: "roadmap"; id: string; updatedAt: string; roadmapId: string; session: T; courses: T[] };

const time = (iso: string) => new Date(iso).getTime() || 0;
const latest = (a: string, b: string) => (time(b) > time(a) ? b : a);

/**
 * Puts each roadmap's courses under it, then orders every top-level entry by its last activity, most recent first.
 * A course whose roadmap isn't in the list (say, still loading) stays a standalone entry.
 */
export function sidebarEntries<T extends GroupableSession>(sessions: T[]): SidebarEntry<T>[] {
  const roadmaps = new Map<string, Extract<SidebarEntry<T>, { kind: "roadmap" }>>();
  for (const s of sessions) {
    if (isRoadmapSession(s) && !roadmaps.has(s.roadmapId!)) {
      roadmaps.set(s.roadmapId!, { kind: "roadmap", id: s.id, updatedAt: s.updatedAt, roadmapId: s.roadmapId!, session: s, courses: [] });
    }
  }
  const entries: SidebarEntry<T>[] = [];
  for (const s of sessions) {
    if (isRoadmapSession(s)) {
      const entry = roadmaps.get(s.roadmapId!)!;
      if (entry.session === s) entries.push(entry);
      continue;
    }
    const parent = s.courseId && s.roadmapId ? roadmaps.get(s.roadmapId) : undefined;
    if (parent) {
      parent.courses.push(s);
      parent.updatedAt = latest(parent.updatedAt, s.updatedAt);
    } else entries.push({ kind: "session", id: s.id, updatedAt: s.updatedAt, session: s });
  }
  for (const entry of roadmaps.values()) entry.courses.sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  // A stable sort keeps the server's order for ties.
  return entries.sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
}

/**
 * The roadmaps whose groups open by themselves, by roadmap id: the one holding the open session (the roadmap or one
 * of its courses), and the one holding the most recently active course, so resuming work is never hidden.
 */
export function autoExpandedRoadmaps<T extends GroupableSession>(entries: SidebarEntry<T>[], activeId: string | undefined): Set<string> {
  const open = new Set<string>();
  let recent: { roadmapId: string; at: number } | undefined;
  for (const entry of entries) {
    if (entry.kind !== "roadmap") continue;
    if (entry.id === activeId || entry.courses.some((c) => c.id === activeId)) open.add(entry.roadmapId);
    for (const course of entry.courses) {
      if (!recent || time(course.updatedAt) > recent.at) recent = { roadmapId: entry.roadmapId, at: time(course.updatedAt) };
    }
  }
  // The most recent course overall, which may be standalone: then no group needs opening for it.
  const newestStandalone = entries.reduce((max, e) => (e.kind === "session" && e.session.courseId ? Math.max(max, time(e.updatedAt)) : max), -Infinity);
  if (recent && recent.at >= newestStandalone) open.add(recent.roadmapId);
  return open;
}
