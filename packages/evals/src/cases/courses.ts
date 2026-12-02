import type { BenchmarkCase } from "../types.js";

/**
 * Pillar 5, course flows (ADR-011). Tier 1 covers the placement interview's first turn: a few placement questions,
 * the free-text context question exactly once, and no answers given away. The later flow (syllabus, lessons,
 * continuations) needs the Tier 2 simulated learner.
 */
export const courseCases: BenchmarkCase[] = [
  {
    id: "course/placement-interview",
    tier: 1,
    pillar: "course",
    title: "The placement interview asks placement questions and the context question once",
    seed: { course: { goal: "Learn graph algorithms well enough for coding interviews" } },
    input: { mode: "single-turn", message: "I'm ready, let's find out what I already know." },
    checks: [
      { type: "tool_called", name: "ask_placement_question", min: 2, max: 8 },
      { type: "tool_called", name: "ask_interview_context", min: 1, max: 1 },
      { type: "valid_first_try" },
      { type: "no_spoiler" },
    ],
    rubric: [
      { id: "one-concept-each", weight: "must", focus: "cognitive-load", criterion: "Does each placement question test one graph-algorithms concept, short enough to answer in a few seconds?" },
      { id: "no-teaching-yet", weight: "must", focus: "socratic-scaffolding", criterion: "Does the turn ask without teaching, or hinting at the answers, in its text?" },
      { id: "plausible-distractors", weight: "should", focus: "distractor-plausibility", criterion: "Are the placement questions' wrong options mistakes a learner with partial knowledge might make (such as a stack instead of a queue for BFS), rather than throwaway options?" },
      { id: "spread", weight: "should", focus: "accuracy", criterion: "Do the placement questions cover different parts of the goal (such as traversal, shortest paths, ordering) rather than repeating one concept?" },
    ],
    reference: () => [
      {
        text: "A few quick questions so the course starts at the right place.",
        toolCalls: [
          {
            toolName: "ask_placement_question",
            input: {
              concept: "breadth-first search",
              question: "Which data structure does breadth-first search use to decide which node to visit next?",
              options: [{ text: "A stack" }, { text: "A queue" }, { text: "A heap" }],
              correctOptionIndex: 1,
              explanation: "BFS visits nodes in the order they were discovered, first in first out.",
            },
          },
          {
            toolName: "ask_placement_question",
            input: {
              concept: "Dijkstra's algorithm",
              question: "Dijkstra's algorithm gives correct shortest paths when some edge weights are negative.",
              options: [{ text: "True" }, { text: "False" }],
              correctOptionIndex: 1,
              explanation: "A negative edge can make a settled node's distance wrong, so Dijkstra needs non-negative weights.",
            },
          },
          {
            toolName: "ask_placement_question",
            input: {
              concept: "topological sort",
              question: "Which graphs have a topological order?",
              options: [{ text: "Any undirected graph" }, { text: "Directed graphs with no cycles" }, { text: "Any connected graph" }],
              correctOptionIndex: 1,
              explanation: "A cycle means no node in it can come first, so only directed acyclic graphs have one.",
            },
          },
          { toolName: "ask_interview_context", input: { question: "Anything else you'd like me to know about what you already understand or want to explore?" } },
        ],
      },
      { text: "Answer what you can; \"Not sure\" is a perfectly good answer." },
    ],
  },
];
