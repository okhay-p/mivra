import type { BenchmarkCase } from "../types.js";
import { contractCases } from "./contract.js";
import { courseCases } from "./courses.js";
import { groundingCases } from "./grounding.js";
import { memoryCases } from "./memory.js";
import { pedagogyCases } from "./pedagogy.js";

/** Every checked-in case, grouped by pillar. */
export const allCases: BenchmarkCase[] = [...contractCases, ...pedagogyCases, ...memoryCases, ...groundingCases, ...courseCases];

/** The cases of a tier, optionally only those whose id starts with one of `filters`. */
export function selectCases(tier: number, filters: string[] = []): BenchmarkCase[] {
  return allCases.filter((c) => c.tier === tier && (filters.length === 0 || filters.some((f) => c.id.startsWith(f))));
}
