import { readFileSync, statSync } from "node:fs";
import {
  CourseSummaryView,
  CourseView,
  CreateCourseDirect,
  CreateMemoryInput,
  CreateRoadmapDirect,
  LearnerStateView,
  MemoryView,
  RoadmapSummaryView,
  RoadmapView,
  type MemoryKind,
} from "@mivra/protocol";
import { z } from "zod";
import { ApiError, connect } from "./client.js";

/**
 * Direct authoring and state-inspection CLI commands for learners, scripts, and external agents (ADR-021).
 * Every command talks to Mivra's HTTP API via `connect` (local running Mivra, or remote via `mivra link --server`).
 */

type Io = { out: (message: string) => void; err: (message: string) => void };
export type AuthoringEnv = { dataDir: string; readStdin?: () => Promise<string> };

/** Maximum JSON input accepted from stdin or `--file` (1 MB). */
const MAX_INPUT_BYTES = 1024 * 1024;

export type SchemaTarget = "course" | "roadmap" | "memory";

const SCHEMAS: Record<SchemaTarget, z.ZodType> = {
  course: CreateCourseDirect,
  roadmap: CreateRoadmapDirect,
  memory: CreateMemoryInput,
};

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("\n");
}

function report(error: unknown, io: Io): number {
  if (error instanceof ApiError) {
    io.err(error.message);
    return 1;
  }
  throw error;
}

async function readStreamText(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_INPUT_BYTES) throw new ApiError(`Input exceeds the ${MAX_INPUT_BYTES / (1024 * 1024)} MB limit.`);
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonInput(source: { stdin: boolean; file?: string }, readStdin: () => Promise<string>): Promise<Record<string, unknown>> {
  let raw: string;
  if (source.file) {
    let stat;
    try {
      stat = statSync(source.file);
    } catch {
      throw new ApiError(`Couldn't read ${source.file}.`);
    }
    if (!stat.isFile()) throw new ApiError(`${source.file} isn't a file.`);
    if (stat.size > MAX_INPUT_BYTES) throw new ApiError(`${source.file} exceeds the ${MAX_INPUT_BYTES / (1024 * 1024)} MB limit.`);
    raw = readFileSync(source.file, "utf8");
  } else {
    raw = await readStdin();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ApiError(`Input isn't valid JSON: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError("Input must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

const CreatedSession = z.object({ id: z.string(), title: z.string() });
const CreatedCourseResponse = z.object({ course: CourseView, session: CreatedSession });
const CreatedRoadmapResponse = z.object({ roadmap: RoadmapView, session: CreatedSession });

/** `mivra schema <course|roadmap|memory>` — prints Draft 2020-12 JSON Schema directly from `@mivra/protocol`. */
export function printSchema(target: SchemaTarget, io: Io): number {
  const schema = z.toJSONSchema(SCHEMAS[target], { unrepresentable: "any" }) as Record<string, unknown>;
  if (target === "course") {
    // Encode the ADR-017 project milestone bound (enforced at runtime via superRefine) in the exported JSON Schema too.
    schema.if = { properties: { kind: { const: "project" } }, required: ["kind"] };
    schema.then = { properties: { syllabus: { properties: { topics: { minItems: 3, maxItems: 10 } } } } };
  }
  io.out(JSON.stringify(schema, null, 2));
  return 0;
}

/** `mivra state [--json]` */
export async function showState(options: { json: boolean }, env: AuthoringEnv, io: Io): Promise<number> {
  try {
    const { call } = await connect(env.dataDir);
    const state = LearnerStateView.parse(await call("/learner/state"));
    if (options.json) {
      io.out(JSON.stringify(state, null, 2));
      return 0;
    }
    const activeCourses = state.courses.filter((c) => c.status === "active");
    const activeRoadmaps = state.roadmaps.filter((r) => r.status === "active");
    const visibleMemories = state.memories.filter((m) => !m.held);
    const lines = [
      `Courses: ${state.courses.length} total (${activeCourses.length} active)`,
      ...activeCourses.slice(0, 5).map((c) => `  - ${c.title} (${c.lessonsFinished}/${c.topicCount} lessons)${c.authoredBy ? ` [by ${c.authoredBy}]` : ""}`),
      `Roadmaps: ${state.roadmaps.length} total (${activeRoadmaps.length} active)`,
      ...activeRoadmaps.slice(0, 5).map((r) => `  - ${r.title} (${r.nodesDone}/${r.nodeCount} done)${r.authoredBy ? ` [by ${r.authoredBy}]` : ""}`),
      `Mastery: ${state.mastery.strengths.length} strengths, ${state.mastery.focus.length} focus areas, ${state.mastery.practicing.length} practicing`,
      `Due reviews: ${state.dueReviews.items.length}`,
      `Memories: ${visibleMemories.length} active`,
    ];
    io.out(lines.join("\n"));
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra courses list [--json]` */
export async function listCourses(options: { json: boolean }, env: AuthoringEnv, io: Io): Promise<number> {
  try {
    const { call } = await connect(env.dataDir);
    const courses = CourseSummaryView.array().parse(await call("/courses"));
    if (options.json) {
      io.out(JSON.stringify(courses, null, 2));
      return 0;
    }
    if (courses.length === 0) {
      io.out("No courses yet.");
      return 0;
    }
    for (const c of courses) {
      const by = c.authoredBy ? `  by ${c.authoredBy}` : "";
      io.out(`${c.id}  ${c.status}  ${c.kind}  ${c.title} (${c.lessonsFinished}/${c.topicCount} lessons)${by}`);
    }
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra courses show <id> [--json]` */
export async function showCourse(options: { id: string; json: boolean }, env: AuthoringEnv, io: Io): Promise<number> {
  try {
    const { call } = await connect(env.dataDir);
    const course = CourseView.parse(await call(`/courses/${encodeURIComponent(options.id)}`));
    if (options.json) {
      io.out(JSON.stringify(course, null, 2));
      return 0;
    }
    const lines = [
      `Course ${course.id} (${course.status}, ${course.kind})${course.authoredBy ? ` [by ${course.authoredBy}]` : ""}`,
      `Goal: ${course.goal}`,
      ...(course.preferredLanguage ? [`Language: ${course.preferredLanguage}`] : []),
    ];
    if (course.syllabus) {
      lines.push(`Syllabus v${course.syllabus.version} (${course.syllabus.topics.length} topics):`);
      course.syllabus.topics.forEach((topic, i) => {
        lines.push(`  ${i + 1}. ${topic.title} — ${topic.summary}`);
      });
    } else {
      lines.push("No syllabus written yet.");
    }
    io.out(lines.join("\n"));
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra courses create (--stdin | --file <path>) [--source <name>] [--json]` */
export async function createCourse(
  options: { stdin: boolean; file?: string; source?: string; json: boolean },
  env: AuthoringEnv,
  io: Io,
): Promise<number> {
  try {
    const raw = await readJsonInput(options, env.readStdin ?? readStreamText);
    const authoredBy = options.source ?? (typeof raw.authoredBy === "string" ? raw.authoredBy : undefined) ?? "cli";
    const parsed = CreateCourseDirect.safeParse({ ...raw, authoredBy });
    if (!parsed.success) {
      throw new ApiError(`Invalid course payload:\n${formatIssues(parsed.error)}\nRun \`mivra schema course\` to inspect the schema.`);
    }
    const { call, url } = await connect(env.dataDir);
    const created = CreatedCourseResponse.parse(
      await call("/courses/direct", { method: "POST", body: JSON.stringify(parsed.data) }),
    );
    if (options.json) {
      io.out(JSON.stringify({ ...created, url }, null, 2));
      return 0;
    }
    const topics = created.course.syllabus?.topics.length ?? 0;
    io.out(`Created course "${created.session.title}" (${created.course.id}) with ${topics} topic${topics === 1 ? "" : "s"}. Open ${url}`);
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra roadmaps list [--json]` */
export async function listRoadmaps(options: { json: boolean }, env: AuthoringEnv, io: Io): Promise<number> {
  try {
    const { call } = await connect(env.dataDir);
    const roadmaps = RoadmapSummaryView.array().parse(await call("/roadmaps"));
    if (options.json) {
      io.out(JSON.stringify(roadmaps, null, 2));
      return 0;
    }
    if (roadmaps.length === 0) {
      io.out("No roadmaps yet.");
      return 0;
    }
    for (const r of roadmaps) {
      const by = r.authoredBy ? `  by ${r.authoredBy}` : "";
      io.out(`${r.id}  ${r.status}  ${r.title} (${r.nodesDone}/${r.nodeCount} done, ${r.nodesInProgress} in progress)${by}`);
    }
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra roadmaps show <id> [--json]` */
export async function showRoadmap(options: { id: string; json: boolean }, env: AuthoringEnv, io: Io): Promise<number> {
  try {
    const { call } = await connect(env.dataDir);
    const roadmap = RoadmapView.parse(await call(`/roadmaps/${encodeURIComponent(options.id)}`));
    if (options.json) {
      io.out(JSON.stringify(roadmap, null, 2));
      return 0;
    }
    const lines = [
      `Roadmap ${roadmap.id}: ${roadmap.title} (${roadmap.status})${roadmap.authoredBy ? ` [by ${roadmap.authoredBy}]` : ""}`,
      `Goal: ${roadmap.goal}`,
      `Nodes (${roadmap.nodes.length}):`,
      ...roadmap.nodes.map((n) => `  - [${n.status}${n.assertion ? `/${n.assertion}` : ""}] ${n.nodeKey}: ${n.title} (${n.suggestedKind})`),
    ];
    if (roadmap.edges.length > 0) {
      lines.push("Prerequisites:");
      for (const e of roadmap.edges) lines.push(`  - ${e.fromNodeKey} -> ${e.toNodeKey}`);
    }
    io.out(lines.join("\n"));
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra roadmaps create (--stdin | --file <path>) [--source <name>] [--json]` */
export async function createRoadmap(
  options: { stdin: boolean; file?: string; source?: string; json: boolean },
  env: AuthoringEnv,
  io: Io,
): Promise<number> {
  try {
    const raw = await readJsonInput(options, env.readStdin ?? readStreamText);
    const authoredBy = options.source ?? (typeof raw.authoredBy === "string" ? raw.authoredBy : undefined) ?? "cli";
    const parsed = CreateRoadmapDirect.safeParse({ ...raw, authoredBy });
    if (!parsed.success) {
      throw new ApiError(`Invalid roadmap payload:\n${formatIssues(parsed.error)}\nRun \`mivra schema roadmap\` to inspect the schema.`);
    }
    const { call, url } = await connect(env.dataDir);
    const created = CreatedRoadmapResponse.parse(
      await call("/roadmaps/direct", { method: "POST", body: JSON.stringify(parsed.data) }),
    );
    if (options.json) {
      io.out(JSON.stringify({ ...created, url }, null, 2));
      return 0;
    }
    io.out(`Created roadmap "${created.session.title}" (${created.roadmap.id}) with ${created.roadmap.nodes.length} nodes. Open ${url}`);
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

/** `mivra memory add --kind <kind> --text <text> [--concept <c>] [--replaces <id>] [--source <name>] [--json]` */
export async function addMemory(
  options: { kind: MemoryKind; text: string; concept?: string; replaces?: string; source?: string; json: boolean },
  env: AuthoringEnv,
  io: Io,
): Promise<number> {
  try {
    const payload = {
      kind: options.kind,
      text: options.text,
      ...(options.concept ? { concept: options.concept } : {}),
      ...(options.replaces ? { replaces: options.replaces } : {}),
      authoredBy: options.source ?? "cli",
    };
    const parsed = CreateMemoryInput.safeParse(payload);
    if (!parsed.success) {
      throw new ApiError(`Invalid memory:\n${formatIssues(parsed.error)}`);
    }
    const { call } = await connect(env.dataDir);
    const saved = MemoryView.parse(
      await call("/memories", { method: "POST", body: JSON.stringify(parsed.data) }),
    );
    if (options.json) {
      io.out(JSON.stringify(saved, null, 2));
      return 0;
    }
    io.out(`Saved ${saved.kind} memory (${saved.id}): ${saved.text}`);
    return 0;
  } catch (error) {
    return report(error, io);
  }
}
