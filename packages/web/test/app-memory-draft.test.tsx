import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.js")>()),
  token: "test-token",
}));

import { App } from "../src/App.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const urlOf = (input: unknown) => String(input instanceof Request ? input.url : input);

function stubAppFetch(sessions: { id: string; title: string; updatedAt: string; courseId: string | null; icon: string | null }[] = []) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = urlOf(input);
    if (/\/api\/sessions$/.test(url)) return json(sessions);
    if (/\/api\/sessions\/[^/]+\/messages$/.test(url)) return json([]);
    if (/\/api\/sessions\/[^/]+\/documents$/.test(url)) return json([]);
    if (/\/api\/sessions\/[^/]+\/continuation$/.test(url)) return new Response(null, { status: 204 });
    if (/\/api\/review\/due$/.test(url)) return json({ items: [], total: 0, asOf: "2026-11-30T12:00:00.000Z" });
    if (/\/api\/mastery$/.test(url)) {
      return json({
        scope: "global",
        evidence: { attempts: 0, graded: 0, modelJudged: 0, unsure: 0, recent: 0, recentDays: 14 },
        truncated: false,
        strengths: [],
        focus: [],
        practicing: [],
        unsure: [],
        notStarted: [],
      });
    }
    if (/\/api\/models$/.test(url)) {
      return json({
        current: { model: "openai:gpt-5", effort: null },
        models: [{ id: "openai:gpt-5", name: "GPT-5", contextLength: null, price: null, reasoning: null }],
        providers: [],
        pinned: [],
        recent: [],
        suggested: [],
        catalog: "fresh",
        unavailable: null,
      });
    }
    if (/\/api\/settings\/providers$/.test(url)) return json({ providers: [{ id: "openai", name: "OpenAI", source: "env", hint: null }], customProviders: [], chatgpt: null });
    return json([]);
  });
}

it("preserves unsent session composer text when opening Memory and returning to the session", async () => {
  stubAppFetch([
    { id: "s1", title: "Linear algebra", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null },
    { id: "s2", title: "Probability", updatedAt: "2026-11-30T11:00:00.000Z", courseId: null, icon: null },
  ]);

  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: "Linear algebra" }));
  const box = (await screen.findByRole("textbox", { name: "Message" })) as HTMLInputElement;
  fireEvent.change(box, { target: { value: "Why does the determinant scale area?" } });
  expect(box.value).toBe("Why does the determinant scale area?");

  fireEvent.click(screen.getByRole("button", { name: /^Memory$/ }));
  expect(await screen.findByTestId("memory-screen")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();

  // Switching to another session does not leak s1's draft.
  fireEvent.click(screen.getByRole("button", { name: "Probability" }));
  const otherBox = (await screen.findByRole("textbox", { name: "Message" })) as HTMLInputElement;
  expect(otherBox.value).toBe("");

  // Returning to s1 restores the unsent composer text.
  fireEvent.click(screen.getByRole("button", { name: "Linear algebra" }));
  const restored = (await screen.findByRole("textbox", { name: "Message" })) as HTMLInputElement;
  expect(restored.value).toBe("Why does the determinant scale area?");
}, 15_000);

it("preserves an unfinished course plan across Memory navigation", async () => {
  stubAppFetch();
  render(<App />);

  const goal = (await screen.findByRole("textbox", { name: "What do you want to learn?" })) as HTMLInputElement;
  fireEvent.change(goal, { target: { value: "Quantum computing" } });

  fireEvent.keyDown(screen.getByRole("button", { name: /^Format: / }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "A project in my own repository" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.keyDown(screen.getByRole("button", { name: /^Placement: / }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Thorough" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Sources: general knowledge. Add sources" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Paste" }));
  fireEvent.change(await screen.findByLabelText("Title (optional)"), { target: { value: "Chapter 1 notes" } });
  fireEvent.change(screen.getByLabelText("Text to add"), { target: { value: "Qubits are unit vectors in C^2." } });
  fireEvent.click(screen.getByRole("button", { name: "Add text" }));
  expect(screen.getByRole("list", { name: "Course sources" }).textContent).toContain("Chapter 1 notes");

  // Open Memory, unmounting the start-course form.
  fireEvent.click(screen.getByRole("button", { name: /^Memory$/ }));
  expect(await screen.findByTestId("memory-screen")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "What do you want to learn?" })).toBeNull();

  // Return via New course: goal, format, placement, and pasted source are preserved.
  fireEvent.click(screen.getByRole("button", { name: "New course" }));
  const restoredGoal = (await screen.findByRole("textbox", { name: "What do you want to learn?" })) as HTMLInputElement;
  expect(restoredGoal.value).toBe("Quantum computing");
  expect(screen.getByRole("button", { name: /^Format: / }).textContent).toBe("a project in my repo");
  expect(screen.getByRole("button", { name: /^Placement: / }).textContent).toBe("a thorough check");
  expect(screen.getByRole("button", { name: "Sources: 1 source. Add sources" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Course sources" }).textContent).toContain("Chapter 1 notes");

  // Attaching another source after returning keeps both cleanly.
  fireEvent.click(screen.getByRole("button", { name: "Sources: 1 source. Add sources" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Paste" }));
  fireEvent.change(screen.getByLabelText("Title (optional)"), { target: { value: "Chapter 2 notes" } });
  fireEvent.change(screen.getByLabelText("Text to add"), { target: { value: "Entanglement." } });
  fireEvent.click(screen.getByRole("button", { name: "Add text" }));
  const list = screen.getByRole("list", { name: "Course sources" });
  expect(list.textContent).toContain("Chapter 1 notes");
  expect(list.textContent).toContain("Chapter 2 notes");
}, 15_000);
