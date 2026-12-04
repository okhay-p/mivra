import type { RoadmapNodeView, RoadmapView } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RoadmapGraph, RoadmapSession, stalePlacementLabel } from "../src/Roadmap.js";

const at = "2026-12-05T00:00:00.000Z";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const summary = (status: "strength" | "focus") => ({ status, attempts: 2, correct: status === "strength" ? 2 : 0, incorrect: status === "focus" ? 2 : 0, unsure: 0, modelJudged: 0, modelApproved: 0 });

const node = (nodeKey: string, title: string, extra: Partial<RoadmapNodeView> = {}): RoadmapNodeView => ({
  id: `n-${nodeKey}`,
  nodeKey,
  title,
  goal: `Goal of ${title}.`,
  suggestedKind: "lessons",
  conceptKeys: [],
  conceptState: {},
  assertion: null,
  status: "not_started",
  course: null,
  ...extra,
});

const roadmap = (nodes: RoadmapNodeView[]): RoadmapView => ({
  id: "r1",
  sessionId: "s1",
  title: "Systems",
  goal: "Systems programming",
  status: "active",
  placementDepth: "quick",
  placementSummary: null,
  placementCompletedAt: at,
  activeVersion: 1,
  interviewMessageId: null,
  change: null,
  nodes,
  edges: [{ fromNodeKey: "basics", toNodeKey: "shell" }],
  createdAt: at,
  updatedAt: at,
});

const basics = node("basics", "C basics", {
  conceptKeys: ["pointers", "structs", "untested"],
  conceptState: { pointers: summary("strength"), structs: summary("focus") },
  status: "done",
  assertion: "known",
  course: { id: "c1", sessionId: "cs1", title: "C course", icon: null, kind: "lessons", status: "complete", lessonsFinished: 2, topicCount: 2, completedAt: at },
});
const shell = node("shell", "Build a toy shell", { suggestedKind: "project" });

describe("RoadmapGraph", () => {
  it("names each concept beside its mastery on the card and in the sheet", () => {
    render(<RoadmapGraph roadmap={roadmap([basics, shell])} courses={[]} onUpdated={() => {}} onOpenSession={() => {}} />);
    const card = screen.getByRole("button", { name: /^C basics/ });
    const concepts = within(card).getByLabelText("Concept mastery");
    expect(concepts.textContent).toContain("pointers: Strength");
    expect(concepts.textContent).toContain("structs: Focus area");
    fireEvent.click(card);
    const sheet = screen.getByRole("dialog", { name: "C basics" });
    const list = within(sheet).getByRole("list", { name: "Concepts in this step" });
    expect(list.textContent).toContain("pointers");
    expect(list.textContent).toContain("untested");
    expect(list.textContent).toContain("No answers yet");
  });

  it("shows prerequisites as advice, jumps between nodes, and opens the linked course", () => {
    const open = vi.fn();
    render(<RoadmapGraph roadmap={roadmap([basics, shell])} courses={[]} onUpdated={() => {}} onOpenSession={open} />);
    fireEvent.click(screen.getByRole("button", { name: /^Build a toy shell/ }));
    const sheet = screen.getByRole("dialog", { name: "Build a toy shell" });
    // A finished prerequisite shows its status and the learner's claim both.
    expect(within(sheet).getByText("Done")).toBeTruthy();
    expect(within(sheet).getByText("Known")).toBeTruthy();
    expect(within(sheet).getByText("You've covered what's recommended first.")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "C basics" }));
    const prerequisite = screen.getByRole("dialog", { name: "C basics" });
    fireEvent.click(within(prerequisite).getByRole("button", { name: /Open course/ }));
    expect(open).toHaveBeenCalledWith("cs1");
  });

  it("sets an assertion, links a course, and shows a refusal", async () => {
    const updated = roadmap([basics, { ...shell, assertion: "skipped" }]);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json(updated)).mockResolvedValueOnce(json({ error: "This course is already linked to another roadmap node" }, 409));
    const onUpdated = vi.fn();
    render(<RoadmapGraph roadmap={roadmap([basics, shell])} courses={[{ courseId: "c9", title: "Other course" }]} onUpdated={onUpdated} onOpenSession={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^Build a toy shell/ }));
    const sheet = screen.getByRole("dialog", { name: "Build a toy shell" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updated, false));
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({ assertion: "skipped" });
    expect(String(fetch.mock.calls[0]![0])).toContain("/api/roadmaps/r1/nodes/n-shell");

    fireEvent.keyDown(within(sheet).getByRole("button", { name: "Link existing course" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Other course" }));
    expect(await within(sheet).findByRole("alert")).toHaveProperty("textContent", "This course is already linked to another roadmap node");
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toEqual({ courseId: "c9" });
  });

  it("unlinks a node's course", async () => {
    const unlinked = roadmap([{ ...basics, course: null, status: "not_started" }, shell]);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json(unlinked));
    const onUpdated = vi.fn();
    render(<RoadmapGraph roadmap={roadmap([basics, shell])} courses={[]} onUpdated={onUpdated} onOpenSession={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^C basics/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "C basics" })).getByRole("button", { name: /Unlink course/ }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(unlinked, true));
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({ courseId: null });
  });

  it("starts a course from a node with soft prerequisite warning, defaults, and overrides", async () => {
    const unfinishedPrereq = node("basics", "C basics");
    const rm: RoadmapView = {
      ...roadmap([unfinishedPrereq, shell]),
      placementSummary: { background: "Knows Python", targetDepth: "Working", preferredLanguage: "C", date: at },
    };
    const spawnedSession = { id: "s-shell", title: "Build a toy shell", updatedAt: at, courseId: "c-shell", icon: null, roadmapId: "r1", roadmapNodeId: "n-shell" };
    const spawnedCourse = { id: "c-shell", sessionId: "s-shell", goal: shell.goal, kind: "project", status: "interviewing", syllabus: null, interviewMessageId: null, preferredLanguage: "Rust", createdAt: at };
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ course: spawnedCourse, session: spawnedSession }, 201));
    const onStarted = vi.fn();

    render(<RoadmapGraph roadmap={rm} courses={[]} onUpdated={() => {}} onOpenSession={() => {}} onStartedCourse={onStarted} />);
    fireEvent.click(screen.getByRole("button", { name: /^Build a toy shell/ }));
    const sheet = screen.getByRole("dialog", { name: "Build a toy shell" });

    // Soft advisory warning is shown for unfinished prerequisite, without disabling Start course.
    expect(sheet.querySelector("[data-prerequisite-warning]")?.textContent).toContain("Recommended first: C basics");
    const startBtn = within(sheet).getByRole("button", { name: /Start course/ });
    expect((startBtn as HTMLButtonElement).disabled).toBe(false);

    // Defaults to suggestedKind (project), inherit placement ("From roadmap"), and inherited language ("C").
    const formatGroup = within(sheet).getByRole("group", { name: "Course format" });
    expect(within(formatGroup).getByRole("button", { name: "Project" }).getAttribute("aria-pressed")).toBe("true");
    const placementGroup = within(sheet).getByRole("group", { name: "Placement" });
    expect(within(placementGroup).getByRole("button", { name: "From roadmap" }).getAttribute("aria-pressed")).toBe("true");
    const langInput = within(sheet).getByLabelText("Language") as HTMLInputElement;
    expect(langInput.value).toBe("C");

    // Override language and opt into quick check
    fireEvent.change(langInput, { target: { value: "Rust" } });
    fireEvent.click(within(placementGroup).getByRole("button", { name: "Quick check" }));
    fireEvent.click(startBtn);

    await waitFor(() => expect(onStarted).toHaveBeenCalledWith({ session: spawnedSession, goal: shell.goal, documentIds: [] }));
    expect(String(fetch.mock.calls[0]![0])).toContain("/api/courses");
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
      goal: shell.goal,
      kind: "project",
      placementDepth: "quick",
      roadmapNodeId: "n-shell",
      preferredLanguage: "Rust",
    });
  });
});

describe("roadmap Change and Undo (ADR-019 Phase 4)", () => {
  const changed: RoadmapView = {
    ...roadmap([basics, shell]),
    activeVersion: 2,
    change: { version: 2, source: "tutor", reason: "Made the shell a networked one", changedNodeKeys: ["shell"], removedTitles: ["Sockets"], canUndo: true, createdAt: at },
  };

  it("highlights the steps the tutor changed and offers Explain, and Change only for unstarted steps", () => {
    const onExplain = vi.fn();
    const onChange = vi.fn();
    render(<RoadmapGraph roadmap={changed} courses={[]} onUpdated={() => {}} onOpenSession={() => {}} onExplain={onExplain} onChange={onChange} />);
    const shellCard = screen.getByRole("button", { name: /^Build a toy shell.*changed in version 2/ });
    expect(shellCard.getAttribute("data-changed")).toBe("true");
    expect(shellCard.textContent).toContain("Changed in v2");
    expect(screen.getByRole("button", { name: /^C basics/ }).getAttribute("data-changed")).toBeNull();

    fireEvent.click(shellCard);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Build a toy shell" })).getByRole("button", { name: "Change: Build a toy shell" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ nodeKey: "shell" }));

    // A started step can be explained but not changed.
    fireEvent.click(screen.getByRole("button", { name: /^C basics/ }));
    const started = screen.getByRole("dialog", { name: "C basics" });
    expect(within(started).queryByRole("button", { name: "Change: C basics" })).toBeNull();
    fireEvent.click(within(started).getByRole("button", { name: "Explain: C basics" }));
    expect(onExplain).toHaveBeenCalledWith(expect.objectContaining({ nodeKey: "basics" }));
  });

  it("shows the tutor's reason and undoes the change", async () => {
    const restored: RoadmapView = { ...roadmap([basics, shell]), activeVersion: 3, change: { ...changed.change!, version: 3, source: "undo", reason: "Undid: Made the shell a networked one", canUndo: false } };
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json(changed)).mockResolvedValueOnce(json(restored));
    const onChanged = vi.fn();
    render(<RoadmapSession sessionId="s1" courses={[]} renderChat={() => null} onChanged={onChanged} onOpenSession={() => {}} />);
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain("Mivra changed the roadmap (version 2): Made the shell a networked one");
    expect(banner.textContent).toContain("Removed: Sockets.");
    fireEvent.click(within(banner).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByText(/Mivra changed the roadmap/)).toBeNull());
    expect(String(fetch.mock.calls[1]![0])).toContain("/api/roadmaps/r1/undo");
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toEqual({ version: 2 });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /changed in version/ })).toBeNull();
  });

  it("says when a change can't be undone any more", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ ...changed, change: { ...changed.change!, canUndo: false } }));
    render(<RoadmapSession sessionId="s1" courses={[]} renderChat={() => null} onChanged={() => {}} onOpenSession={() => {}} />);
    const banner = await screen.findByRole("status");
    expect(within(banner).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(banner.textContent).toContain("can't be undone");
  });

  it("offers to refresh a stale roadmap through the tutor", async () => {
    const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      json({ ...roadmap([basics, shell]), placementSummary: { background: "b", targetDepth: "t", preferredLanguage: null, date: old } }),
    );
    const renderChat = vi.fn(() => null);
    render(<RoadmapSession sessionId="s1" courses={[]} renderChat={renderChat} onChanged={() => {}} onOpenSession={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Planned 6 months ago/ }));
    await waitFor(() =>
      expect(renderChat).toHaveBeenLastCalledWith(
        expect.objectContaining({ prompt: expect.objectContaining({ send: true, text: expect.stringContaining("planned 6 months ago. Please refresh the steps I haven't started") }) }),
      ),
    );
  });

  it("labels only stale placements", () => {
    const now = new Date("2026-12-05T00:00:00.000Z");
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    expect(stalePlacementLabel(undefined, now)).toBeUndefined();
    expect(stalePlacementLabel(ago(90), now)).toBeUndefined();
    expect(stalePlacementLabel(ago(95), now)).toBe("Planned 3 months ago");
    expect(stalePlacementLabel(ago(400), now)).toBe("Planned a year ago");
    expect(stalePlacementLabel(ago(800), now)).toBe("Planned 2 years ago");
  });
});
