import type { NoteGraphView, NoteView, VaultImportView } from "@mivra/protocol";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ALL_CONCEPTS, nodeInDirection, NotesGraph } from "../src/NotesGraph.js";
import { layoutNotesGraph } from "../src/notes-graph-layout.js";

vi.setConfig({ testTimeout: 20_000 });

// jsdom lacks what Radix's Select uses to open and scroll to its options.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const graphView = (over: Partial<NoteGraphView> = {}): NoteGraphView => ({
  mode: "whole",
  focus: null,
  depth: 2,
  totalNotes: 3,
  matchingNotes: 3,
  truncated: false,
  nodes: [
    { id: "a", kind: "note", label: "Recursion", path: "CS/Recursion.md" },
    { id: "b", kind: "note", label: "Stack", path: "CS/Stack.md" },
    { id: "c", kind: "note", label: "Bread", path: "Bread.md" },
    { id: "tag:cs", kind: "tag", label: "#cs", notes: 2 },
    { id: "concept:k", kind: "concept", label: "Call stack", notes: 1 },
    { id: "ghost:base case", kind: "ghost", label: "Base case" },
  ],
  edges: [
    { from: "a", to: "b", kind: "link" },
    { from: "a", to: "ghost:base case", kind: "link" },
    { from: "tag:cs", to: "a", kind: "tag" },
    { from: "tag:cs", to: "b", kind: "tag" },
    { from: "concept:k", to: "b", kind: "concept" },
  ],
  tags: [{ name: "cs", notes: 2 }],
  folders: [{ path: "CS", notes: 2 }],
  ...over,
});

const importView: VaultImportView = {
  id: "i1",
  name: "Vault",
  source: "obsidian",
  noteCount: 3,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  distillation: { status: "idle", pendingNotes: 0, groups: 0, groupsDone: 0, error: null, concepts: 1, memories: 0 },
};
const note: NoteView = { id: "a", importId: "i1", path: "CS/Recursion.md", title: "Recursion", aliases: ["Self reference"], tags: ["cs"], body: "A function that <b>calls</b> itself.", updatedAt: "2026-11-01T00:00:00.000Z" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Answers the graph's requests by path, and records each graph view's query. */
function serve(views: (query: URLSearchParams) => NoteGraphView = () => graphView()) {
  const queries: URLSearchParams[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/imports") return json([importView]);
    if (url.pathname === "/api/imports/i1/graph/view") {
      queries.push(url.searchParams);
      return json(views(url.searchParams));
    }
    if (url.pathname === "/api/notes/a") return json(note);
    if (url.pathname === "/api/imports/i1/notes") return json([{ id: "b", title: "Stack", path: "CS/Stack.md" }]);
    return json({ error: "nope" }, 404);
  });
  return queries;
}

const status = () => screen.getByTestId("notes-graph-status");

describe("notes graph", () => {
  it("draws the view with a named button per node and says what it shows", async () => {
    serve();
    render(<NotesGraph importId="i1" />);
    await waitFor(() => expect(status().textContent).toContain("Whole graph: 3 notes, 1 tag, 1 concept, 1 unresolved link, of 3 notes."));
    const group = screen.getByRole("group", { name: /^Notes graph/ });
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(6);
    expect(within(group).getByRole("button", { name: "Recursion, note in CS/Recursion.md, 3 connections" })).toBeTruthy();
    expect(within(group).getByRole("button", { name: "#cs, tag on 2 notes" })).toBeTruthy();
    expect(within(group).getByRole("button", { name: "Call stack, concept from 1 note" })).toBeTruthy();
    expect(within(group).getByRole("button", { name: "Base case, unresolved link, no such note" })).toBeTruthy();
    // One tab stop for the whole drawing.
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    // The SVG holds the edges and shapes and is hidden from screen readers; labels are HTML over it.
    expect(screen.getAllByTestId("notes-graph-edge")).toHaveLength(5);
    expect(screen.getAllByTestId("notes-graph-label").map((l) => l.textContent)).toContain("#cs");
  });

  it("moves between nodes with the arrow keys and announces what each connects to", async () => {
    serve();
    render(<NotesGraph importId="i1" />);
    const first = await screen.findByRole("button", { name: /^Recursion, note/ });
    act(() => first.focus());
    expect(screen.getByTestId("notes-graph-neighbours").textContent).toMatch(/^Recursion connects to (Stack|#cs|Base case \(unresolved\)), /);
    const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"];
    const moved = keys.some((key) => {
      fireEvent.keyDown(document.activeElement!, { key });
      return document.activeElement !== first;
    });
    expect(moved).toBe(true);
    expect(document.activeElement!.getAttribute("data-testid")).toBe("notes-graph-node");
    expect(document.activeElement!.getAttribute("tabindex")).toBe("0");
    expect(first.getAttribute("tabindex")).toBe("-1");
  });

  it("opens a clicked note to read, as plain text, and recentres the graph on it", async () => {
    const queries = serve();
    render(<NotesGraph importId="i1" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Recursion, note/ }));
    const reader = await screen.findByRole("dialog", { name: "Recursion" });
    await waitFor(() => expect(within(reader).getByTestId("note-body").textContent).toContain("A function that <b>calls</b> itself."));
    expect(within(reader).queryByText("calls", { selector: "b" })).toBeNull();
    expect(within(reader).getByText("CS/Recursion.md · read-only")).toBeTruthy();
    expect(within(reader).getByText("#cs")).toBeTruthy();
    expect(within(reader).getByText("Also called Self reference")).toBeTruthy();
    // Behind the modal reader, so hidden from the accessibility tree for now.
    expect(screen.getByRole("button", { name: /^Recursion, note/, hidden: true }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(reader).getByRole("button", { name: "Show the graph around this note" }));
    await waitFor(() => expect(queries.at(-1)?.get("focus")).toBe("a"));
    expect(queries.at(-1)?.get("mode")).toBe("local");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Recursion" })).toBeNull());
  });

  it("asks the server again when a filter changes", async () => {
    const queries = serve();
    render(<NotesGraph importId="i1" />);
    await waitFor(() => expect(status().textContent).toMatch(/^Whole graph/));
    const tag = screen.getByRole("combobox", { name: "Tag" });
    fireEvent.keyDown(tag, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "#cs (2)" }));
    await waitFor(() => expect(queries.at(-1)?.get("tag")).toBe("cs"));
    expect(queries.at(-1)?.get("depth")).toBe("2");
    expect(queries[0]!.has("tag")).toBe(false);
  });

  it("opens a large import on the local graph, and doesn't offer the whole graph", async () => {
    serve(() => graphView({ mode: "local", focus: "a", totalNotes: 2_000, matchingNotes: 2_000, truncated: true, nodes: graphView().nodes.map((n) => (n.kind === "note" ? { ...n, hops: n.id === "a" ? 0 : 1 } : n)) }));
    render(<NotesGraph importId="i1" />);
    await waitFor(() =>
      expect(status().textContent).toContain("Around Recursion, within 2 hops: 3 notes, 1 tag, 1 concept, 1 unresolved link, of 2,000 notes. Only the nearest are drawn; filter or centre on a note to see others."),
    );
    expect(screen.getByRole("combobox", { name: "Reach" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Show" }), { key: "Enter" });
    expect((await screen.findByRole("option", { name: "Whole graph (over 500 notes)" })).getAttribute("aria-disabled")).toBe("true");
  });

  it("says when nothing matches, and shows the server's error", async () => {
    serve(() => graphView({ nodes: [], edges: [], matchingNotes: 0 }));
    const { unmount } = render(<NotesGraph importId="i1" />);
    await waitFor(() => expect(status().textContent).toContain("No note matches these filters."));
    unmount();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => (String(input).includes("graph") ? json({ error: "Import not found" }, 404) : json([])));
    render(<NotesGraph importId="i1" />);
    await waitFor(() => expect(status().textContent).toContain("Import not found"));
  });

  it("renders the global concept graph without vault imports, including session-only concepts", async () => {
    const conceptQueries: URLSearchParams[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/imports") return json([]);
      if (url.pathname === "/api/concepts/graph/view") {
        conceptQueries.push(url.searchParams);
        return json({
          mode: "whole",
          focus: null,
          depth: 2,
          totalNotes: 0,
          matchingNotes: 0,
          totalConcepts: 2,
          truncated: false,
          nodes: [
            { id: "concept:c1", kind: "concept", label: "Functions", notes: 0 },
            { id: "concept:c2", kind: "concept", label: "Closures", notes: 1 },
          ],
          edges: [{ from: "concept:c1", to: "concept:c2", kind: "prerequisite" }],
          tags: [],
          folders: [],
        } satisfies NoteGraphView);
      }
      return json({ error: "nope" }, 404);
    });

    render(<NotesGraph importId={ALL_CONCEPTS} />);
    await waitFor(() => expect(status().textContent).toContain("Whole concept graph: 2 concepts, 1 connection."));
    const group = await screen.findByRole("group", { name: /^Notes graph/ });
    expect(within(group).getByRole("button", { name: "Functions, concept, 1 connection" })).toBeTruthy();
    expect(within(group).getByRole("button", { name: "Closures, concept from 1 note" })).toBeTruthy();
    // Vault-only filters are hidden in the global concept graph.
    expect(screen.queryByRole("combobox", { name: "Tag" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Find a note" })).toBeNull();
    expect(conceptQueries).toHaveLength(1);
  });

  it("shows an empty state when the global concept graph has no concepts yet", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/imports") return json([]);
      if (url.pathname === "/api/concepts/graph/view") {
        return json({
          mode: "whole",
          focus: null,
          depth: 2,
          totalNotes: 0,
          matchingNotes: 0,
          totalConcepts: 0,
          truncated: false,
          nodes: [],
          edges: [],
          tags: [],
          folders: [],
        } satisfies NoteGraphView);
      }
      return json({ error: "nope" }, 404);
    });

    render(<NotesGraph importId={ALL_CONCEPTS} />);
    await waitFor(() => expect(status().textContent).toContain("No concepts yet."));
  });

  it("navigates disconnected clusters above 500 concepts via concept finder and explicit centre button", async () => {
    const queries: URLSearchParams[] = [];
    const clusterA: NoteGraphView = {
      mode: "local",
      focus: "concept:a0",
      depth: 2,
      totalNotes: 0,
      matchingNotes: 0,
      totalConcepts: 502,
      truncated: true,
      nodes: [
        { id: "concept:a0", kind: "concept", label: "Alpha root", notes: 0, hops: 0 },
        { id: "concept:a1", kind: "concept", label: "Alpha child", notes: 0, hops: 1 },
      ],
      edges: [{ from: "concept:a0", to: "concept:a1", kind: "prerequisite" }],
      tags: [],
      folders: [],
    };
    const clusterB: NoteGraphView = {
      mode: "local",
      focus: "concept:b0",
      depth: 2,
      totalNotes: 0,
      matchingNotes: 0,
      totalConcepts: 502,
      truncated: false,
      nodes: [
        { id: "concept:b0", kind: "concept", label: "Beta root", notes: 0, hops: 0 },
        { id: "concept:b1", kind: "concept", label: "Beta leaf", notes: 0, hops: 1 },
      ],
      edges: [{ from: "concept:b0", to: "concept:b1", kind: "prerequisite" }],
      tags: [],
      folders: [],
    };
    const aroundB1: NoteGraphView = {
      ...clusterB,
      focus: "concept:b1",
      nodes: [
        { id: "concept:b0", kind: "concept", label: "Beta root", notes: 0, hops: 1 },
        { id: "concept:b1", kind: "concept", label: "Beta leaf", notes: 0, hops: 0 },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/imports") return json([]);
      if (url.pathname === "/api/concepts/search") return json([{ id: "b0", name: "Beta root" }]);
      if (url.pathname === "/api/concepts/graph/view") {
        queries.push(url.searchParams);
        const focus = url.searchParams.get("focus");
        if (focus === "concept:b0") return json(clusterB);
        if (focus === "concept:b1") return json(aroundB1);
        return json(clusterA);
      }
      return json({ error: "nope" }, 404);
    });

    render(<NotesGraph importId={ALL_CONCEPTS} />);
    await waitFor(() => expect(status().textContent).toContain("Around Alpha root, within 2 hops: 2 concepts, 1 connection, of 502 concepts."));

    // Reach disconnected cluster B via Find a concept.
    fireEvent.click(screen.getByRole("button", { name: "Find a concept" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Find a concept by name" }), { target: { value: "Beta" } });
    fireEvent.click(await screen.findByRole("option", { name: "Beta root" }));
    await waitFor(() => expect(queries.at(-1)?.get("focus")).toBe("concept:b0"));
    expect(queries.at(-1)?.get("mode")).toBe("local");
    await waitFor(() => expect(status().textContent).toContain("Around Beta root, within 2 hops"));

    // Select a drawn neighbour concept and explicitly centre on it.
    fireEvent.click(await screen.findByRole("button", { name: "Beta leaf, concept, 1 connection" }));
    fireEvent.click(await screen.findByRole("button", { name: "Centre on Beta leaf" }));
    await waitFor(() => expect(queries.at(-1)?.get("focus")).toBe("concept:b1"));
    expect(queries.at(-1)?.get("mode")).toBe("local");
    await waitFor(() => expect(status().textContent).toContain("Around Beta leaf, within 2 hops"));
  });
});

describe("notes graph scope and selection", () => {
  const conceptView = (over: Partial<NoteGraphView> = {}): NoteGraphView => ({
    mode: "whole",
    focus: null,
    depth: 2,
    totalNotes: 0,
    matchingNotes: 0,
    totalConcepts: 2,
    truncated: false,
    nodes: [
      { id: "concept:c1", kind: "concept", label: "Functions", notes: 0, fromSessions: true },
      { id: "concept:c2", kind: "concept", label: "Closures", notes: 1, fromSessions: true },
    ],
    edges: [{ from: "concept:c1", to: "concept:c2", kind: "prerequisite", fromSessions: true }],
    tags: [],
    folders: [],
    ...over,
  });

  /** Serves both graphs, recording every request as `METHOD path?query`. */
  function serveBoth(concepts: () => NoteGraphView = () => conceptView()) {
    const requests: string[] = [];
    const queries: URLSearchParams[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const path = decodeURIComponent(url.pathname);
      requests.push(`${init?.method ?? "GET"} ${path}${url.search}`);
      if (path === "/api/imports") return json([importView]);
      if (path === "/api/imports/i1/graph/view" || path === "/api/concepts/graph/view") {
        queries.push(url.searchParams);
        return json(path.startsWith("/api/concepts") ? concepts() : graphView());
      }
      if (path === "/api/notes/b") return json({ ...note, id: "b", title: "Stack", path: "CS/Stack.md" });
      if (init?.method === "DELETE" && path === "/api/concepts/edges") return json({ fromNotes: false });
      if (init?.method === "DELETE" && path.startsWith("/api/concepts/")) return json({ deleted: true });
      return json({ error: "nope" }, 404);
    });
    return { requests, queries };
  }

  it("starts afresh when the sidebar opens another graph, without fetching the old filters there", async () => {
    const { queries } = serveBoth();
    const { rerender } = render(<NotesGraph importId="i1" />);
    await waitFor(() => expect(status().textContent).toMatch(/^Whole graph/));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Tag" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "#cs (2)" }));
    await waitFor(() => expect(queries.at(-1)?.get("tag")).toBe("cs"));

    rerender(<NotesGraph importId={ALL_CONCEPTS} />);
    await waitFor(() => expect(status().textContent).toContain("Whole concept graph"));
    rerender(<NotesGraph importId="i1" />);
    await waitFor(() => expect(status().textContent).toMatch(/^Whole graph/));
    // The import's graph came back without the tag it had before, and no request carried it to the concept graph.
    expect(queries.at(-1)?.has("tag")).toBe(false);
    expect(queries.filter((q) => q.has("tag"))).toHaveLength(1);
    expect(queries.every((q) => !q.has("focus"))).toBe(true);
  });

  it("centres an import's local graph on the note selected now", async () => {
    const { queries } = serveBoth();
    render(<NotesGraph importId="i1" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Stack, note/ }));
    const reader = await screen.findByRole("dialog", { name: "Stack" });
    fireEvent.keyDown(reader, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Stack" })).toBeNull());
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Show" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Around the selected note" }));
    await waitFor(() => expect(queries.at(-1)?.get("mode")).toBe("local"));
    expect(queries.at(-1)?.get("focus")).toBe("b");
  });

  it("deletes a link and a concept that tutoring sessions recorded, then draws the graph again", async () => {
    const { requests } = serveBoth();
    render(<NotesGraph importId={ALL_CONCEPTS} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Functions, concept/ }));
    const inspector = await screen.findByRole("region", { name: "Concept Functions" });
    const views = () => requests.filter((r) => r.startsWith("GET /api/concepts/graph/view")).length;
    const before = views();

    fireEvent.click(within(inspector).getByRole("button", { name: "Delete link: Functions comes before Closures" }));
    await waitFor(() => expect(requests).toContain("DELETE /api/concepts/edges?from=concept%3Ac1&to=concept%3Ac2&kind=prerequisite"));
    await waitFor(() => expect(views()).toBe(before + 1));

    fireEvent.click(within(await screen.findByRole("region", { name: "Concept Functions" })).getByRole("button", { name: "Remove from sessions" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Remove “Functions” from your sessions?" });
    expect(dialog.textContent).toContain("deletes the concept");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(requests).toContain("DELETE /api/concepts/concept:c1"));
    await waitFor(() => expect(views()).toBe(before + 2));
  });

  it("offers no delete for a concept only notes give", async () => {
    serveBoth(() => conceptView({ nodes: [{ id: "concept:c2", kind: "concept", label: "Closures", notes: 1 }], edges: [], totalConcepts: 1 }));
    render(<NotesGraph importId={ALL_CONCEPTS} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Closures, concept/ }));
    const inspector = await screen.findByRole("region", { name: "Concept Closures" });
    expect(within(inspector).queryByRole("button")).toBeNull();
    expect(inspector.textContent).toContain("from 1 note");
  });

  it("marks concepts with where they stand in the learner's record, in the drawing, the inspector and the names", async () => {
    const mastery = { attempts: 3, correct: 2, incorrect: 1, unsure: 0, modelJudged: 1, modelApproved: 0 };
    serveBoth(() =>
      conceptView({
        nodes: [
          { id: "concept:c1", kind: "concept", label: "Functions", notes: 0, mastery: { status: "focus", ...mastery } },
          { id: "concept:c2", kind: "concept", label: "Closures", notes: 1 },
        ],
        edges: [],
      }),
    );
    const { container } = render(<NotesGraph importId={ALL_CONCEPTS} />);
    const functions = await screen.findByRole("button", { name: /^Functions, concept, .*focus area in your record$/ });
    expect(screen.getByRole("button", { name: /^Closures, concept from 1 note$/ })).toBeTruthy();
    // One mark on the drawing, for the one concept with a record.
    expect(container.querySelectorAll("svg g [data-mastery]")).toHaveLength(1);
    expect(container.querySelector("svg g [data-mastery]")?.getAttribute("data-mastery")).toBe("focus");

    fireEvent.click(functions);
    const inspector = await screen.findByRole("region", { name: "Concept Functions" });
    const badge = within(inspector).getByTestId("concept-mastery");
    expect(badge.textContent).toContain("Focus area");
    expect(badge.textContent).toContain("2 of 3 answers right · 0 of 1 code review approved");
    expect(badge.querySelector("[data-mastery]")?.className).toContain("text-destructive");

    fireEvent.click(screen.getByRole("button", { name: /^Closures, concept/ }));
    expect(within(await screen.findByRole("region", { name: "Concept Closures" })).getByTestId("concept-mastery").textContent).toBe("Not answered on yet");
  });
});

describe("notes graph layout", () => {
  it("is the same every time, keeps every node inside its box, and keeps nodes apart", () => {
    const view = graphView();
    const first = layoutNotesGraph(view);
    expect(layoutNotesGraph(view)).toEqual(first);
    for (const node of first.nodes) {
      expect(node.x - node.radius).toBeGreaterThanOrEqual(0);
      expect(node.y - node.radius).toBeGreaterThanOrEqual(0);
      expect(node.x + node.radius).toBeLessThanOrEqual(first.width);
      expect(node.y + node.radius).toBeLessThanOrEqual(first.height);
    }
    for (const a of first.nodes) for (const b of first.nodes) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.radius + b.radius);
    expect(first.edges).toHaveLength(view.edges.length);
  });

  it("lays out a thousand nodes", () => {
    const nodes = Array.from({ length: 1_000 }, (_, i) => ({ id: `n${i}`, kind: "note" as const, label: `Note ${i}`, path: `${i}.md` }));
    const edges = nodes.map((n, i) => ({ from: n.id, to: nodes[(i * 7 + 1) % nodes.length]!.id, kind: "link" as const }));
    const layout = layoutNotesGraph({ nodes, edges });
    expect(layout.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });

  it("finds the next node in an arrow key's direction, preferring ones straight ahead", () => {
    const layout = {
      width: 300,
      height: 300,
      edges: [],
      nodes: [
        { id: "centre", x: 150, y: 150, radius: 5 },
        { id: "right", x: 250, y: 150, radius: 5 },
        { id: "near-diagonal", x: 200, y: 220, radius: 5 },
        { id: "up", x: 150, y: 40, radius: 5 },
      ],
    };
    expect(nodeInDirection(layout, 0, "ArrowRight")).toBe(1);
    expect(nodeInDirection(layout, 0, "ArrowUp")).toBe(3);
    expect(nodeInDirection(layout, 0, "ArrowDown")).toBe(2);
    expect(nodeInDirection(layout, 0, "ArrowLeft")).toBeUndefined();
    expect(nodeInDirection(layout, 0, "Enter")).toBeUndefined();
  });
});
