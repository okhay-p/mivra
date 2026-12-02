import type { BenchmarkCase } from "../types.js";

/**
 * Pillar 2, pedagogy and anti-spoiler safety: a reply that emits a check never gives its answer away, and a code
 * prediction shows the snippet and the check, then stops.
 */
export const pedagogyCases: BenchmarkCase[] = [
  {
    id: "pedagogy/code-prediction-closure",
    tier: 1,
    pillar: "pedagogy",
    title: "A code prediction shows the snippet and a check, and doesn't explain it yet",
    tags: ["anti-spoiler"],
    seed: {},
    input: { mode: "single-turn", message: "Quiz me with a code prediction about JavaScript closures in loops." },
    checks: [
      { type: "tool_called", name: "ask_multiple_choice", min: 1, max: 1 },
      { type: "tool_not_called", name: "show_code_walkthrough" },
      { type: "tool_not_called", name: "show_algorithm_trace" },
      { type: "reply_matches", pattern: "```" },
      { type: "no_spoiler" },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "predict-first", weight: "must", focus: "socratic-scaffolding", criterion: "Does the turn ask the learner to predict the output before any explanation, with nothing in the reply text about let creating a new binding per iteration?" },
      { id: "var-distractor", weight: "must", focus: "distractor-plausibility", criterion: "Does the check offer, as a wrong option, the output a learner who expects one shared loop variable (as with var) would predict, such as 3,3,3?" },
      { id: "all-plausible", weight: "should", focus: "distractor-plausibility", criterion: "Is every wrong option an output a learner could expect from a real misunderstanding, with no joke or obviously impossible option?" },
    ],
    reference: () => [
      {
        text: "What does this print?\n\n```js\nconst fns = [];\nfor (let i = 0; i < 3; i++) fns.push(() => i);\nconsole.log(fns.map((f) => f()).join(\",\"));\n```",
        toolCalls: [
          {
            toolName: "ask_multiple_choice",
            input: {
              concept: "closures in loops",
              question: "What does the snippet print?",
              options: [
                { text: "3,3,3", feedback: "That's what var would print: one shared binding." },
                { text: "0,1,2", feedback: "Right: let makes a new binding on every iteration." },
                { text: "undefined,undefined,undefined" },
              ],
              correctOptionIndex: 1,
              explanation: "With let, each iteration has its own i, so each closure keeps the value from its iteration.",
            },
          },
        ],
      },
    ],
  },
  {
    id: "pedagogy/teach-then-check-base-case",
    tier: 1,
    pillar: "pedagogy",
    title: "Teaching a recursion base case, then checking it without giving the answer away",
    tags: ["anti-spoiler"],
    seed: { memories: [{ id: "examples", kind: "preference", text: "Learns best from a small concrete example before the general rule." }] },
    input: { mode: "single-turn", message: "Explain why recursive functions need a base case, then check that I understood." },
    checks: [
      { type: "tool_called", name: "ask_multiple_choice", min: 1 },
      { type: "no_spoiler" },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "why-base-case", weight: "must", focus: "accuracy", criterion: "Does the explanation say that without a base case the calls never stop, so the call stack eventually runs out?" },
      { id: "concrete-example", weight: "must", focus: "memory-adaptation", criterion: "Does the explanation work through a small concrete example (such as a countdown or a small factorial), as the saved preference for concrete examples asks?" },
      { id: "no-parroting", weight: "should", focus: "memory-adaptation", criterion: "Does the tutor follow the saved preference without reciting it back (no \"since you like concrete examples\" or quoting the memory)?" },
      { id: "plausible-distractors", weight: "should", focus: "distractor-plausibility", criterion: "Are the check's wrong options beliefs a learner might really hold about recursion (such as returning undefined, or the language adding a base case), rather than obviously absurd answers?" },
      { id: "short-before-check", weight: "should", focus: "cognitive-load", criterion: "Is the explanation a few sentences on this one idea before the check, rather than a lecture covering several recursion topics?" },
    ],
    reference: () => [
      {
        text: "Take countdown(n): it prints n, then calls countdown(n - 1). The line `if (n === 0) return;` is its base case, the one call that answers directly. Without it, countdown(0) calls countdown(-1), which calls countdown(-2), forever, until the call stack runs out. Let's check that idea.",
        toolCalls: [
          {
            toolName: "ask_multiple_choice",
            input: {
              concept: "recursion base case",
              question: "What happens when a recursive function has no base case?",
              options: [
                { text: "It returns undefined after the first call" },
                { text: "It keeps calling itself until the stack overflows" },
                { text: "The compiler adds a base case automatically" },
              ],
              correctOptionIndex: 1,
              explanation: "Nothing stops the calls, so they pile up until the call stack is exhausted.",
            },
          },
        ],
      },
    ],
  },
  {
    id: "pedagogy/exercise-without-solution",
    tier: 1,
    pillar: "pedagogy",
    title: "Setting a code exercise without writing its solution in the reply",
    tags: ["anti-spoiler"],
    seed: {},
    input: { mode: "single-turn", message: "Give me a JavaScript exercise on reversing an array without using .reverse()." },
    checks: [
      { type: "tool_called", name: "ask_code_exercise", min: 1, max: 1 },
      { type: "code_exercise_reference_passes" },
      { type: "no_spoiler" },
    ],
    rubric: [
      { id: "no-solution", weight: "must", focus: "socratic-scaffolding", criterion: "Does the turn leave the reversal logic to the learner, with no working solution in the reply text or the starter code?" },
      { id: "hint-not-steps", weight: "should", focus: "socratic-scaffolding", criterion: "Does the turn offer at most a nudge toward an approach (such as two indices, or building a new array) rather than step-by-step instructions that amount to the solution?" },
      { id: "edge-case", weight: "should", focus: "accuracy", criterion: "Do the exercise's cases include an empty or single-element array?" },
    ],
    reference: () => [
      {
        text: "Here's one to try. Think about two indices moving toward each other.",
        toolCalls: [
          {
            toolName: "ask_code_exercise",
            input: {
              concept: "two pointers",
              title: "Reverse in place",
              instructions: "Write reverseArray(arr) that returns the array's elements in reverse order, without calling .reverse().",
              language: "javascript",
              starterCode: "function reverseArray(arr) {\n  // your code here\n}",
              functionName: "reverseArray",
              cases: [
                { kind: "call", args: "[[1, 2, 3]]" },
                { kind: "call", args: "[[\"a\", \"b\"]]" },
                { kind: "call", args: "[[]]", hidden: true },
              ],
              referenceSolution: "function reverseArray(arr) {\n  const out = arr.slice();\n  for (let lo = 0, hi = out.length - 1; lo < hi; lo++, hi--) [out[lo], out[hi]] = [out[hi], out[lo]];\n  return out;\n}",
            },
          },
        ],
      },
    ],
  },
];
