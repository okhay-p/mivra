import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.js")>()),
  token: "test-token",
}));

import { App } from "../src/App.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const urlOf = (input: unknown) => String(input instanceof Request ? input.url : input);

it("preserves unsent session composer text when opening Memory and returning to the session", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

  const sessions = [
    { id: "s1", title: "Linear algebra", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, icon: null },
    { id: "s2", title: "Probability", updatedAt: "2026-11-30T11:00:00.000Z", courseId: null, icon: null },
  ];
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
    if (/\/api\/models$/.test(url)) return json({ current: { model: "openai:gpt-5", effort: null }, models: [], providers: [], pinned: [], recent: [] });
    if (/\/api\/settings\/providers$/.test(url)) return json({ providers: [{ id: "openai", name: "OpenAI", source: "env", hint: null }], customProviders: [], chatgpt: null });
    return json([]);
  });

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
