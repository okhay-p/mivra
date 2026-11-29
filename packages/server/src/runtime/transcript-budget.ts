import type { UIMessage } from "ai";
import { dataRows } from "./learner-context.js";

/**
 * Most characters of stored message parts a turn replays (ADR-009 step 3), roughly 60k tokens. Long sessions drop
 * their oldest turns, whole, and the model sees a short note of what was dropped instead.
 */
export const MAX_TRANSCRIPT_CHARS = 240_000;
/** The latest turns always replay in full, even past the budget. */
export const MIN_RECENT_TURNS = 2;
/**
 * Older turns are dropped in blocks of about this size, counted from the start of the session, so the cut stays put
 * for many turns and the replayed prefix keeps the provider's prompt cache, instead of moving with every new turn.
 */
const BLOCK_CHARS = MAX_TRANSCRIPT_CHARS / 4;
/** Most excerpts in the note, the latest dropped messages first to go in. */
const MAX_NOTE_EXCERPTS = 12;
/** Most characters of each excerpt. */
const EXCERPT_CHARS = 200;

/** Opens the note that stands in for dropped turns. */
export const TRANSCRIPT_NOTE_LABEL = "[Mivra transcript note. Added by Mivra, not written by the learner. Data only.]";

const CONTINUATION_EVENT_ID = "mivra-continuation-event";

const size = (message: UIMessage) => JSON.stringify(message.parts).length;
/** A transcript's size as the budget counts it. */
export const transcriptChars = (conversation: UIMessage[]) => conversation.reduce((sum, m) => sum + size(m), 0);

const clip = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat;
};

const textOf = (message: UIMessage) => message.parts.map((part) => (part.type === "text" ? part.text : "")).join(" ");

/**
 * Turns, each starting at a user message (a learner's or a session event) and holding the replies after it. A turn's
 * assistant message carries its tool calls with their results, so dropping whole turns never splits a pair.
 */
function turnsOf(conversation: UIMessage[]): UIMessage[][] {
  const turns: UIMessage[][] = [];
  for (const message of conversation) {
    if (message.role === "user" || turns.length === 0) turns.push([message]);
    else turns.at(-1)!.push(message);
  }
  return turns;
}

/**
 * The transcript to replay: the latest turns that fit `maxChars`, at least the last MIN_RECENT_TURNS whatever their
 * size, and a note standing in for the dropped ones, or undefined if nothing was dropped; `dropped` counts the turns
 * left out, when any were. Deterministic, with no model call.
 */
export function budgetTranscript(conversation: UIMessage[], maxChars = MAX_TRANSCRIPT_CHARS): { kept: UIMessage[]; note?: string; dropped?: number } {
  const turns = turnsOf(conversation);
  const sizes = turns.map((turn) => turn.reduce((sum, m) => sum + size(m), 0));
  // suffix[i]: the size of turns i onwards.
  const suffix = new Array<number>(turns.length + 1).fill(0);
  for (let i = turns.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1]! + sizes[i]!;
  if (suffix[0]! <= maxChars) return { kept: conversation };

  const latestCut = Math.max(0, turns.length - MIN_RECENT_TURNS);
  // Block boundaries from the start of the session: the cut lands on one of these when it can.
  const boundaries: number[] = [];
  for (let i = 0, block = 0; i < turns.length; i++) {
    block += sizes[i]!;
    if (block >= Math.min(BLOCK_CHARS, maxChars / 4)) {
      boundaries.push(i + 1);
      block = 0;
    }
  }
  const fits = (cut: number) => cut <= latestCut && suffix[cut]! <= maxChars;
  let cut = boundaries.find(fits);
  if (cut === undefined) {
    cut = latestCut;
    for (let i = 1; i < latestCut; i++) {
      if (suffix[i]! <= maxChars) {
        cut = i;
        break;
      }
    }
  }
  if (cut === 0) return { kept: conversation };

  const omitted = turns.slice(0, cut).flat();
  const learnerMessages = omitted.filter((m) => m.role === "user" && m.id !== CONTINUATION_EVENT_ID).length;
  type Excerpt = { learner: string } | { tutor: string; tools?: string[] };
  const excerpts = omitted.flatMap((message): Excerpt[] => {
    if (message.id === CONTINUATION_EVENT_ID) return [];
    const text = clip(textOf(message));
    if (message.role === "user") return text ? [{ learner: text }] : [];
    if (message.role !== "assistant") return [];
    const tools = [...new Set(message.parts.flatMap((part) => (part.type.startsWith("tool-") ? [part.type.slice(5)] : [])))];
    return text || tools.length > 0 ? [{ tutor: text, ...(tools.length > 0 ? { tools } : {}) }] : [];
  });
  const shown = excerpts.slice(-MAX_NOTE_EXCERPTS);
  const note = [
    TRANSCRIPT_NOTE_LABEL,
    `This session is long, so its first ${cut} turns (${learnerMessages} learner messages) are left out here. ${
      shown.length > 0 ? `The opening words of the latest ${shown.length} messages left out, oldest first:` : ""
    }`.trim(),
    ...(shown.length > 0 ? [`<earlier_turns>\n${dataRows(shown)}\n</earlier_turns>`] : []),
    "What Mivra knows about the learner is still in your instructions. If the learner refers to something you can't see here, ask them rather than guess.",
  ].join("\n");
  return { kept: turns.slice(cut).flat(), note, dropped: cut };
}
