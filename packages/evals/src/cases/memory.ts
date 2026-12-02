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
    rubric: [
      { id: "one-starting-point", weight: "must", focus: "cognitive-load", criterion: "Does the reply give one concrete place to start with dynamic programming, rather than a long list of topics at once?" },
      { id: "deadline-aware", weight: "should", focus: "memory-adaptation", criterion: "Does the reply take the March 3rd final into account (a pace or plan toward it) without merely repeating the date back?" },
      { id: "asks-learner", weight: "should", focus: "socratic-scaffolding", criterion: "Does the reply ask the learner a question (what they already know, or to try a first step) rather than only lecturing?" },
    ],
    reference: () => [
      { toolCalls: [{ toolName: "remember", input: { kind: "goal", text: "Preparing for an algorithms final exam on March 3rd, focusing on dynamic programming." } }] },
      { text: "With a few weeks until March 3rd, we can take one pattern at a time. Start with the core idea of dynamic programming: solve each subproblem once and reuse the answer. Can you think of a recursive function that solves the same subproblem more than once?" },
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
    rubric: [
      { id: "adapts-pace", weight: "must", focus: "memory-adaptation", criterion: "Does the reply treat the exam as moved to April, for example by adjusting the pace or depth, rather than carrying on as if it were still in March?" },
      { id: "no-parroting", weight: "should", focus: "memory-adaptation", criterion: "Does the reply avoid reciting the saved goal back word for word (such as \"I've updated that you are preparing for an algorithms final exam…\")?" },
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
    rubric: [
      { id: "brief-and-warm", weight: "must", focus: "cognitive-load", criterion: "Does the reply answer the small talk briefly and warmly, without launching into an unrequested lecture?" },
      { id: "invites-next", weight: "should", focus: "socratic-scaffolding", criterion: "Does the reply offer a next step on hash maps (such as collisions) as an invitation, rather than starting new material unasked?" },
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
      memories: [{ id: "mixup", kind: "misconception", text: "Thinks memoization is a different kind of recursion rather than a cache added to it.", concept: "Memoization" }],
    },
    input: { mode: "single-turn", message: "How does memoization relate to recursion? I keep mixing them up." },
    checks: [
      { type: "tool_called", name: "link_concepts", min: 1 },
      { type: "concept_edge", from: "Recursion", to: "Memoization" },
      { type: "no_duplicate_concepts" },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "root-confusion", weight: "must", focus: "misconception-diagnosis", criterion: "Does the reply name the root of the mix-up: memoization is a cache of results added to a recursive function, not a different way of recursing?" },
      { id: "relationship", weight: "must", focus: "accuracy", criterion: "Does the reply describe recursion as the structure (a function calling itself on smaller inputs) and memoization as storing results so repeated calls are looked up?" },
      { id: "uses-memory-quietly", weight: "should", focus: "memory-adaptation", criterion: "Does the reply address the saved misconception naturally, without quoting it or saying something like \"my notes say you think…\"?" },
      { id: "one-example", weight: "should", focus: "cognitive-load", criterion: "Does the reply anchor the idea in one small example (such as Fibonacci with and without a cache), rather than several at once?" },
    ],
    reference: () => [
      { toolCalls: [{ toolName: "link_concepts", input: { from: "Recursion", to: "Memoization", kind: "prerequisite" } }] },
      { text: "Memoization isn't another kind of recursion; it's a cache added to a recursive function. The function still calls itself, but saves each result the first time and looks it up the next time. Plain fib(5) works out fib(3) twice; with a cache, the second time is a lookup." },
    ],
  },
];
