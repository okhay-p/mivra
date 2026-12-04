import { describe, expect, it } from "vitest";
import { autoExpandedRoadmaps, groupSessions, isRoadmapSession, sidebarEntries } from "../src/session-groups.js";

const now = new Date(2026, 9, 30, 12);
const at = (daysAgo: number, hour = 12) => ({ updatedAt: new Date(2026, 9, 30 - daysAgo, hour).toISOString() });

describe("groupSessions", () => {
  it("groups by last activity, keeping order and dropping empty groups", () => {
    const a = at(0, 1);
    const b = at(1, 23);
    const c = at(7);
    const d = at(9);
    expect(groupSessions([a, b, c, d], now)).toEqual([
      { label: "Today", sessions: [a] },
      { label: "Previous 7 days", sessions: [b, c] },
      { label: "Older", sessions: [d] },
    ]);
    expect(groupSessions([d], now).map((g) => g.label)).toEqual(["Older"]);
    // A week across a calendar boundary keeps its local-midnight cutoff.
    const justBefore = { updatedAt: new Date(2026, 9, 22, 23, 59).toISOString() };
    const justAfter = { updatedAt: new Date(2026, 9, 23, 0, 0).toISOString() };
    expect(groupSessions([justAfter, justBefore], now).map((g) => g.sessions)).toEqual([[justAfter], [justBefore]]);
  });
});

const iso = (hour: number) => new Date(2026, 9, 30, hour).toISOString();
const chat = (id: string, hour: number) => ({ id, updatedAt: iso(hour), courseId: null, roadmapId: null });
const course = (id: string, hour: number, roadmapId: string | null = null) => ({ id, updatedAt: iso(hour), courseId: `c-${id}`, roadmapId });
const roadmap = (id: string, hour: number) => ({ id, updatedAt: iso(hour), courseId: null, roadmapId: `r-${id}` });

describe("sidebarEntries", () => {
  it("nests a roadmap's courses under it, most recent first, and leaves the rest standalone", () => {
    const map = roadmap("map", 3);
    const older = course("older", 2, "r-map");
    const newer = course("newer", 4, "r-map");
    const solo = course("solo", 1);
    const talk = chat("talk", 5);
    const entries = sidebarEntries([talk, newer, map, older, solo]);
    expect(entries.map((e) => e.id)).toEqual(["talk", "map", "solo"]);
    const group = entries[1]!;
    expect(group.kind).toBe("roadmap");
    if (group.kind !== "roadmap") return;
    expect(group.roadmapId).toBe("r-map");
    expect(group.courses).toEqual([newer, older]);
  });

  it("orders a roadmap by the latest activity across it and its courses", () => {
    const map = roadmap("map", 1);
    const child = course("child", 9, "r-map");
    const talk = chat("talk", 5);
    const entries = sidebarEntries([child, talk, map]);
    expect(entries.map((e) => e.id)).toEqual(["map", "talk"]);
    expect(entries[0]!.updatedAt).toBe(child.updatedAt);
    // Day grouping follows the same activity.
    expect(groupSessions(entries, new Date(2026, 9, 30, 12))[0]!.sessions.map((e) => e.id)).toEqual(["map", "talk"]);
  });

  it("keeps a course standalone when its roadmap isn't listed", () => {
    const orphan = course("orphan", 2, "r-gone");
    expect(sidebarEntries([orphan])).toEqual([{ kind: "session", id: "orphan", updatedAt: orphan.updatedAt, session: orphan }]);
  });

  it("never nests a roadmap session or a free chat", () => {
    const map = roadmap("map", 2);
    const other = roadmap("other", 1);
    expect(sidebarEntries([map, other]).map((e) => e.kind)).toEqual(["roadmap", "roadmap"]);
    expect(isRoadmapSession(map)).toBe(true);
    expect(isRoadmapSession(course("x", 1, "r-map"))).toBe(false);
    expect(isRoadmapSession(chat("y", 1))).toBe(false);
  });
});

describe("autoExpandedRoadmaps", () => {
  const map = roadmap("map", 1);
  const other = roadmap("other", 1);
  const inMap = course("inMap", 3, "r-map");
  const inOther = course("inOther", 6, "r-other");

  it("opens the group holding the open course or roadmap", () => {
    const entries = sidebarEntries([map, other, inMap, inOther]);
    expect(autoExpandedRoadmaps(entries, "inMap")).toEqual(new Set(["r-map", "r-other"]));
    expect(autoExpandedRoadmaps(entries, "map").has("r-map")).toBe(true);
  });

  it("opens the group holding the most recent course, even with nothing open", () => {
    const entries = sidebarEntries([map, other, inMap, inOther]);
    expect(autoExpandedRoadmaps(entries, undefined)).toEqual(new Set(["r-other"]));
  });

  it("opens nothing for a standalone course that's more recent", () => {
    const entries = sidebarEntries([map, inMap, course("solo", 8)]);
    expect(autoExpandedRoadmaps(entries, undefined)).toEqual(new Set());
    expect(autoExpandedRoadmaps(entries, "solo")).toEqual(new Set());
  });
});
