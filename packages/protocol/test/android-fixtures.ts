import { ArtifactView, artifactKinds, type ArtifactKind } from "../src/index.js";

const CREATED_AT = "2026-12-16T00:00:00.000Z";
const ATTEMPT_AT = "2026-12-16T00:01:00.000Z";

export interface AndroidUiMessagePartFixture {
  type: string;
  [key: string]: unknown;
}

export interface AndroidUiMessageFixture {
  id: string;
  role: "system" | "user" | "assistant";
  metadata?: { model: string };
  parts: AndroidUiMessagePartFixture[];
}

/**
 * Canonical client-visible ArtifactView fixtures covering every registered ArtifactKind (ADR-020),
 * validated against `@mivra/protocol`'s strict Zod schemas before export to `apps/android`.
 */
export function buildArtifactViewFixtures(): ArtifactView[] {
  const raw: unknown[] = [
    {
      id: "art-algorithm-trace",
      createdAt: CREATED_AT,
      kind: "algorithm_trace",
      version: 1,
      spec: {
        title: "Binary search",
        values: [2, 5, 8, 12, 16],
        code: {
          language: "Python",
          source: "lo, hi = 0, len(a) - 1\nmid = (lo + hi) // 2",
        },
        steps: [
          {
            explanation: "Check the middle element $a[2] = 8$.",
            pointers: [
              { name: "lo", index: 0 },
              { name: "mid", index: 2 },
              { name: "hi", index: 4 },
            ],
            ranges: [{ start: 0, end: 4, label: "active", tone: "active" }],
            variables: [
              { name: "target", value: 12 },
              { name: "found", value: false },
            ],
            lines: [1, 2],
          },
          {
            explanation: "Discard the left half and inspect index 3.",
            values: [2, 5, 8, 12, 16],
            pointers: [{ name: "mid", index: 3 }],
            ranges: [{ start: 0, end: 2, tone: "muted" }],
            variables: [{ name: "found", value: true }],
            lines: [2],
          },
        ],
      },
    },
    {
      id: "art-code-exercise",
      createdAt: CREATED_AT,
      kind: "code_exercise",
      version: 1,
      spec: {
        concept: "array reduce",
        title: "Sum numbers",
        instructions: "Return the sum of all numbers in `nums`.",
        language: "javascript",
        starterCode: "function sum(nums) {\n  \n}",
        functionName: "sum",
        cases: [
          { kind: "call", args: "[[1, 2, 3]]", hidden: false, expected: { returned: "6" } },
          { kind: "call", args: "[[]]", hidden: true },
        ],
      },
      latestAttempt: {
        answer: {
          code: "function sum(nums) { return nums.reduce((a, b) => a + b, 0); }",
          results: [
            { stdout: "", returned: "6" },
            { stdout: "", returned: "0" },
          ],
        },
        grade: {
          correct: true,
          passed: 2,
          total: 2,
          cases: [{ passed: true }, { passed: true }],
        },
        createdAt: ATTEMPT_AT,
      },
    },
    {
      id: "art-code-walkthrough",
      createdAt: CREATED_AT,
      kind: "code_walkthrough",
      version: 1,
      spec: {
        title: "Counter render",
        code: {
          language: "JSX",
          source: "const [count, setCount] = useState(0);\nreturn <button>{count}</button>;",
        },
        steps: [
          {
            label: "Initial render",
            explanation: "State starts at 0 and renders the button.",
            lines: [1, 2],
            variables: [{ name: "count", value: 0 }],
            output: "0",
          },
        ],
      },
    },
    {
      id: "art-composition",
      createdAt: CREATED_AT,
      kind: "composition",
      version: 1,
      spec: {
        title: "Shared list reference",
        groups: [
          { id: "names", label: "Names", ordered: false },
          { id: "heap", label: "Heap", ordered: false },
        ],
        entities: [
          { id: "var-a", label: "a", properties: [] },
          {
            id: "list-1",
            label: "list",
            properties: [{ name: "len", value: 2 }],
            body: [{ type: "text", text: "Holds `[1, 2]`." }],
          },
        ],
        connections: [{ id: "ref-a", from: "var-a", to: "list-1", label: "ref" }],
        steps: [
          {
            label: "a = [1, 2]",
            explanation: "Variable `a` points to the list on the heap.",
            placements: [
              { groupId: "names", entityIds: ["var-a"] },
              { groupId: "heap", entityIds: ["list-1"] },
            ],
            hidden: [],
            connections: ["ref-a"],
            emphasis: [{ entityId: "list-1", tone: "active" }],
            callouts: [{ entityId: "list-1", text: "Newly allocated" }],
          },
        ],
      },
    },
    {
      id: "art-flashcard-deck",
      createdAt: CREATED_AT,
      kind: "flashcard_deck",
      version: 1,
      spec: {
        title: "HTTP status codes",
        cards: [
          { id: "c1", front: "What does 401 mean?", back: "Unauthorized: missing or invalid credentials.", concept: "http auth" },
          { id: "c2", front: "What does 403 mean?", back: "Forbidden: authenticated but not allowed." },
        ],
      },
    },
    {
      id: "art-graph",
      createdAt: CREATED_AT,
      kind: "graph",
      version: 1,
      spec: {
        title: "Simple BST",
        directed: true,
        kind: "tree",
        nodes: [
          { id: "n1", label: "10" },
          { id: "n2", label: "5" },
          { id: "n3", label: "15" },
        ],
        edges: [
          { from: "n1", to: "n2", side: "left" },
          { from: "n1", to: "n3", side: "right" },
        ],
        steps: [
          {
            explanation: "Visit the root node 10.",
            nodeStates: [{ id: "n1", tone: "active" }],
            edgeStates: [{ from: "n1", to: "n2", tone: "muted" }],
            variables: [{ name: "visited", value: 1 }],
          },
        ],
      },
    },
    {
      id: "art-interview-context",
      createdAt: CREATED_AT,
      kind: "interview_context",
      version: 1,
      spec: {
        question: "Anything else you'd like to focus on in this course?",
      },
      latestAttempt: {
        answer: { text: "Mostly proofs and graph algorithms." },
        grade: { result: "answered" },
        createdAt: ATTEMPT_AT,
      },
    },
    {
      id: "art-multiple-choice",
      createdAt: CREATED_AT,
      kind: "multiple_choice",
      version: 1,
      spec: {
        concept: "binary search",
        question: "What precondition does binary search require?",
        options: [{ text: "Sorted order" }, { text: "Unique elements" }],
      },
      latestAttempt: {
        answer: { optionIndex: 0 },
        grade: {
          correct: true,
          correctOptionIndex: 0,
          explanation: "Halving the search interval relies on monotonic ordering.",
          feedback: "Exact precondition.",
        },
        createdAt: ATTEMPT_AT,
      },
    },
    {
      id: "art-placement-question",
      createdAt: CREATED_AT,
      kind: "placement_question",
      version: 1,
      spec: {
        concept: "recursion",
        question: "Does every recursive function need a base case to terminate?",
        options: [{ text: "Yes" }, { text: "No" }],
      },
      latestAttempt: {
        answer: { unsure: true },
        grade: {
          result: "unsure",
          correctOptionIndex: 0,
          explanation: "Without a base case, recursion never stops.",
        },
        createdAt: ATTEMPT_AT,
      },
    },
    {
      id: "art-project-milestone",
      createdAt: CREATED_AT,
      kind: "project_milestone",
      version: 1,
      spec: {
        concept: "cli parsing",
        title: "Parse flags",
        spec: "Parse `--count N` and print `N` lines.",
        outputFormat: "One integer per line.",
        checkType: "tests",
        reviewFocus: "Avoid hardcoded outputs.",
        cases: [{ name: "basic", input: "3\n", compare: "stdout", expected: "1\n2\n3" }],
        disputes: [
          {
            id: "disp-1",
            target: "case",
            caseIndex: 0,
            caseName: "basic",
            reason: "Expected output omitted trailing newline.",
            outcome: "kept",
            explanation: "Trailing newlines are normalized during comparison.",
            createdAt: ATTEMPT_AT,
          },
        ],
      },
      latestAttempt: {
        answer: {
          results: [{ stdout: "1\n2\n3", exitCode: 0 }],
          files: ["src/main.py"],
          source: "git",
        },
        grade: {
          correct: true,
          passed: 1,
          total: 1,
          cases: [{ passed: true, case: 0 }],
        },
        createdAt: ATTEMPT_AT,
      },
      latestReview: {
        review: {
          noHardCodedOutputs: { passed: true, note: "Computes output from input." },
          concept: { passed: true, note: "Uses argparse cleanly." },
          quality: { passed: true, note: "Clear structure." },
          summary: "Solid implementation.",
          suggestions: [],
          approved: true,
          judgedBy: "model",
          model: "gpt-5",
        },
        createdAt: ATTEMPT_AT,
      },
      passed: true,
    },
    {
      id: "art-set-diagram",
      createdAt: CREATED_AT,
      kind: "set_diagram",
      version: 1,
      spec: {
        title: "Intersection of A and B",
        sets: [
          { id: "a", label: "$A$" },
          { id: "b", label: "$B$" },
        ],
        universe: "$U$",
        regions: [
          { in: ["a"], elements: [1, 2] },
          { in: ["a", "b"], elements: [3] },
          { in: ["b"], elements: [4] },
          { in: [], elements: [5] },
        ],
        steps: [
          {
            explanation: "Highlight $A \\cap B$.",
            highlights: [{ in: ["a", "b"], tone: "active" }],
            variables: [{ name: "|A ∩ B|", value: 1 }],
          },
        ],
      },
    },
    {
      id: "art-table",
      createdAt: CREATED_AT,
      kind: "table",
      version: 1,
      spec: {
        title: "Logical AND",
        columns: ["P", "Q", "P ∧ Q"],
        rows: [
          [true, true, true],
          [true, false, false],
        ],
        rowHeaders: ["r1", "r2"],
        steps: [
          {
            explanation: "Row 1 is true when both inputs are true.",
            highlight: [{ row: 0, tone: "done" }],
            cells: [{ row: 0, column: 2, value: true }],
          },
        ],
      },
    },
    {
      id: "art-worked-steps",
      createdAt: CREATED_AT,
      kind: "worked_steps",
      version: 1,
      spec: {
        title: "Sum of first n integers",
        goal: "Prove $1 + 2 + \\dots + n = \\frac{n(n+1)}{2}$.",
        steps: [
          {
            label: "Base case",
            statement: "For $n = 1$, $1 = \\frac{1 \\cdot 2}{2}$.",
            justification: "Direct arithmetic.",
          },
        ],
      },
    },
  ];

  const parsed = raw.map((item) => ArtifactView.parse(item));
  const covered = new Set<ArtifactKind>(parsed.map((a) => a.kind));
  for (const kind of Object.keys(artifactKinds) as ArtifactKind[]) {
    if (!covered.has(kind)) {
      throw new Error(`Missing Android contract fixture for artifact kind "${kind}"`);
    }
  }
  return parsed;
}

/**
 * Client-visible UIMessage fixtures matching `packages/server/src/runtime/artifacts.ts`,
 * plus forward-compatibility cases (unknown artifact kind and unknown message part type).
 */
export function buildUiMessageFixtures(artifacts: ArtifactView[]): AndroidUiMessageFixture[] {
  const multipleChoice = artifacts.find((a) => a.kind === "multiple_choice")!;
  return [
    {
      id: "msg-user-1",
      role: "user",
      parts: [{ type: "text", text: "Quiz me on binary search." }],
    },
    {
      id: "msg-assistant-1",
      role: "assistant",
      metadata: { model: "openai/gpt-5" },
      parts: [
        { type: "step-start" },
        { type: "reasoning", text: "Pick a conceptual precondition check.", state: "done" },
        { type: "text", text: "Let's check the key precondition for binary search:", state: "done" },
        { type: "data-artifact", id: multipleChoice.id, data: multipleChoice },
      ],
    },
    {
      id: "msg-assistant-future",
      role: "assistant",
      metadata: { model: "openai/gpt-5" },
      parts: [
        { type: "future-part-type", payload: { nested: true } },
        {
          type: "data-artifact",
          id: "art-future-kind",
          data: {
            id: "art-future-kind",
            createdAt: CREATED_AT,
            kind: "future_interactive_widget",
            version: 1,
            spec: { title: "New server artifact" },
          },
        },
      ],
    },
  ];
}
