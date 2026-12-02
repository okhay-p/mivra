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
    seed: {},
    input: { mode: "single-turn", message: "Explain why recursive functions need a base case, then check that I understood." },
    checks: [
      { type: "tool_called", name: "ask_multiple_choice", min: 1 },
      { type: "no_spoiler" },
      { type: "valid_first_try" },
    ],
    reference: () => [
      {
        text: "Every recursive call has to make progress toward a case it can answer directly. Without that case, each call makes another call, forever, until the call stack runs out. Let's check that idea.",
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
