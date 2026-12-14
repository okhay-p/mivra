import type { RoadmapView } from "@mivra/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.js")>()),
  token: "test-token",
}));

import { App } from "../src/App.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const urlOf = (input: unknown) => String(input instanceof Request ? input.url : input);

const sse = (chunks: unknown[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } },
  );

const placementMessages = [
  { id: "m-user-0", role: "user", parts: [{ type: "text", text: "Systems programming" }] },
  { id: "m-asst-0", role: "assistant", parts: [{ type: "text", text: "Roadmap created." }] },
];

const roadmapView: RoadmapView = {
  id: "rm-1",
  sessionId: "s-rm",
  title: "Systems programming",
  goal: "Systems programming",
  status: "active",
  placementDepth: "skip",
  placementSummary: null,
  placementCompletedAt: "2026-11-30T12:00:00.000Z",
  activeVersion: 1,
  interviewMessageId: "m-asst-0",
  change: null,
  nodes: [
    {
      id: "n-1",
      nodeKey: "sockets",
      title: "Sockets",
      goal: "Build networked programs",
      suggestedKind: "lessons",
      conceptKeys: ["sockets"],
      conceptState: {},
      assertion: null,
      status: "not_started",
      course: null,
    },
  ],
  edges: [],
  createdAt: "2026-11-30T12:00:00.000Z",
  updatedAt: "2026-11-30T12:00:00.000Z",
};

it("does not let a mount continuation check overwrite an Explain prompt in the Tutor drawer", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const continuationCalls: string[] = [];
  const chatCalls: string[] = [];

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (/\/api\/sessions$/.test(url)) {
      return json([{ id: "s-rm", title: "Systems programming", updatedAt: "2026-11-30T12:00:00.000Z", courseId: null, roadmapId: "rm-1", icon: null }]);
    }
    if (/\/api\/sessions\/s-rm\/roadmap$/.test(url)) return json(roadmapView);
    if (/\/api\/sessions\/s-rm\/messages$/.test(url)) return json(placementMessages);
    if (/\/api\/sessions\/s-rm\/documents$/.test(url)) return json([]);
    if (/\/api\/sessions\/s-rm\/continuation$/.test(url)) {
      continuationCalls.push(url);
      return new Response(null, { status: 204 });
    }
    if (/\/api\/sessions\/s-rm\/chat$/.test(url) && method === "POST") {
      chatCalls.push(String(init?.body ?? ""));
      return sse([
        { type: "start" },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Sockets connect two endpoints." },
        { type: "text-end", id: "t1" },
        { type: "finish", finishReason: "stop" },
      ]);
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

  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Systems programming/ }));
  const nodeButton = await screen.findByRole("button", { name: /Sockets/ });
  fireEvent.click(nodeButton);
  fireEvent.click(await screen.findByRole("button", { name: "Explain: Sockets" }));

  const drawer = await screen.findByRole("dialog", { name: "Tutor" });
  await waitFor(() => {
    expect(drawer.textContent).toContain('Explain "Sockets"');
    expect(drawer.textContent).toContain("Sockets connect two endpoints.");
  });
  expect(chatCalls).toHaveLength(1);
  expect(continuationCalls).toHaveLength(0);
}, 15_000);
