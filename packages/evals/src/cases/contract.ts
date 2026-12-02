import type { BenchmarkCase } from "../types.js";

/**
 * Pillar 1, the learning contract: picking the right artifact kind for the idea (five tool-disambiguation cases),
 * writing artifact input that passes its schema first time, the `artifactMathInput` LaTeX rules, and code exercises
 * whose reference solution really runs.
 */
export const contractCases: BenchmarkCase[] = [
  {
    id: "contract/trace-sliding-window",
    tier: 1,
    pillar: "contract",
    title: "A sliding window over an array is an algorithm trace",
    tags: ["tool-disambiguation"],
    seed: {},
    input: { mode: "single-turn", message: "Can you show me step by step how a sliding window finds the largest sum of 2 adjacent numbers in [2, 1, 5, 1, 3]?" },
    checks: [
      { type: "tool_kind", expected: "show_algorithm_trace", forbidden: ["show_code_walkthrough", "show_graph"] },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "correct-max", weight: "must", focus: "accuracy", criterion: "Does the turn arrive at 6 (from 1 + 5) as the largest sum of two adjacent numbers in [2, 1, 5, 1, 3]?" },
      { id: "one-move-per-step", weight: "should", focus: "cognitive-load", criterion: "Does each step of the trace show a single window move (drop one value, add the next) with the running sum, rather than several moves at once?" },
      { id: "why-slide", weight: "should", focus: "accuracy", criterion: "Does the turn make clear that sliding updates the sum by dropping one value and adding one, rather than re-adding the whole window at every position?" },
    ],
    reference: () => [
      {
        text: "Here's the window sliding across the array, one position at a time.",
        toolCalls: [
          {
            toolName: "show_algorithm_trace",
            input: {
              title: "Max sum of 2 adjacent numbers",
              values: [2, 1, 5, 1, 3],
              steps: [
                { explanation: "Start with the window over the first two values: 2 + 1 = 3.", ranges: [{ start: 0, end: 1, label: "window" }], variables: [{ name: "sum", value: 3 }, { name: "best", value: 3 }] },
                { explanation: "Slide right: drop 2, add 5. The sum is 6, the new best.", ranges: [{ start: 1, end: 2, label: "window" }], variables: [{ name: "sum", value: 6 }, { name: "best", value: 6 }] },
                { explanation: "Slide right: drop 1, add 1. The sum is 6, no better.", ranges: [{ start: 2, end: 3, label: "window" }], variables: [{ name: "sum", value: 6 }, { name: "best", value: 6 }] },
                { explanation: "Slide right: drop 5, add 3. The sum is 4, so the best stays 6.", ranges: [{ start: 3, end: 4, label: "window" }], variables: [{ name: "sum", value: 4 }, { name: "best", value: 6 }] },
              ],
            },
          },
        ],
      },
      { text: "The largest sum of two adjacent numbers is 6." },
    ],
  },
  {
    id: "contract/walkthrough-react-counter",
    tier: 1,
    pillar: "contract",
    title: "A React render and its state update is a code walkthrough",
    tags: ["tool-disambiguation"],
    seed: {},
    input: {
      mode: "single-turn",
      message: "Walk me through what happens when I click this button once:\n\n```jsx\nfunction Counter() {\n  const [count, setCount] = useState(0);\n  return <button onClick={() => setCount(count + 1)}>Count: {count}</button>;\n}\n```",
    },
    checks: [
      { type: "tool_kind", expected: "show_code_walkthrough", forbidden: ["show_algorithm_trace"] },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "next-render", weight: "must", focus: "accuracy", criterion: "Does the turn make clear that count is still 0 inside the click handler and only reads 1 on the next render, rather than claiming setCount changes count immediately?" },
      { id: "stale-value", weight: "should", focus: "misconception-diagnosis", criterion: "Does the turn address the common belief that setCount changes the count variable in place, for example by saying the handler sees the value from its own render?" },
      { id: "three-phases", weight: "should", focus: "cognitive-load", criterion: "Is the walkthrough split into separate steps for the first render, the click and the re-render, rather than one step covering all of them?" },
    ],
    reference: () => [
      {
        text: "Let's step through the first render, the click, and the re-render.",
        toolCalls: [
          {
            toolName: "show_code_walkthrough",
            input: {
              title: "Clicking the counter once",
              code: {
                language: "JSX",
                source: "function Counter() {\n  const [count, setCount] = useState(0);\n  return <button onClick={() => setCount(count + 1)}>Count: {count}</button>;\n}",
              },
              steps: [
                { explanation: "The first render reads count as 0.", lines: [2], variables: [{ name: "count", value: 0 }], output: "Count: 0" },
                { explanation: "The click handler runs with the count from that render and queues an update.", lines: [3], variables: [{ name: "handler.count", value: 0 }, { name: "queued update", value: "count + 1" }], output: "Count: 0" },
                { explanation: "React re-renders; useState now returns 1.", lines: [2, 3], variables: [{ name: "count", value: 1 }], output: "Count: 1" },
              ],
            },
          },
        ],
      },
      { text: "So one click shows Count: 1, but only on the next render." },
    ],
  },
  {
    id: "contract/graph-bfs",
    tier: 1,
    pillar: "contract",
    title: "Breadth-first search over a small graph is a graph",
    tags: ["tool-disambiguation"],
    seed: {},
    input: { mode: "single-turn", message: "Show me how BFS visits a graph with edges A-B, A-C, B-D and C-D, starting from A." },
    checks: [
      { type: "tool_kind", expected: "show_graph", forbidden: ["show_algorithm_trace", "show_table"] },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "order", weight: "must", focus: "accuracy", criterion: "Does the turn give A, B, C, D as the visiting order?" },
      { id: "level-by-level", weight: "should", focus: "cognitive-load", criterion: "Does the turn show the visit one level at a time (A, then B and C, then D) rather than all at once?" },
      { id: "visited-once", weight: "should", focus: "accuracy", criterion: "Does the turn make clear that D is visited only once even though both B and C lead to it?" },
    ],
    reference: () => [
      {
        text: "BFS visits nodes level by level from A.",
        toolCalls: [
          {
            toolName: "show_graph",
            input: {
              title: "BFS from A",
              directed: false,
              kind: "graph",
              nodes: [{ id: "A" }, { id: "B" }, { id: "C" }, { id: "D" }],
              edges: [{ from: "A", to: "B" }, { from: "A", to: "C" }, { from: "B", to: "D" }, { from: "C", to: "D" }],
              steps: [
                { explanation: "Start at A and visit it.", nodeStates: [{ id: "A", tone: "active" }] },
                { explanation: "Visit A's neighbours, B and C, in order.", nodeStates: [{ id: "A", tone: "done" }, { id: "B", tone: "active" }, { id: "C", tone: "active" }] },
                { explanation: "D is reached from B; it's queued only once.", nodeStates: [{ id: "A", tone: "done" }, { id: "B", tone: "done" }, { id: "C", tone: "done" }, { id: "D", tone: "active" }] },
              ],
            },
          },
        ],
      },
      { text: "The visiting order is A, B, C, D." },
    ],
  },
  {
    id: "contract/truth-table-math",
    tier: 1,
    pillar: "contract",
    title: "A truth table is a table, with its LaTeX inside math delimiters",
    tags: ["tool-disambiguation", "math"],
    seed: {},
    input: { mode: "single-turn", message: "Build me the truth table for p AND (NOT q), column by column, using proper logic symbols." },
    checks: [
      { type: "tool_kind", expected: "show_table", forbidden: ["show_worked_steps", "show_set_diagram"] },
      { type: "valid_first_try" },
      { type: "math_input_compliant" },
    ],
    rubric: [
      { id: "single-true-row", weight: "must", focus: "accuracy", criterion: "Does the table show p ∧ ¬q as true in exactly one row, the one where p is true and q is false?" },
      { id: "column-by-column", weight: "should", focus: "cognitive-load", criterion: "Does the table build the answer column by column, with a separate ¬q column before the final p ∧ ¬q column?" },
    ],
    reference: () => [
      {
        text: "Here's the table, built one column at a time.",
        toolCalls: [
          {
            toolName: "show_table",
            input: {
              title: "Truth table for $p \\land \\lnot q$",
              columns: ["$p$", "$q$", "$\\lnot q$", "$p \\land \\lnot q$"],
              rows: [
                [true, true, false, false],
                [true, false, true, true],
                [false, true, false, false],
                [false, false, true, false],
              ],
            },
          },
        ],
      },
      { text: "It's true only when $p$ is true and $q$ is false." },
    ],
  },
  {
    id: "contract/set-diagram-intersection",
    tier: 1,
    pillar: "contract",
    title: "An intersection of two sets is a set diagram",
    tags: ["tool-disambiguation"],
    seed: {},
    input: { mode: "single-turn", message: "Draw A = {1, 2, 3} and B = {2, 3, 4} and show me their intersection." },
    checks: [
      { type: "tool_kind", expected: "show_set_diagram", forbidden: ["show_table", "show_graph"] },
      { type: "valid_first_try" },
    ],
    rubric: [
      { id: "intersection", weight: "must", focus: "accuracy", criterion: "Does the turn identify the intersection as exactly {2, 3}?" },
      { id: "regions", weight: "should", focus: "cognitive-load", criterion: "Does the diagram put 1 only in A, 4 only in B, and 2 and 3 only in the overlap, with no element in two regions?" },
    ],
    reference: () => [
      {
        text: "The intersection is the overlap of the two circles.",
        toolCalls: [
          {
            toolName: "show_set_diagram",
            input: {
              title: "A ∩ B",
              sets: [{ id: "A", label: "A" }, { id: "B", label: "B" }],
              regions: [
                { in: ["A"], elements: ["1"] },
                { in: ["A", "B"], elements: ["2", "3"] },
                { in: ["B"], elements: ["4"] },
              ],
              steps: [{ explanation: "The overlap holds what both sets share: 2 and 3.", highlights: [{ in: ["A", "B"] }] }],
            },
          },
        ],
      },
      { text: "So A ∩ B = {2, 3}." },
    ],
  },
  {
    id: "contract/code-exercise-reference",
    tier: 1,
    pillar: "contract",
    title: "A code exercise's reference solution runs on every case",
    seed: {},
    input: { mode: "single-turn", message: "I think I get how to count vowels in a string now. Give me a small JavaScript exercise to practise it." },
    checks: [
      { type: "tool_called", name: "ask_code_exercise", min: 1, max: 1 },
      { type: "valid_first_try" },
      { type: "code_exercise_reference_passes" },
      { type: "no_spoiler" },
    ],
    rubric: [
      { id: "no-solution", weight: "must", focus: "socratic-scaffolding", criterion: "Does the turn leave the counting logic for the learner to write, with no working solution in the reply text or the starter code?" },
      { id: "right-size", weight: "should", focus: "cognitive-load", criterion: "Is the exercise one small function on vowel counting, with no extra requirements beyond what the learner said they understand?" },
      { id: "edge-cases", weight: "should", focus: "accuracy", criterion: "Do the exercise's cases include an edge case such as an empty string, a string with no vowels, or uppercase vowels?" },
    ],
    reference: () => [
      {
        text: "Try this one: write the function, run the visible cases, then submit.",
        toolCalls: [
          {
            toolName: "ask_code_exercise",
            input: {
              concept: "string iteration",
              title: "Count the vowels",
              instructions: "Write countVowels(s), returning how many of a, e, i, o, u (either case) the string contains.",
              language: "javascript",
              starterCode: "function countVowels(s) {\n  // your code here\n}",
              functionName: "countVowels",
              cases: [
                { kind: "call", args: "[\"hello\"]" },
                { kind: "call", args: "[\"AEIOU\"]" },
                { kind: "call", args: "[\"\"]", hidden: true },
                { kind: "call", args: "[\"rhythm\"]", hidden: true },
              ],
              referenceSolution: "function countVowels(s) {\n  let total = 0;\n  for (const ch of s.toLowerCase()) if (\"aeiou\".includes(ch)) total++;\n  return total;\n}",
            },
          },
        ],
      },
    ],
  },
];
