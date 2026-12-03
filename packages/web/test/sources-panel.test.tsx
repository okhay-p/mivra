import type { DocumentView, SourceView } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentChips, LibraryAttachButton, useDocuments } from "../src/Documents.js";
import { SourcesPanel } from "../src/SourcesPanel.js";
import { TooltipProvider } from "@/components/ui/tooltip";

const source = (over: Partial<SourceView> = {}): SourceView => ({
  id: "doc-1",
  filename: "CLRS.pdf",
  kind: "pdf",
  byteSize: 4096,
  textChars: 2400,
  pageCount: 12,
  pagesWithText: 12,
  status: "ready",
  attachmentCount: 1,
  createdAt: "2026-11-30T00:00:00.000Z",
  ...over,
});

const attachedDoc = (over: Partial<DocumentView> = {}): DocumentView => ({
  id: "doc-1",
  sessionId: "s1",
  messageId: null,
  filename: "CLRS.pdf",
  kind: "pdf",
  byteSize: 4096,
  pageCount: 12,
  pagesWithText: 12,
  status: "ready",
  createdAt: "2026-11-30T00:00:00.000Z",
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.restoreAllMocks());

describe("SourcesPanel", () => {
  it("lists library sources, pastes a new Markdown source, attaches to active chat, and deletes permanently", async () => {
    const pasted = source({ id: "doc-2", filename: "Graphs.md", kind: "markdown", pageCount: 2, pagesWithText: 2, attachmentCount: 0 });
    const onLibraryChanged = vi.fn();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json([source()])) // initial GET /api/sources
      .mockResolvedValueOnce(json(pasted, 201)) // POST /api/sources/text
      .mockResolvedValueOnce(json(attachedDoc({ id: "doc-2", filename: "Graphs.md", kind: "markdown", pageCount: 2, pagesWithText: 2 }), 201)) // POST /api/sessions/s1/documents/attach
      .mockResolvedValueOnce(json([{ ...pasted, attachmentCount: 1 }, source()])) // refresh GET /api/sources
      .mockResolvedValueOnce(new Response(null, { status: 204 })); // DELETE /api/sources/doc-1

    render(<SourcesPanel open={true} onOpenChange={() => {}} activeSessionId="s1" onLibraryChanged={onLibraryChanged} />);

    expect(await screen.findByText("CLRS.pdf")).toBeTruthy();
    expect(screen.getByText("Used in 1 session")).toBeTruthy();

    // Paste a new Markdown source.
    fireEvent.click(screen.getByRole("button", { name: /Paste text or Markdown/ }));
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "Graphs.md" } });
    fireEvent.change(screen.getByLabelText("Content"), { target: { value: "# BFS\nBreadth-first search visits vertices by distance." } });
    fireEvent.click(screen.getByRole("button", { name: "Save to library" }));

    expect(await screen.findByText("Graphs.md")).toBeTruthy();
    expect(screen.getByText("Markdown")).toBeTruthy();

    // Attach the new source to active session s1.
    const attachButtons = screen.getAllByRole("button", { name: /Attach to chat/ });
    fireEvent.click(attachButtons[0]!);
    await waitFor(() => expect(onLibraryChanged).toHaveBeenCalledTimes(1));

    // Delete CLRS.pdf permanently with confirmation.
    fireEvent.click(screen.getByRole("button", { name: "Delete CLRS.pdf from library" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(screen.queryByText("CLRS.pdf")).toBeNull());
    expect(onLibraryChanged).toHaveBeenCalledTimes(2);

    const urls = fetchSpy.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)));
    expect(urls.some((u) => u.includes("/api/sources/text"))).toBe(true);
    expect(urls.some((u) => u.includes("/api/sessions/s1/documents/attach"))).toBe(true);
    expect(urls.some((u) => u.includes("/api/sources/doc-1"))).toBe(true);
  });
});

function PickerHarness({ sessionId }: { sessionId: string }) {
  const documents = useDocuments(sessionId);
  // The app's one tooltip provider (in the sidebar) is what lets neighbouring tooltips skip their delay.
  return (
    <TooltipProvider>
      <DocumentChips documents={documents} />
      <LibraryAttachButton documents={documents} />
    </TooltipProvider>
  );
}

describe("LibraryAttachButton in chat", () => {
  it("attaches an existing library source, pastes text, and detaches via session endpoint", async () => {
    const pastedDoc = attachedDoc({ id: "doc-pasted", filename: "Notes.md", kind: "markdown", pageCount: 1, pagesWithText: 1 });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json([])) // GET /api/sessions/s1/documents
      .mockResolvedValueOnce(json([source()])) // GET /api/sources (picker open)
      .mockResolvedValueOnce(json(attachedDoc(), 201)) // POST /api/sessions/s1/documents/attach
      .mockResolvedValueOnce(json([source()])) // GET /api/sources (picker reopen)
      .mockResolvedValueOnce(json(pastedDoc, 201)) // POST /api/sessions/s1/documents/text
      .mockResolvedValueOnce(new Response(null, { status: 204 })); // DELETE /api/sessions/s1/documents/doc-1

    render(<PickerHarness sessionId="s1" />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    // Open picker and attach CLRS.pdf from library.
    fireEvent.click(screen.getByRole("button", { name: "Attach from library or paste text" }));
    expect(await screen.findByText("CLRS.pdf")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    expect(await screen.findByText("12 pages")).toBeTruthy();

    // Open picker again, switch to Paste text, and paste a Markdown note.
    fireEvent.click(screen.getByRole("button", { name: "Attach from library or paste text" }));
    expect(await screen.findByText(/already attached here/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Paste text/ }));
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "Notes.md" } });
    fireEvent.change(screen.getByLabelText("Content"), { target: { value: "Some pasted markdown study notes with enough content." } });
    fireEvent.click(screen.getByRole("button", { name: "Attach text" }));
    expect(await screen.findByText("Notes.md")).toBeTruthy();

    // Removing the chip detaches from the session (not DELETE /api/documents/:id).
    fireEvent.click(screen.getByRole("button", { name: "Remove CLRS.pdf" }));
    await waitFor(() => expect(screen.queryByText("CLRS.pdf")).toBeNull());
    const lastCall = fetchSpy.mock.calls.at(-1)!;
    const lastUrl = lastCall[0] instanceof Request ? lastCall[0].url : String(lastCall[0]);
    expect(lastUrl).toContain("/api/sessions/s1/documents/doc-1");
  });
});
