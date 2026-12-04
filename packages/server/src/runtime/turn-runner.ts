import { randomUUID } from "node:crypto";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  validateUIMessages,
  wrapLanguageModel,
  type LanguageModelMiddleware,
  type LanguageModel,
  type ModelMessage,
  type ProviderMetadata,
  type UIMessage,
  type UIMessageChunk,
  type UIMessageStreamOutcome,
} from "ai";
import type { KnowledgeStore } from "../store/knowledge-store.js";
import type { LessonStore } from "../store/lesson-store.js";
import type { NoteStore } from "../store/note-store.js";
import type { RoadmapStore } from "../store/roadmap-store.js";
import { callOptionsFor, type ModelSelection } from "../model.js";
import type { ModelSettings } from "../models/selection.js";
import type { UsageTracker } from "../usage/tracker.js";
import { Conflict, type ReplyMetadata, type RunStatus, type SessionStore } from "../store/session-store.js";
import { redactForClient, withAttemptResults } from "./artifacts.js";
import type { CapabilityRegistry } from "./capabilities.js";
import { createContinuationStream } from "./continuation-stream.js";
import { MAX_PLACEMENT_QUESTIONS, courseContext, rememberNudge } from "./course-context.js";
import { courseSummaries } from "./course-summaries.js";
import { citationStreamFilter, verifyReplyCitations } from "../citations/citations.js";
import { documentContext, latestLearnerText, withDocumentExcerpts } from "./document-context.js";
import { errorText, publicErrorText } from "./errors.js";
import { MAX_CONCEPTS, MAX_CONCEPT_EDGES, MAX_COURSES, MAX_EVIDENCE, MAX_IMPORTED_MEMORIES, MAX_MEMORIES, CONCEPT_GRAPH_RULES, conceptGraphContext, deriveConceptState, learnerContext } from "./learner-context.js";
import { matchConceptKeysInText, noteContext } from "./note-context.js";
import { reviewContext } from "./review-queue.js";
import { roadmapContext } from "./roadmap-context.js";
import { budgetTranscript, transcriptChars } from "./transcript-budget.js";

// The UI treats a dollar as ordinary text when it can't be maths ("costs $5 and $10"), so \\$ is only needed for a rare ambiguous case.
/** How replies and artifact fields render; shared with lesson generation. */
export const RENDERING_RULES = "Your replies render as markdown with LaTeX: $...$ for inline maths and $$...$$ for display maths, with no spaces just inside the single dollars. Text in artifacts renders $...$ maths but no markdown and no $$...$$, so write everything else in it as plain text; wrap all mathematical symbols in math-enabled artifact fields, including titles and explanations, in $...$ (e.g. $v_0$, never bare v_0). For a large formula, put \\displaystyle INSIDE the dollars, e.g. $\\displaystyle\\sum_{i=1}^{n} i$. In both, write a literal dollar sign as \\$. These artifact fields are plain text with no maths at all: concept names, a trace's values, pointer names, range labels and variables, a graph's variables, and a code walkthrough's step labels. Code in a trace or walkthrough, and a walkthrough's variables and output, are shown exactly as written, never as markdown, maths, HTML or runnable code: write them literally, with a plain $ for a dollar sign.";
export const INSTRUCTIONS = [
  "You are Mivra, a patient tutor. Explain concepts step by step, check the learner's understanding, and adapt to what they already know.",
  "You have tools that show the learner interactive artifacts inline in the chat. Refer to them as inline cards, not as a panel. After teaching an idea, use ask_multiple_choice to check understanding, or ask_code_exercise when the learner should practise writing a little JavaScript or Python. Use show_algorithm_trace to watch an algorithm's state change over a sequence, show_code_walkthrough to step through code that isn't about a sequence (a plain function, a React render and its updates), show_graph for graphs, trees, component hierarchies and algorithms that move over them, show_composition for where things are and how they move between containers (names sharing one object, values passing through pipeline stages, tasks moving between a queue and a stack), show_set_diagram for operations on up to 3 sets, show_table for truth tables, relation matrices and other tabular working, show_worked_steps for proofs, induction and combinatorics working, and show_flashcards for a short deck of flip cards to drill facts and terms (the learner rates their own recall, which only schedules the cards and never counts as a check).",
  "When you ask a check, don't reveal or hint at the answer in your reply; the learner answers in the UI. Once the reply finishes and all its checks are answered, Mivra invokes you automatically with the graded tool results. Briefly acknowledge the result and carry the lesson forward; do not repeat the explanation already shown on the graded card.",
  "Code prediction is the one exception to teaching before you check, and only when predicting will help; most teaching needn't start with one. Show a short snippet in a fenced code block, then ask one ask_multiple_choice check on what it returns, prints or displays, and end the reply there: don't explain the answer, show a walkthrough or trace of the snippet, or give its output. The answer, explanation and option feedback go only in the check's own fields. When the graded result comes back, acknowledge it briefly, then explain the same snippet with show_code_walkthrough (or show_algorithm_trace if it moves over a sequence) rather than repeating the card's explanation or asking the same check again. Keep the walkthrough's code the same as the snippet; if you must correct the snippet, say what you changed and why.",
  "Memory: Mivra remembers the learner across sessions only through what you save with remember, so save as you go rather than leaving it for later. Save a memory when the learner states a goal, deadline or exam; when they say how they like to learn (pace, more examples, less notation); when they get the same concept wrong more than once (a misconception, named by the check's concept so it links to the wrong answer); and when a lesson or course ends with a takeaway worth keeping. Keep each to one sentence about the learner. Don't save what Mivra already knows (their record, memories and courses), small talk, or anything that gives away an unanswered check; to correct or update a memory, pass its id as replaces. When you teach or connect two important concepts (a prerequisite or a close relation), you may record that link with link_concepts, reusing existing concept names when one fits.",
  RENDERING_RULES,
].join("\n\n");


/** Upper bound on model steps per turn (a step ends at each round of tool calls). */
const MAX_STEPS = 5;
/**
 * A placement interview may ask every question in its own step, then the optional free-text one (#75) and
 * its text, so it gets room for all of them.
 */
const INTERVIEW_MAX_STEPS = MAX_PLACEMENT_QUESTIONS + 3;

// Stored JSON can carry private metadata on a step boundary. Client presentation rebuilds
// step-start from its type alone; the live stream never receives these durable-only fields.
type PrivateStepStart = Extract<UIMessage["parts"][number], { type: "step-start" }> & {
  providerMetadata?: ProviderMetadata;
};

/** A part without the provider details attached to it, for a model that didn't produce them. */
function withoutProviderDetails(part: UIMessage["parts"][number]): UIMessage["parts"][number] {
  const { providerMetadata: _, callProviderMetadata: __, resultProviderMetadata: ___, ...rest } =
    part as { providerMetadata?: unknown; callProviderMetadata?: unknown; resultProviderMetadata?: unknown };
  return rest as UIMessage["parts"][number];
}

/**
 * Restore each step's message-level options, including reasoning with no text part. Provider details
 * (reasoning signatures, encrypted reasoning) go back only to the model that wrote the reply (ADR-012):
 * another model can't read them and some providers reject them. Such a reply replays as text and tool calls.
 */
export async function replayMessages(conversation: UIMessage[], model?: string, endpoint?: string): Promise<ModelMessage[]> {
  const result: ModelMessage[] = [];
  for (const message of conversation) {
    if (message.role !== "assistant") {
      result.push(...await convertToModelMessages([message]));
      continue;
    }
    const metadata = message.metadata as ReplyMetadata | undefined;
    // A custom provider's model id stays the same when its endpoint changes, so the endpoint must match too.
    if (model !== undefined && (metadata?.model !== model || metadata?.endpoint !== endpoint)) {
      const parts = message.parts.filter((part) => part.type !== "reasoning").map(withoutProviderDetails);
      result.push(...await convertToModelMessages([{ ...message, parts }]));
      continue;
    }
    let parts: UIMessage["parts"] = [];
    let providerMetadata: PrivateStepStart["providerMetadata"];
    const flush = async () => {
      const converted = await convertToModelMessages([{ ...message, parts }]);
      result.push(...converted.map((modelMessage) => modelMessage.role === "assistant" && providerMetadata
        ? { ...modelMessage, providerOptions: providerMetadata }
        : modelMessage));
      parts = [];
    };
    for (const part of message.parts) {
      if (part.type === "step-start") {
        await flush();
        providerMetadata = (part as PrivateStepStart).providerMetadata;
      } else if (part.type !== "reasoning" || (part.providerMetadata && Object.keys(part.providerMetadata).length > 0)) {
        // Plain reasoning costs context and some providers reject unsigned replay.
        parts.push(part);
      }
    }
    await flush();
  }
  return result;
}

/**
 * Decides what the model sees for a turn (ADR-007, ADR-009). `instructions` holds what Mivra knows about
 * the learner and is added to the tutor's own, so it isn't mistaken for something the learner said.
 * `messages` is only what this turn's model call sees: it can hold context nobody stores or shows.
 * A custom assembler replaces all of this, so including the learner's record is up to it.
 */
export type AssembleContext = (
  conversation: UIMessage[],
  context: { sessionId: string; lessonId?: string; selection: ModelSelection },
) => Promise<{
  messages: ModelMessage[];
  instructions?: string;
  /** Refs of the passages `messages` shows the model (see citations.ts). The reply may cite only these; without it, none. */
  citable?: string[];
}>;

/** Where a turn's context is read from: the stores the default context draws on. */
export interface TurnContextSources {
  store: SessionStore;
  registry: CapabilityRegistry;
  lessons?: LessonStore;
  roadmaps?: RoadmapStore;
  notes?: NoteStore;
  knowledge?: KnowledgeStore;
}

/**
 * One turn's context as the default assembler built it, section by section, so the context replay eval
 * (`src/evals/context-replay.ts`) measures the exact production path rather than a copy of it.
 */
export interface AssembledTurnContext {
  messages: ModelMessage[];
  /** Mivra's part of the instructions, added after INSTRUCTIONS; see `systemInstructions`. */
  instructions: string;
  sections: {
    /** The learner's record across sessions: evidence, memories, imports, other courses. */
    learnerContext?: string;
    courseContext?: string;
    roadmapContext?: string;
    /** The concept-graph data message beside the latest learner message. */
    conceptGraph?: string;
    noteExcerpts?: string;
    documentExcerpts?: string;
    /** The note standing in for dropped turns. */
    transcriptNote?: string;
    /** The replayed turns, as the model sees them, before any data message is added. */
    transcript: ModelMessage[];
  };
  /**
   * What the transcript budget (ADR-009) did: turns in the conversation, how many of the oldest it dropped, and the
   * size of what it kept, measured as the budget measures it.
   */
  transcript: { turns: number; droppedTurns: number; keptChars: number };
  retrieval: { noteIds: string[]; conceptEdges: number };
  /** Refs of the passages the excerpts show the model: the only ones the reply may cite (citations.ts). */
  citable: string[];
}

/** The full instructions a turn sends: the tutor's own, then what Mivra assembled for it. */
export const systemInstructions = (assembled: string | undefined) => (assembled ? `${INSTRUCTIONS}\n\n${assembled}` : INSTRUCTIONS);

/**
 * The transcript, within a budget (older turns give way to a short note), plus the learner's record across sessions,
 * their imported notes and the session's documents. What changes with the learner's latest message (note and document
 * excerpts, the concept graph near it) goes in data messages just before that message, so the instructions stay the
 * same from turn to turn and the provider can cache them with the transcript.
 */
export async function assembleTurnContext(
  { store, registry, lessons, roadmaps, notes, knowledge }: TurnContextSources,
  conversation: UIMessage[],
  { sessionId, lessonId, selection }: { sessionId: string; lessonId?: string; selection: ModelSelection },
): Promise<AssembledTurnContext> {
  const learnerText = latestLearnerText(conversation.filter((m) => m.id !== CONTINUATION_EVENT_ID));
  const documents = documentContext(store, sessionId, learnerText);
  const imported = notes && noteContext(notes, learnerText, knowledge);
  const evidence = store.listRecentEvidence(MAX_EVIDENCE);
  let conceptEdges: ReturnType<KnowledgeStore["conceptNeighborhood"]> = [];
  if (knowledge) {
    const course = store.findCourseBySession(sessionId);
    const roadmap = roadmaps?.findRoadmapBySession(sessionId);
    const courseSeeds: string[] = [];
    const textsToMatch: string[] = [learnerText];
    if (course) {
      courseSeeds.push(course.goal);
      textsToMatch.push(course.goal);
      if (course.roadmapNodeId && roadmaps) {
        const node = roadmaps.findNode(course.roadmapNodeId);
        if (node) {
          courseSeeds.push(node.title, ...node.conceptKeys);
          textsToMatch.push(node.title);
        }
      }
      const syllabus = store.latestSyllabus(course.id);
      const openLesson = lessons && lessonId ? lessons.findLesson(lessonId) : undefined;
      if (openLesson) {
        const topic = syllabus?.topics.find((t) => t.id === openLesson.topicId);
        if (topic) {
          courseSeeds.push(topic.title, ...topic.concepts);
          textsToMatch.push(topic.title);
        } else {
          courseSeeds.push(openLesson.topicTitle);
          textsToMatch.push(openLesson.topicTitle);
        }
      } else if (syllabus) {
        for (const topic of syllabus.topics) {
          courseSeeds.push(topic.title, ...topic.concepts);
          textsToMatch.push(topic.title);
        }
      }
    } else if (roadmap && roadmaps) {
      courseSeeds.push(roadmap.goal);
      textsToMatch.push(roadmap.goal);
      if (roadmap.activeVersion > 0) {
        for (const node of roadmaps.listNodes(roadmap.id, roadmap.activeVersion)) {
          courseSeeds.push(node.title, ...node.conceptKeys);
          textsToMatch.push(node.title);
        }
      }
    }
    const noteConcepts = imported?.noteIds.length ? knowledge.conceptsForNotes(imported.noteIds).map((c) => c.key) : [];
    const textConcepts = matchConceptKeysInText(knowledge, ...textsToMatch);
    const practised = deriveConceptState(evidence).slice(0, MAX_CONCEPTS).map((c) => c.concept);
    conceptEdges = knowledge.conceptNeighborhood([...noteConcepts, ...textConcepts, ...practised, ...courseSeeds], MAX_CONCEPT_EDGES);
  }
  const transcript = budgetTranscript(conversation);
  const replayed = await replayMessages(transcript.kept, selection.model, selection.endpoint);
  const conceptGraph = conceptGraphContext(conceptEdges);
  const learner = learnerContext(
    evidence,
    store.listMemoriesForModel(registry.checkKinds(), MAX_MEMORIES),
    imported ? notes.listImports() : [],
    undefined,
    store.listImportedMemoriesForModel(MAX_IMPORTED_MEMORIES),
    // This session's own course is in its course context.
    lessons ? courseSummaries(store, lessons, { limit: MAX_COURSES, exceptSessionId: sessionId }) : [],
  );
  const course = courseContext(store, sessionId, { lessons, lessonId, registry, roadmaps });
  const roadmap = roadmapContext(store, roadmaps, sessionId, lessons);
  // Each goes just before the learner's latest message: the concept graph, then notes, then the session's documents.
  return {
    citable: [...(imported?.citable ?? []), ...(documents?.citable ?? [])],
    messages: withDocumentExcerpts(
      withDocumentExcerpts(
        withDocumentExcerpts(transcript.note ? [{ role: "user", content: transcript.note }, ...replayed] : replayed, conceptGraph),
        imported?.excerpts,
      ),
      documents?.excerpts,
    ),
    instructions: [
      learner,
      course,
      roadmap,
      reviewContext(store, sessionId),
      lessons && rememberNudge(store, lessons, sessionId),
      imported?.rules,
      documents?.rules,
      knowledge ? CONCEPT_GRAPH_RULES : undefined,
    ]
      .filter(Boolean)
      .join("\n\n"),
    sections: {
      learnerContext: learner || undefined,
      courseContext: course || undefined,
      roadmapContext: roadmap || undefined,
      conceptGraph,
      noteExcerpts: imported?.excerpts,
      documentExcerpts: documents?.excerpts,
      transcriptNote: transcript.note,
      transcript: replayed,
    },
    transcript: { turns: conversation.filter((m, i) => m.role === "user" || i === 0).length, droppedTurns: transcript.dropped ?? 0, keptChars: transcriptChars(transcript.kept) },
    retrieval: { noteIds: imported?.noteIds ?? [], conceptEdges: conceptEdges.length },
  };
}

const defaultAssembleContext =
  (sources: TurnContextSources): AssembleContext =>
  async (conversation, context) => {
    const { messages, instructions, citable } = await assembleTurnContext(sources, conversation, context);
    return { messages, instructions, citable };
  };

/**
 * The stored conversation as a turn's model sees it: graded check results filled in, and a model-only session event
 * between two automatic assistant replies, plus one closing the prompt of a continuation.
 */
export function modelConversation(conversation: UIMessage[], { store, registry }: Pick<TurnContextSources, "store" | "registry">, continuation: boolean): UIMessage[] {
  const gradedConversation = withAttemptResults(conversation, registry, store);
  // A model-only session event separates automatic assistant turns and closes the prompt.
  // It is never persisted or presented as a learner bubble. Tool call/result pairs remain intact.
  const context = gradedConversation.flatMap((m, index) =>
    m.role === "assistant" && gradedConversation[index - 1]?.role === "assistant" ? [continuationEvent(), m] : [m]);
  if (continuation) context.push(continuationEvent());
  return context;
}

export interface TurnRunnerDeps {
  store: SessionStore;
  registry: CapabilityRegistry;
  model: (selection: ModelSelection) => LanguageModel;
  /** The app-wide model selection (ADR-012). */
  models: Pick<ModelSettings, "forRun">;
  lessons?: LessonStore;
  /** Learning roadmaps (ADR-019), when available. */
  roadmaps?: RoadmapStore;
  /** The learner's imported notes (ADR-014), searched each turn by the default context. */
  notes?: NoteStore;
  /** The distilled concept graph (ADR-014), queried each turn by the default context. */
  knowledge?: KnowledgeStore;
  assembleContext?: AssembleContext;
  /** Records each model call's token usage (issue #70). */
  usage?: Pick<UsageTracker, "middleware">;
}

/** Why a turn couldn't start. The HTTP layer maps these to status codes. */
export type TurnError =
  | { kind: "not_found"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "conflict"; message: string }
  | { kind: "unavailable"; message: string };

export type StartTurnResult = { ok: true; response: Response } | { ok: false; error: TurnError };

export interface StartTurnInput {
  sessionId: string;
  /** The new user message, unvalidated. */
  message: unknown;
  /** Documents ready when Send was pressed; omitted by older clients. */
  documentIds?: string[];
  /** The lesson open in a course session when Send was pressed. Ignored unless it belongs to the session's course. */
  lessonId?: string;
  /** Internal server trigger, never a learner message. */
  continuation?: boolean;
  /** Aborts the model call, e.g. when the client disconnects. */
  abortSignal?: AbortSignal;
}

function runStatusFor(outcome: UIMessageStreamOutcome): RunStatus {
  if (outcome.status === "completed") return "completed";
  if (outcome.status === "failed") return "failed";
  return "cancelled";
}

/**
 * Providers can error their transport stream instead of emitting an SDK error part. Normalize at
 * the model boundary, on every step: otherwise the error escapes the UI stream and reaches Hono's
 * response writer. An error part uses the SDK's normal onError/onEnd path and closes SSE cleanly.
 */
export const containStreamErrors: LanguageModelMiddleware = {
  wrapStream: async ({ doStream, params }) => {
    params.abortSignal?.throwIfAborted();
    const result = await doStream();
    const reader = result.stream.getReader();
    let cancelled = false;
    return {
      ...result,
      stream: new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (cancelled) return;
            if (done) {
              reader.releaseLock();
              controller.close();
            } else controller.enqueue(value);
          } catch (error) {
            if (cancelled) return;
            reader.releaseLock();
            controller.enqueue({ type: "error", error });
            controller.close();
          }
        },
        async cancel(reason) {
          cancelled = true;
          try {
            await reader.cancel(reason);
          } finally {
            reader.releaseLock();
          }
        },
      }),
    };
  },
};

const CONTINUATION_EVENT_ID = "mivra-continuation-event";
const CONTINUATION_EVENT = "Mivra session event (not a learner message): all checks in the preceding reply have been answered. Respond briefly to their graded tool results and continue the lesson, without repeating the card explanation.";
function continuationEvent(): UIMessage {
  return { id: CONTINUATION_EVENT_ID, role: "user", parts: [{ type: "text", text: CONTINUATION_EVENT }] };
}

/**
 * Runs one chat turn: validate the learner's message, claim the session's run, assemble context,
 * stream the model's reply, and record how the run ended. Returns the reply as an AI SDK UI message
 * stream (SSE) response.
 */
export function createTurnRunner({ store, registry, model, models, lessons, roadmaps, notes, knowledge, usage, assembleContext = defaultAssembleContext({ store, registry, lessons, roadmaps, notes, knowledge }) }: TurnRunnerDeps) {
  type ActiveTurn = {
    controller: AbortController;
    stopId: string;
    continuation: boolean;
    broadcast: ReturnType<typeof createContinuationStream>;
  };
  const active = new Map<string, ActiveTurn>();
  // A Stop can overtake the chat POST. Remember its message id, with a fixed bound on stale ids.
  const stopped = new Set<string>();
  const runner = {
    async subscribeContinuation(sessionId: string) {
      const previous = store.latestRun(sessionId);
      const failure: Record<string, string> = previous?.continuationOf && previous.status === "failed"
        ? { "x-mivra-continuation-error": "The model request failed." } : {};
      // Session load/focus/visibility triggers recovery; the store enforces its durable budget
      // and cooldown atomically with the claim. No retry loop runs in the background.
      if (!active.has(sessionId) && previous?.continuationOf && previous.status === "failed") {
        await runner.continueAfterAnswer(sessionId);
      }
      const run = active.get(sessionId);
      if (!run?.continuation) {
        // A tab may have missed the entire run while hidden, including a failure before streaming.
        const latest = store.latestRun(sessionId);
        return new Response(null, {
          status: 204,
          headers: latest?.continuationOf && latest.status === "failed"
            ? { "x-mivra-continuation-error": "The model request failed." }
            : failure,
        });
      }
      return createUIMessageStreamResponse({ stream: run.broadcast.subscribe(), headers: {
        ...failure, "x-mivra-continuation-stop-id": run.stopId,
      } });
    },
    async continueAfterAnswer(sessionId: string) {
      try {
        await runner.startTurn({ sessionId, continuation: true, message: undefined });
      } catch (error) {
        const run = store.latestRun(sessionId);
        if (run?.continuationOf && run.status === "running") {
          const turn = active.get(sessionId);
          active.delete(sessionId);
          if (turn?.continuation) {
            turn.broadcast.push({ type: "error", errorText: publicErrorText(error) });
            turn.broadcast.close();
          }
          store.finishRun(run.id, sessionId, "failed", undefined, errorText(error));
        }
      }
    },
    stopTurn(sessionId: string, messageId: string) {
      const turn = active.get(sessionId);
      if (turn?.stopId === messageId) return turn.controller.abort();
      if (!store.findSession(sessionId)) return;
      stopped.add(JSON.stringify([sessionId, messageId]));
      if (stopped.size > 256) stopped.delete(stopped.values().next().value!);
    },
    /** Stops whatever reply is running in the session, if any: used before the session is deleted. */
    stopSession(sessionId: string) {
      active.get(sessionId)?.controller.abort();
    },
    async startTurn({ sessionId, message: input, documentIds, lessonId: requestedLesson, abortSignal, continuation = false }: StartTurnInput): Promise<StartTurnResult> {
      const session = store.findSession(sessionId);
      if (!session) return { ok: false, error: { kind: "not_found", message: "Session not found" } };
      // A lesson only counts as context for its own course's session.
      const course = store.findCourseBySession(sessionId);
      const roadmap = roadmaps?.findRoadmapBySession(sessionId);
      const isInterviewing = course?.status === "interviewing" || roadmap?.activeVersion === 0;
      let lessonId = requestedLesson && course && lessons?.findLesson(requestedLesson)?.courseId === course.id ? requestedLesson : undefined;

      const readyDocumentIds = continuation ? [] : documentIds ?? store.listDocuments(sessionId).filter(d => d.messageId === null).map(d => d.id);

      let runId!: string;
      let message: UIMessage;
      // Read once: the whole run uses this model, even if the learner switches while it streams.
      const selection = models.forRun();
      if (continuation) {
        const claimed = store.startContinuation(sessionId, registry.checkKinds(), selection);
        if (!claimed) return { ok: false, error: { kind: "conflict", message: "No continuation is pending" } };
        runId = claimed.id;
        // Inherit the originating turn's open lesson so live continuation and replay assemble the same course context.
        if (!lessonId && claimed.lessonId && course && lessons?.findLesson(claimed.lessonId)?.courseId === course.id) {
          lessonId = claimed.lessonId;
        }
        message = { id: claimed.userMessageId, role: "user", parts: [] };
      } else try {
        [message] = (await validateUIMessages({ messages: [input] })) as [UIMessage];
      } catch (error) {
        return { ok: false, error: { kind: "invalid", message: error instanceof Error ? error.message : "Invalid message" } };
      }
      if (message.role !== "user") return { ok: false, error: { kind: "invalid", message: "Only user messages can be sent" } };

      let languageModel: LanguageModel;
      try {
        languageModel = model(selection);
      } catch (error) {
        if (continuation) store.finishRun(runId!, sessionId, "failed", undefined, errorText(error));
        return { ok: false, error: { kind: "unavailable", message: publicErrorText(error) } };
      }

      if (!continuation) try {
        runId = store.startRun(session, message, selection, lessonId);
      } catch (error) {
        if (error instanceof Conflict) return { ok: false, error: { kind: "conflict", message: error.message } };
        throw error;
      }

      const cancellation = new AbortController();
      // Automatic turns share the originating learner message in storage, but Stop must target
      // this run alone: a delayed Stop must never cancel the next automatically generated quiz.
      const stopId = continuation ? runId : message.id;
      const activeTurn: ActiveTurn = { controller: cancellation, stopId, continuation, broadcast: createContinuationStream() };
      active.set(sessionId, activeTurn);
      if (stopped.delete(JSON.stringify([sessionId, stopId]))) cancellation.abort();
      const signal = abortSignal ? AbortSignal.any([abortSignal, cancellation.signal]) : cancellation.signal;
      const cancelledBeforeStream = (): StartTurnResult => {
        active.delete(sessionId);
        activeTurn.broadcast.push({ type: "abort" });
        activeTurn.broadcast.close();
        store.finishRun(runId, sessionId, "cancelled");
        store.bindDocuments(sessionId, message.id, readyDocumentIds);
        return { ok: true, response: createUIMessageStreamResponse({
          stream: new ReadableStream<UIMessageChunk>({
            start(controller) { controller.enqueue({ type: "abort" }); controller.close(); },
          }),
        }) };
      };
      if (signal.aborted) return cancelledBeforeStream();

      // Load history after claiming the run, so it cannot change underneath this turn.
      const conversation = store.loadMessages(sessionId, true);
      let turnTools: ReturnType<CapabilityRegistry["toolsFor"]>;
      let assembled: Awaited<ReturnType<AssembleContext>>;
      try {
        // Plugin code runs here, so any failure must still release the run.
        turnTools = registry.toolsFor({ sessionId, runId, store, lessons, roadmaps, notes, knowledge, lessonId });
        assembled = await assembleContext(modelConversation(conversation, { store, registry }, continuation), { sessionId, lessonId, selection });
      } catch (error) {
        if (signal.aborted) return cancelledBeforeStream();
        active.delete(sessionId);
        store.finishRun(runId, sessionId, "failed", undefined, errorText(error));
        activeTurn.broadcast.push({ type: "error", errorText: "Couldn't start the reply." });
        activeTurn.broadcast.close();
        // Plugin or context code failed; its message isn't known to be safe to show.
        return { ok: false, error: { kind: "unavailable", message: "Couldn't start the reply." } };
      }

      if (signal.aborted) return cancelledBeforeStream();

      // A provider can report an error mid-stream and then close normally, which the SDK still calls
      // "completed". Remember the first error so such a run is recorded as failed.
      let streamError: unknown;
      const stepMetadata: PrivateStepStart["providerMetadata"][] = [];
      let hasReplyText = false;
      const emptyReplyError = new Error("The model ended the turn without reply text or an artifact.");
      const hasOutput = () => hasReplyText || turnTools.viewsByToolCall.size > 0;
      // Passage receipts: a reply may cite only what this turn's context showed the model.
      const citable = new Set(assembled.citable ?? []);
      // If the client disconnects or stops, abort the model call; the run is recorded as cancelled.
      const result = streamText({
        model: typeof languageModel === "string" ? languageModel : wrapLanguageModel({
          model: languageModel,
          // Usage sits inside, next to the provider, so it sees errors before they become error parts.
          middleware: [containStreamErrors, ...(usage ? [usage.middleware({ kind: continuation ? "continuation" : "chat", selection, sessionId, runId })] : [])],
        }),
        instructions: systemInstructions(assembled.instructions),
        messages: assembled.messages,
        tools: turnTools.tools,
        ...callOptionsFor(selection),
        stopWhen: stepCountIs(isInterviewing ? INTERVIEW_MAX_STEPS : MAX_STEPS),
        abortSignal: signal,
        onStepEnd: ({ providerMetadata }) => { stepMetadata.push(providerMetadata); },
        onChunk: ({ chunk }) => {
          if (chunk.type === "text-delta" && chunk.text.trim()) hasReplyText = true;
        },
        onError: ({ error }) => {
          streamError ??= error;
        },
      });

      // onEnd sees the raw reply (with artifact tool calls), which is what gets stored; the client
      // gets the redacted stream.
      const stream = result.toUIMessageStream({
        // Only reasoning text survives client redaction; provider details stay server-side.
        sendReasoning: true,
        sendSources: false,
        originalMessages: continuation ? [] : conversation,
        generateMessageId: randomUUID,
        // The UI labels the reply with its model; redaction passes only this.
        messageMetadata: ({ part }) => (part.type === "start" ? { model: selection.model } : undefined),
        onEnd: ({ responseMessage, outcome }) => {
          active.delete(sessionId);
          if (outcome.status === "completed" && !hasOutput()) streamError ??= emptyReplyError;
          if (streamError !== undefined && outcome.status === "completed") {
            return store.finishRun(runId, sessionId, "failed", undefined, errorText(streamError));
          }
          const status = runStatusFor(outcome);
          const error = outcome.status === "failed" ? errorText(outcome.error ?? streamError) : undefined;
          let step = 0;
          const verified = verifyReplyCitations(responseMessage, citable);
          const reply = { ...verified, parts: verified.parts
            .map((part) => part.type === "step-start" ? { ...part, providerMetadata: stepMetadata[step++] } : part)
            .filter((part) => registry.keepsInTranscript(part.type)) };
          store.finishRun(runId, sessionId, status, reply, error);
        },
        // Only known-safe errors reach the learner (e.g. a missing API key); detail stays in runs.error.
        onError: publicErrorText,
      });
      let finishChunk: UIMessageChunk | undefined;
      const clientStream = redactForClient(stream, turnTools.viewsByToolCall).pipeThrough(citationStreamFilter(citable)).pipeThrough(
        new TransformStream<UIMessageChunk, UIMessageChunk>({
          transform(chunk, controller) {
            if (chunk.type === "finish") finishChunk = chunk;
            else controller.enqueue(chunk);
          },
          flush(controller) {
            // Wait for onEnd to classify a bounded repair loop with no learner-visible output.
            if (streamError === emptyReplyError) {
              controller.enqueue({ type: "error", errorText: publicErrorText(emptyReplyError) });
            }
            if (finishChunk) controller.enqueue(finishChunk);
          },
        }),
      );
      // All rejection paths are above: a successful response accepts this user message.
      store.bindDocuments(sessionId, message.id, readyDocumentIds);
      if (continuation) {
        // This pump owns the provider stream. Cancelling a subscriber only detaches that tab.
        void (async () => {
          try {
            for await (const chunk of clientStream) {
              activeTurn.broadcast.push(chunk);
            }
          } catch (error) {
            if (store.latestRun(sessionId)?.id === runId && store.latestRun(sessionId)?.status === "running") {
              active.delete(sessionId);
              store.finishRun(runId, sessionId, "failed", undefined, errorText(error));
            }
            activeTurn.broadcast.push({ type: "error", errorText: publicErrorText(error) });
          } finally {
            activeTurn.broadcast.close();
          }
        })();
        return { ok: true, response: new Response(null, { status: 204 }) };
      }
      const response = createUIMessageStreamResponse({ stream: clientStream });
      return { ok: true, response };
    },
  };
  return runner;
}

export type TurnRunner = ReturnType<typeof createTurnRunner>;
