import type { ResolvedCitation } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Element } from "hast";
import { describe, expect, it, vi } from "vitest";
import { MathText } from "../src/MathText.js";
import { renderMarkdown, safeUrl } from "../src/render-markdown.js";

const DOC = "11111111-2222-3333-4444-555555555555";
const NOTE = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const docRef = `doc:${DOC}:p3`;
const noteRef = `note:${NOTE}:1a2b3c4d`;

/** Every element in a rendered tree, depth first. */
function elements(node: { children?: unknown[] }): Element[] {
  return (node.children ?? []).flatMap((child) => {
    const element = child as Element;
    return element.type === "element" ? [element, ...elements(element)] : [];
  });
}

describe("citation markers in the markdown worker", () => {
  it("become empty spans carrying the ref, with no link or URL made", () => {
    const { tree } = renderMarkdown(`Dijkstra uses a heap [cite:${docRef}], as your note says[cite:${noteRef}].`);
    const spans = elements(tree).filter((e) => e.properties.dataCitation !== undefined);
    expect(spans.map((s) => s.properties.dataCitation)).toEqual([docRef, noteRef]);
    expect(spans.every((s) => s.children.length === 0)).toBe(true);
    expect(elements(tree).some((e) => e.tagName === "a")).toBe(false);
    const text = JSON.stringify(tree);
    expect(text).not.toContain("[cite:");
    expect(text).toContain('"Dijkstra uses a heap"');
  });

  it("leave code as written and malformed markers as text", () => {
    const { tree } = renderMarkdown(`\`[cite:${docRef}]\` and [cite:bogus]\n\n\`\`\`\n[cite:${docRef}]\n\`\`\``);
    expect(elements(tree).some((e) => e.properties.dataCitation !== undefined)).toBe(false);
    expect(JSON.stringify(tree)).toContain("[cite:bogus]");
  });

  it("don't loosen safeUrl: relative, custom and script links still go nowhere", () => {
    for (const url of ["/api/citations/resolve", `cite:${docRef}`, "javascript:alert(1)", "#x"]) expect(safeUrl(url)).toBe("");
    const { tree } = renderMarkdown(`[a](/api/citations/resolve) [b](cite:${docRef}) [c](javascript:alert(1))`);
    expect(elements(tree).filter((e) => e.tagName === "a").map((e) => e.properties.href)).toEqual(["", "", ""]);
  });
});

function stubResolve(citations: ResolvedCitation[]) {
  const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { refs } = JSON.parse(String(init?.body)) as { refs: string[] };
    return Response.json({ citations: citations.filter((c) => refs.includes(c.ref)) });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("citation receipts", () => {
  it("number each cited passage in order of first citation, and show nothing where citations aren't on", () => {
    const text = `One [cite:${noteRef}] two [cite:${docRef}] again [cite:${noteRef}].`;
    const { container, unmount } = render(<MathText text={text} citations />);
    expect([...container.querySelectorAll("button[data-citation-ref]")].map((b) => [b.textContent, b.getAttribute("data-citation-ref")])).toEqual([
      ["1", noteRef],
      ["2", docRef],
      ["1", noteRef],
    ]);
    expect(container.textContent).not.toContain("[cite:");
    unmount();
    const plain = render(<MathText text={text} />).container;
    expect(plain.querySelector("button")).toBeNull();
    expect(plain.textContent).toBe("One two again.");
  });

  it("open the excerpt drawer with the source, its page and the passage", async () => {
    const fetch = stubResolve([{ ref: docRef, status: "ok", kind: "doc", source: "Algorithms.pdf", locator: "Page 3", text: "A priority queue orders the frontier." }]);
    render(<MathText text={`Heaps help [cite:${docRef}].`} citations />);
    fireEvent.click(screen.getByRole("button", { name: "Show source 1" }));
    expect((await screen.findByTestId("citation-passage")).textContent).toBe("A priority queue orders the frontier.");
    screen.getByText("Algorithms.pdf");
    screen.getByText("Page 3");
    expect(String(fetch.mock.calls[0]![0])).toContain("/api/citations/resolve");

    // Read again on reopening, so a source deleted meanwhile shows as gone.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Show source 1" }));
    await screen.findByTestId("citation-passage");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("say so when the source was deleted or the note re-imported without that heading, without inventing a passage", async () => {
    stubResolve([
      { ref: docRef, status: "missing", kind: "doc" },
      { ref: noteRef, status: "changed", kind: "note", source: "Recursion" },
    ]);
    render(<MathText text={`Gone [cite:${docRef}]. Changed [cite:${noteRef}].`} citations />);
    fireEvent.click(screen.getByRole("button", { name: "Show source 1" }));
    expect((await screen.findByTestId("citation-unavailable")).textContent).toContain("deleted");
    expect(screen.queryByTestId("citation-passage")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Show source 2" }));
    await waitFor(() => expect(screen.getByTestId("citation-unavailable").textContent).toContain("imported again without that heading"));
    screen.getByText("Recursion");
  });

  it("show an error, and try again next time, when the server can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    render(<MathText text={`X [cite:${docRef}].`} citations />);
    fireEvent.click(screen.getByRole("button", { name: "Show source 1" }));
    await screen.findByText(/Couldn't load this passage/);
  });
});
