import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ArtifactPart } from "../src/artifacts/ArtifactPart.js";
import { diffOutputLines } from "../src/artifacts/milestone-diff.js";
import { MilestoneCourseContext, MilestonePracticeContext } from "../src/artifacts/ProjectMilestone.js";

const view = {
  id: "a1",
  createdAt: "2026-11-13T10:00:00.000Z",
  kind: "project_milestone",
  version: 1,
  spec: {
    concept: "tokenizing",
    title: "Count the tokens",
    spec: "Print how many tokens the input has.",
    outputFormat: "One line: `tokens: N`.",
    checkType: "tests",
    cases: [
      { name: "one number", input: "42", compare: "stdout", expected: "tokens: 1" },
      { name: "compiled", input: "1 + 2", compare: "run_output", expected: "3" },
    ],
    disputes: [],
  },
};

const show = (data: unknown, onPractice?: (prompt: string) => void) =>
  render(
    <MilestoneCourseContext.Provider value="course-1">
      <MilestonePracticeContext.Provider value={onPractice}>
        <ArtifactPart data={data} replyInProgress={false} onUpdate={() => {}} onRefresh={async () => {}} />
      </MilestonePracticeContext.Provider>
    </MilestoneCourseContext.Provider>,
  );

describe("ProjectMilestone", () => {
  it("shows what to build, the cases and how to check them from a repository", () => {
    show(view);
    const card = screen.getByRole("region", { name: "Count the tokens" });
    expect(within(card).getByText("Print how many tokens the input has.")).toBeTruthy();
    expect(card.textContent).toContain('mivra link course-1 --run "./your-program {input}" --run-output "./run-it {output}"');
    expect(card.textContent).toContain("mivra check");
    expect(card.textContent).toContain("Not checked yet.");
    expect(screen.getAllByTestId("milestone-case").map((c) => c.dataset.result)).toEqual(["pending", "pending"]);
    expect(card.textContent).toContain("runs your output");
  });

  it("shows the latest check: what passed, and what a failing case printed", () => {
    show({
      ...view,
      latestAttempt: {
        answer: { results: [{ stdout: "tokens: 1", exitCode: 0 }, { stdout: "4", exitCode: 0, stderr: "warning: x" }], files: [] },
        grade: { correct: false, passed: 1, total: 2, cases: [{ passed: true }, { passed: false }] },
        createdAt: "2026-11-13T11:00:00.000Z",
      },
    });
    expect(screen.getByTestId("milestone-status").textContent).toContain("Latest check: 1 of 2 cases passed");
    expect(screen.getAllByTestId("milestone-case").map((c) => c.dataset.result)).toEqual(["passed", "failed"]);
    const failed = screen.getAllByTestId("milestone-case")[1]!;
    expect(failed.textContent).toContain("Your program printed4");
    expect(failed.textContent).toContain("warning: x");
  });

  it("shows the review as a model's verdict, apart from the tests, and lets the learner dispute it or a case", async () => {
    const criterion = { passed: true, note: "Fine." };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "The tutor is busy." }), { status: 409, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    show({
      ...view,
      spec: {
        ...view.spec,
        cases: [view.spec.cases[0], { ...view.spec.cases[1], withdrawn: true }],
        disputes: [{ id: "d1", target: "case", caseIndex: 1, caseName: "compiled", reason: "Not in the spec.", outcome: "withdrawn", explanation: "Agreed.", createdAt: "2026-11-13T11:30:00.000Z" }],
      },
      latestAttempt: {
        answer: { results: [{ stdout: "tokens: 1", exitCode: 0 }], files: ["main.py"], source: "git" },
        grade: { correct: true, passed: 1, total: 1, cases: [{ passed: true, case: 0 }] },
        createdAt: "2026-11-13T12:00:00.000Z",
      },
      latestReview: {
        review: { noHardCodedOutputs: { passed: false, note: "It prints canned answers." }, concept: criterion, quality: criterion, summary: "Compute the count.", suggestions: [], approved: false, judgedBy: "model", model: "m" },
        createdAt: "2026-11-13T12:00:01.000Z",
      },
      passed: false,
    });
    expect(screen.getByTestId("milestone-status").textContent).toContain("Not yet.");
    const review = screen.getByTestId("milestone-review");
    expect(review.dataset.approved).toBe("false");
    expect(review.textContent).toContain("Judged by a model");
    expect(review.textContent).toContain("It prints canned answers.");
    expect(screen.getByText(/Sent for review: main.py/)).toBeTruthy();
    expect(screen.getAllByTestId("milestone-case").map((c) => c.dataset.result)).toEqual(["passed", "withdrawn"]);
    expect(screen.getByTestId("milestone-disputes").textContent).toContain('Case "compiled": withdrawn');
    // A withdrawn case can't be disputed again.
    expect(screen.queryByRole("button", { name: "Dispute case: compiled" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dispute this verdict" }));
    fireEvent.change(screen.getByLabelText("Why is the verdict wrong?"), { target: { value: "It computes it." } });
    fireEvent.click(screen.getByRole("button", { name: "Send dispute" }));
    await waitFor(() => expect(screen.getByText("The tutor is busy.")).toBeTruthy());
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ target: "review", reason: "It computes it." });
    vi.unstubAllGlobals();
  });

  it("explains why there's no review yet", () => {
    show({
      ...view,
      latestAttempt: {
        answer: { results: [{ stdout: "x", exitCode: 0 }, { stdout: "3", exitCode: 0 }], files: [] },
        grade: { correct: false, passed: 1, total: 2, cases: [{ passed: false }, { passed: true }] },
        createdAt: "2026-11-13T11:00:00.000Z",
      },
      passed: false,
    });
    expect(screen.getByTestId("milestone-review-missing").textContent).toContain("once every case passes");
  });

  it("shows a placeholder for a view with private fields", () => {
    show({ ...view, spec: { ...view.spec, referenceSolution: "print(1)" } });
    expect(screen.getByRole("note").textContent).toContain("Can't display this item.");
  });

  it("renders expected-vs-actual output diffs on failing cases using grading tokens", () => {
    show({
      ...view,
      spec: {
        ...view.spec,
        cases: [{ name: "multiline", input: "a\nb", compare: "stdout", expected: "line1\nexpected2\nline3" }],
      },
      latestAttempt: {
        answer: { results: [{ stdout: "line1\nactual2\nline3", exitCode: 0 }], files: [] },
        grade: { correct: false, passed: 0, total: 1, cases: [{ passed: false, case: 0 }] },
        createdAt: "2026-11-13T11:00:00.000Z",
      },
      passed: false,
    });
    const diff = screen.getByTestId("milestone-case-diff");
    const expectedLine = diff.querySelector('[data-diff-kind="expected"]');
    const actualLine = diff.querySelector('[data-diff-kind="actual"]');
    expect(expectedLine?.textContent).toContain("expected2");
    expect(expectedLine?.className).toContain("text-success");
    expect(actualLine?.textContent).toContain("actual2");
    expect(actualLine?.className).toContain("text-destructive");
    expect(diff.querySelectorAll('[data-diff-kind="same"]')).toHaveLength(2);
  });

  it("shows 'Practice this concept' on a failed milestone and sends a structured drill prompt", () => {
    const onPractice = vi.fn();
    show(
      {
        ...view,
        latestAttempt: {
          answer: { results: [{ stdout: "tokens: 1", exitCode: 0 }, { stdout: "4", exitCode: 0 }], files: [] },
          grade: { correct: false, passed: 1, total: 2, cases: [{ passed: true, case: 0 }, { passed: false, case: 1 }] },
          createdAt: "2026-11-13T11:00:00.000Z",
        },
        passed: false,
      },
      onPractice,
    );
    const button = screen.getByRole("button", { name: "Practice this concept" });
    fireEvent.click(button);
    expect(onPractice).toHaveBeenCalledTimes(1);
    const prompt = onPractice.mock.calls[0]![0] as string;
    expect(prompt).toContain("Count the tokens");
    expect(prompt).toContain("tokenizing");
    expect(prompt).toContain("code_exercise");
    expect(prompt).toContain('Case "compiled"');
    expect(prompt).toContain('expected "3", got "4"');
  });

  it("shows 'Practice this concept' on a failed code review and hides it before checks or on pass", () => {
    const onPractice = vi.fn();
    const { unmount } = show(view, onPractice);
    expect(screen.queryByRole("button", { name: "Practice this concept" })).toBeNull();
    unmount();

    const criterion = { passed: true, note: "Fine." };
    const { unmount: unmountPassed } = show(
      {
        ...view,
        latestAttempt: {
          answer: { results: [{ stdout: "tokens: 1", exitCode: 0 }, { stdout: "3", exitCode: 0 }], files: ["main.py"], source: "git" },
          grade: { correct: true, passed: 2, total: 2, cases: [{ passed: true, case: 0 }, { passed: true, case: 1 }] },
          createdAt: "2026-11-13T12:00:00.000Z",
        },
        latestReview: {
          review: { noHardCodedOutputs: criterion, concept: criterion, quality: criterion, summary: "Great.", suggestions: [], approved: true, judgedBy: "model", model: "m" },
          createdAt: "2026-11-13T12:00:01.000Z",
        },
        passed: true,
      },
      onPractice,
    );
    expect(screen.queryByRole("button", { name: "Practice this concept" })).toBeNull();
    unmountPassed();

    show(
      {
        ...view,
        latestAttempt: {
          answer: { results: [{ stdout: "tokens: 1", exitCode: 0 }, { stdout: "3", exitCode: 0 }], files: ["main.py"], source: "git" },
          grade: { correct: true, passed: 2, total: 2, cases: [{ passed: true, case: 0 }, { passed: true, case: 1 }] },
          createdAt: "2026-11-13T12:00:00.000Z",
        },
        latestReview: {
          review: { noHardCodedOutputs: criterion, concept: { passed: false, note: "Uses regex split instead of scanning." }, quality: criterion, summary: "Scan characters directly.", suggestions: [], approved: false, judgedBy: "model", model: "m" },
          createdAt: "2026-11-13T12:00:01.000Z",
        },
        passed: false,
      },
      onPractice,
    );
    fireEvent.click(screen.getByRole("button", { name: "Practice this concept" }));
    expect(onPractice).toHaveBeenCalledTimes(1);
    const prompt = onPractice.mock.calls[0]![0] as string;
    expect(prompt).toContain("Code review (Shows the milestone's concept)");
    expect(prompt).toContain("Uses regex split instead of scanning.");
  });
});

describe("diffOutputLines", () => {
  it("normalises whitespace and computes line diffs cleanly", () => {
    expect(diffOutputLines("a\r\nb  \n\n", "a\nb\n")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ]);
    expect(diffOutputLines("a\nb\nc", "a\nx\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "expected", text: "b" },
      { kind: "actual", text: "x" },
      { kind: "same", text: "c" },
    ]);
    expect(diffOutputLines("only expected", "")).toEqual([{ kind: "expected", text: "only expected" }]);
  });
});
