import { MAX_PREREQUISITE_RECOMMENDATIONS, type PrerequisiteRecommendation, type PrerequisiteStatus } from "@mivra/protocol";
import type { KnowledgeStore } from "../store/knowledge-store.js";
import type { EvidenceRow } from "../store/session-store.js";
import { conceptKey } from "./learner-context.js";
import { masteryRecord } from "./mastery.js";

/**
 * Prerequisite-aware "what next" (Phase 3C): for each concept the learner is weak on (a mastery focus area: the
 * latest scored answer was wrong, or most were), the prerequisites the concept graph puts before it that are weak too:
 * a focus area, "Not sure", or never answered. Drilling those first is the recommendation.
 *
 * Read from graded attempts (through mastery) and the concept graph on every request, never stored (ADR-009). Flashcard
 * self-ratings aren't evidence and never reach here.
 */

/** Most weak concepts whose prerequisites are looked up. */
const MAX_TARGETS = 50;
/** Most graph edges read around them. */
const MAX_EDGES = 400;

const STATUS_RANK: Record<PrerequisiteStatus, number> = { focus: 0, unsure: 1, not_started: 2 };

export function prerequisiteRecommendations(
  rows: EvidenceRow[],
  knowledge: Pick<KnowledgeStore, "conceptNeighborhood">,
  now: Date,
  limit = MAX_PREREQUISITE_RECOMMENDATIONS,
): PrerequisiteRecommendation[] {
  const record = masteryRecord(rows, { now });
  if (record.focus.length === 0) return [];
  const statusOf = new Map<string, { concept: string; status: PrerequisiteStatus | "other" }>();
  for (const c of record.focus) statusOf.set(conceptKey(c.concept), { concept: c.concept, status: "focus" });
  for (const c of record.unsure) statusOf.set(conceptKey(c.concept), { concept: c.concept, status: "unsure" });
  for (const c of [...record.strengths, ...record.practicing]) statusOf.set(conceptKey(c.concept), { concept: c.concept, status: "other" });

  // Mastery lists focus areas newest first; that order ranks the recommendations too.
  const targets = record.focus.slice(0, MAX_TARGETS);
  const targetRank = new Map(targets.map((c, i) => [conceptKey(c.concept), i]));
  const found = new Map<string, PrerequisiteRecommendation & { rank: number }>();
  for (const edge of knowledge.conceptNeighborhood(targets.map((c) => c.concept), MAX_EDGES)) {
    if (edge.kind !== "prerequisite") continue;
    const targetKey = conceptKey(edge.to);
    const rank = targetRank.get(targetKey);
    if (rank === undefined) continue;
    const prerequisiteKey = conceptKey(edge.from);
    if (!prerequisiteKey || prerequisiteKey === targetKey) continue;
    const known = statusOf.get(prerequisiteKey);
    const prerequisiteStatus: PrerequisiteStatus | "other" = known?.status ?? "not_started";
    if (prerequisiteStatus === "other") continue;
    const id = `${prerequisiteKey}\u0000${targetKey}`;
    if (found.has(id)) continue;
    found.set(id, { concept: targets[rank]!.concept, prerequisite: known?.concept ?? edge.from, prerequisiteStatus, rank });
  }
  return [...found.values()]
    .sort((a, b) => a.rank - b.rank || STATUS_RANK[a.prerequisiteStatus] - STATUS_RANK[b.prerequisiteStatus] || conceptKey(a.prerequisite).localeCompare(conceptKey(b.prerequisite)))
    .slice(0, limit)
    .map(({ concept, prerequisite, prerequisiteStatus }) => ({ concept, prerequisite, prerequisiteStatus }));
}
