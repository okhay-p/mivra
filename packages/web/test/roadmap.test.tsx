import type { RoadmapNodeView, RoadmapView } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RoadmapGraph } from "../src/Roadmap.js";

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
});
