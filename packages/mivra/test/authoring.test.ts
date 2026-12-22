import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { CourseSummaryView, CourseView, LearnerStateView, MemoryView, RoadmapSummaryView, RoadmapView } from "@mivra/protocol";
import { MockLanguageModelV4 } from "ai/test";
import { simulateReadableStream } from "ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../server/src/app.js";
import { openDb } from "../../server/src/db/client.js";
import { TOKEN_FILE } from "../../server/src/security.js";
import { addMemory, createCourse, createRoadmap, listCourses, listRoadmaps, printSchema, safeTerminalLine, safeTerminalMessage, showCourse, showRoadmap, showState } from "../src/authoring.js";
import { STATE_FILE } from "../src/state.js";

const TOKEN = "authoring-test-token";

const capture = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: { out: (m: string) => stdout.push(m), err: (m: string) => stderr.push(m) },
  };
};

describe("CLI direct authoring commands (ADR-021)", () => {
  let dataDir: string;
  let serverUrl: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "mivra-authoring-"));
    const db = openDb(":memory:");
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "ok" },
            { type: "text-end", id: "t" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            },
          ],
        }) as never,
      }),
    });
    const app = createApp({ db, model: () => model, security: { token: TOKEN, allowedHosts: [] } });
    const listener = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const s = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(s));
    });
    const addr = listener.address();
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
    serverUrl = `http://127.0.0.1:${addr.port}`;
    writeFileSync(join(dataDir, TOKEN_FILE), `${TOKEN}\n`, { mode: 0o600 });
    writeFileSync(
      join(dataDir, STATE_FILE),
      JSON.stringify({ pid: process.pid, port: addr.port, url: serverUrl, startedAt: new Date().toISOString() }),
    );
    closeServer = () => new Promise<void>((resolve, reject) => listener.close((e) => (e ? reject(e) : resolve())));
  });

  afterAll(async () => {
    await closeServer?.();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("prints valid JSON schemas offline for course, roadmap, and memory", () => {
    for (const target of ["course", "roadmap", "memory"] as const) {
      const cap = capture();
      expect(printSchema(target, cap.io)).toBe(0);
      const schema = JSON.parse(cap.stdout.join("\n")) as {
        type: string;
        properties: Record<string, unknown>;
        then?: { properties?: { syllabus?: { properties?: { topics?: { minItems?: number; maxItems?: number } } } } };
      };
      expect(schema.type).toBe("object");
      expect(Object.keys(schema.properties).length).toBeGreaterThan(0);
      if (target === "course") {
        expect(schema.then?.properties?.syllabus?.properties?.topics).toEqual({ minItems: 3, maxItems: 10 });
      }
    }
  });

  it("creates, lists, and shows courses, roadmaps, memories, and learner state", async () => {
    // 1. Create a course via stdin with --source hermes
    const coursePayload = {
      goal: "Understand HTTP/2 multiplexing",
      kind: "lessons",
      syllabus: {
        title: "HTTP/2 Multiplexing",
        icon: "network",
        topics: [
          {
            title: "Binary framing and streams",
            summary: "How frames and stream IDs multiplex over one TCP connection.",
            reason: "Explains latency drops seen in the learner's proxy benchmark.",
            requestedByLearner: true,
            concepts: ["http2 framing", "stream multiplexing"],
          },
        ],
        known: [],
      },
    };
    const createCourseCap = capture();
    expect(
      await createCourse(
        { stdin: true, source: "hermes", json: true },
        { dataDir, readStdin: async () => JSON.stringify(coursePayload) },
        createCourseCap.io,
      ),
    ).toBe(0);
    const createdCourse = JSON.parse(createCourseCap.stdout.join("\n")) as { course: unknown; session: { title: string }; url: string };
    const course = CourseView.parse(createdCourse.course);
    expect(course.status).toBe("active");
    expect(course.authoredBy).toBe("hermes");
    expect(createdCourse.url).toBe(serverUrl);

    // 2. List and show courses
    const listCoursesCap = capture();
    expect(await listCourses({ json: true }, { dataDir }, listCoursesCap.io)).toBe(0);
    const courses = CourseSummaryView.array().parse(JSON.parse(listCoursesCap.stdout.join("\n")));
    expect(courses.some((c) => c.id === course.id && c.authoredBy === "hermes")).toBe(true);

    const showCourseCap = capture();
    expect(await showCourse({ id: course.id, json: false }, { dataDir }, showCourseCap.io)).toBe(0);
    expect(showCourseCap.stdout.join("\n")).toContain("Binary framing and streams");
    expect(showCourseCap.stdout.join("\n")).toContain("[by hermes]");

    // 3. Create a roadmap via --file (default source "cli")
    const roadmapPath = join(dataDir, "roadmap.json");
    writeFileSync(
      roadmapPath,
      JSON.stringify({
        goal: "Network programming",
        title: "Network Programming",
        placementSummary: {
          background: "Knows TypeScript and HTTP basics.",
          targetDepth: "Build reliable networked services",
          preferredLanguage: "Go",
        },
        nodes: [
          { nodeKey: "sockets", title: "TCP sockets", goal: "Understand TCP sockets", suggestedKind: "lessons", conceptKeys: ["tcp"] },
          { nodeKey: "http", title: "HTTP internals", goal: "Understand HTTP framing", suggestedKind: "lessons", conceptKeys: ["http"] },
          { nodeKey: "tls", title: "TLS handshake", goal: "Understand TLS certificates", suggestedKind: "lessons", conceptKeys: ["tls"] },
          { nodeKey: "proxy", title: "Build a reverse proxy", goal: "Build an HTTP reverse proxy", suggestedKind: "project", conceptKeys: ["http", "tcp"] },
        ],
        edges: [
          { fromNodeKey: "sockets", toNodeKey: "http" },
          { fromNodeKey: "http", toNodeKey: "proxy" },
        ],
      }),
    );
    const createRmCap = capture();
    expect(await createRoadmap({ stdin: false, file: roadmapPath, json: true }, { dataDir }, createRmCap.io)).toBe(0);
    const createdRm = JSON.parse(createRmCap.stdout.join("\n")) as { roadmap: unknown };
    const roadmap = RoadmapView.parse(createdRm.roadmap);
    expect(roadmap.authoredBy).toBe("cli");
    expect(roadmap.nodes).toHaveLength(4);

    const listRmCap = capture();
    expect(await listRoadmaps({ json: true }, { dataDir }, listRmCap.io)).toBe(0);
    expect(RoadmapSummaryView.array().parse(JSON.parse(listRmCap.stdout.join("\n"))).some((r) => r.id === roadmap.id)).toBe(true);

    const showRmCap = capture();
    expect(await showRoadmap({ id: roadmap.id, json: false }, { dataDir }, showRmCap.io)).toBe(0);
    expect(showRmCap.stdout.join("\n")).toContain("sockets -> http");

    // 4. Add a memory and inspect state
    const memCap = capture();
    expect(
      await addMemory(
        { kind: "preference", text: "Learns best from concrete network packet diagrams.", source: "hermes", json: true },
        { dataDir },
        memCap.io,
      ),
    ).toBe(0);
    const memory = MemoryView.parse(JSON.parse(memCap.stdout.join("\n")));
    expect(memory.basis).toBe("external");
    expect(memory.authoredBy).toBe("hermes");

    const stateJsonCap = capture();
    expect(await showState({ json: true }, { dataDir }, stateJsonCap.io)).toBe(0);
    const state = LearnerStateView.parse(JSON.parse(stateJsonCap.stdout.join("\n")));
    expect(state.courses.some((c) => c.id === course.id)).toBe(true);
    expect(state.roadmaps.some((r) => r.id === roadmap.id)).toBe(true);
    expect(state.memories.some((m) => m.id === memory.id)).toBe(true);

    const stateHumanCap = capture();
    expect(await showState({ json: false }, { dataDir }, stateHumanCap.io)).toBe(0);
    expect(stateHumanCap.stdout.join("\n")).toContain("HTTP/2 Multiplexing");
    expect(stateHumanCap.stdout.join("\n")).toContain("Network Programming");
  });

  it("reports validation and JSON errors cleanly on stderr", async () => {
    const badJsonCap = capture();
    expect(await createCourse({ stdin: true, json: false }, { dataDir, readStdin: async () => "{not-json" }, badJsonCap.io)).toBe(1);
    expect(badJsonCap.stderr.join("\n")).toContain("valid JSON");

    const badSchemaCap = capture();
    expect(await createCourse({ stdin: true, json: false }, { dataDir, readStdin: async () => "{}" }, badSchemaCap.io)).toBe(1);
    expect(badSchemaCap.stderr.join("\n")).toContain("mivra schema course");
  });

  it("escapes terminal control sequences in human-readable CLI output and error messages", async () => {
    expect(safeTerminalLine("Hello\x1b[31mWorld\u202e\nnext")).toBe("Hello\\x1b[31mWorld\\u202e next");
    expect(safeTerminalMessage("line1\n\x1b]0;pwn\x07line2")).toBe("line1\n\\x1b]0;pwn\\x07line2");

    const escPayload = {
      goal: "Goal\x1b[2Jclear",
      kind: "lessons",
      syllabus: {
        title: "Title\x1b[31mRed",
        topics: [
          {
            title: "Topic\x1b]0;title\x07",
            summary: "Summary\r\nwith\x1b[1mbold",
            reason: "Reason",
            requestedByLearner: false,
            concepts: ["c1"],
          },
        ],
        known: [],
      },
    };
    const createCap = capture();
    expect(
      await createCourse({ stdin: true, json: false }, { dataDir, readStdin: async () => JSON.stringify(escPayload) }, createCap.io),
    ).toBe(0);
    expect(createCap.stdout.join("\n")).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
    expect(createCap.stdout.join("\n")).toContain("\\x1b[31mRed");

    const listCap = capture();
    expect(await listCourses({ json: false }, { dataDir }, listCap.io)).toBe(0);
    expect(listCap.stdout.join("\n")).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
    expect(listCap.stdout.join("\n")).toContain("\\x1b[31mRed");
  });
});
