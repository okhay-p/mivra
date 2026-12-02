import type { AnyCase, BenchmarkCase } from "../types.js";
import { contractCases } from "./contract.js";
import { courseCases } from "./courses.js";
import { groundingCases } from "./grounding.js";
import { memoryCases } from "./memory.js";
import { pedagogyCases } from "./pedagogy.js";
import { tier2Cases } from "./tier2.js";

/** The Tier 1 cases (one learner turn each), grouped by pillar. */
export const tier1Cases: BenchmarkCase[] = [...contractCases, ...pedagogyCases, ...memoryCases, ...groundingCases, ...courseCases];

export { tier2Cases };

/** Every checked-in case. */
export const allCases: AnyCase[] = [...tier1Cases, ...tier2Cases];

/** The cases of a tier (or all of them), optionally only those whose id starts with one of `filters`. */
export function selectCases(tier: number | "all", filters: string[] = []): AnyCase[] {
  return allCases.filter((c) => (tier === "all" || c.tier === tier) && (filters.length === 0 || filters.some((f) => c.id.startsWith(f))));
}
