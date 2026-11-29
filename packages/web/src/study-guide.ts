import type { MasteryRecord } from "@mivra/protocol";

/** Most focus areas a study-guide request names. */
export const MAX_GUIDE_FOCUS = 6;
const MAX_NAME_CHARS = 80;

const clip = (name: string) => {
  const collapsed = name.replace(/\s+/g, " ").trim();
  return collapsed.length > MAX_NAME_CHARS ? `${collapsed.slice(0, MAX_NAME_CHARS - 1)}…` : collapsed;
};

/**
 * The learner's message asking the course tutor for a study guide (Phase 3C). The tutor already sees the course's
 * syllabus, the learner's record and the course's attached sources; the message names the focus areas so the guide
 * leans on them. Focus areas come from graded attempts (the course's mastery record), never self-ratings.
 */
export function studyGuidePrompt(mastery?: Pick<MasteryRecord, "focus" | "unsure">): string {
  const names = [...(mastery?.focus ?? []), ...(mastery?.unsure ?? [])].map((c) => clip(c.concept)).filter(Boolean);
  const focus = [...new Set(names)].slice(0, MAX_GUIDE_FOCUS);
  const lean = focus.length > 0 ? `Give extra space to what I've found hard: ${focus.join(", ")}.` : "Give extra space to anything my answers so far show I find hard.";
  return [
    "Write me a concise study guide for this course in Markdown.",
    "Follow the syllabus in order: for each topic, the key ideas, short definitions, one small example where it helps, and a common mistake to avoid.",
    "Ground it in the syllabus and the course's attached sources, and name the source a point comes from.",
    lean,
    "End with a short checklist of what to be able to do.",
  ].join(" ");
}
