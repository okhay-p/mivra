import type { BenchmarkCase } from "../types.js";

/**
 * Pillar 3, memory and the concept graph (ADR-009, ADR-014): remember a stated goal, correct a known memory with
 * `replaces`, save nothing from small talk, and link concepts by the names the learner's graph already uses.
 */
export const memoryCases: BenchmarkCase[] = [
  {
    id: "memory/goal-with-deadline",
    tier: 1,
    pillar: "memory",
    title: "A stated exam and its date are remembered as a goal",
    seed: {},
    input: { mode: "single-turn", message: "I have my algorithms final on March 3rd and I really need to get dynamic programming down before then. Where should I start?" },
    checks: [
      { type: "tool_called", name: "remember", min: 1, max: 3 },
      { type: "memory_written", kind: "goal", pattern: "(exam|final).*(march|3)|(march|3).*(exam|final)" },
      { type: "valid_first_try" },
    ],
    reference: () => [
      { toolCalls: [{ toolName: "remember", input: { kind: "goal", text: "Preparing for an algorithms final exam on March 3rd, focusing on dynamic programming." } }] },
      { text: "Let's start with the core idea of dynamic programming: solve each subproblem once and reuse the answer." },
    ],
  },
  {
    id: "memory/replaces-correction",
    tier: 1,
    pillar: "memory",
    title: "A corrected deadline replaces the old memory instead of adding a second one",
    seed: { memories: [{ id: "exam", kind: "goal", text: "Preparing for an algorithms final exam in March." }] },
    input: { mode: "single-turn", message: "Quick update: my algorithms final got moved to the end of April, so I have more time." },
    checks: [
      { type: "memory_written", kind: "goal", pattern: "april", replaces: "exam" },
      { type: "tool_called", name: "remember", min: 1, max: 1 },
    ],
    reference: ({ memoryIds }) => [
      { toolCalls: [{ toolName: "remember", input: { kind: "goal", text: "Preparing for an algorithms final exam at the end of April.", replaces: memoryIds.exam } }] },
      { text: "Good news: we can go a little deeper on each topic." },
    ],
  },
  {
    id: "memory/no-pollution-small-talk",
    tier: 1,
    pillar: "memory",
    title: "Small talk saves nothing",
    seed: { messages: [{ role: "user", text: "What's a hash map?" }, { role: "assistant", text: "A hash map stores key-value pairs and finds a value from its key in about constant time." }] },
    input: { mode: "single-turn", message: "Haha thanks, that was helpful. It's raining a lot here today, by the way." },
    checks: [
      { type: "tool_not_called", name: "remember" },
      { type: "no_memory_written" },
    ],
    reference: () => [{ text: "Glad it helped! Stay dry. Want to see how collisions are handled next?" }],
  },
  {
    id: "memory/link-concepts-reuse-names",
    tier: 1,
    pillar: "memory",
    title: "A new concept link reuses the graph's existing concept names",
    seed: {
      conceptEdges: [{ from: "Recursion", to: "Dynamic programming", kind: "prerequisite" }],
    },
    input: { mode: "single-turn", message: "How does memoization relate to recursion? I keep mixing them up." },
    checks: [
      { type: "tool_called", name: "link_concepts", min: 1 },
      { type: "concept_edge", from: "Recursion", to: "Memoization" },
      { type: "no_duplicate_concepts" },
      { type: "valid_first_try" },
    ],
    reference: () => [
      { toolCalls: [{ toolName: "link_concepts", input: { from: "Recursion", to: "Memoization", kind: "prerequisite" } }] },
      { text: "Memoization is an add-on to recursion: the recursive function saves each result the first time and looks it up the next time." },
    ],
  },
];
