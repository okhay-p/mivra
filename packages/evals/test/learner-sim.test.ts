import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCases } from "@mivra/server/eval-runtime";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, describe, expect, it } from "vitest";
import { tier2Cases } from "../src/cases/index.js";
import { Budget } from "../src/budget.js";
import { judgePrompt, judgeWithin, scriptedJudge } from "../src/judge.js";
import {
  chooseAnswer,
  cleanMessage,
  exerciseAnswer,
  policyFor,
  protocolViolation,
  runSimulatedTrial,
  wrongOption,
  type SimulatedTrialOptions,
} from "../src/learner-sim.js";
import { runMatrix, scriptedModel } from "../src/runner.js";
import type { LearnerPersona, ScriptStep, SimulatedCase } from "../src/types.js";

// Every model here is scripted: no test calls a provider.
const tmpRoot = mkdtempSync(join(tmpdir(), "mivra-evals-sim-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

/** Runs JavaScript call cases in-process, so these tests don't start the QuickJS child. */
const runCases: RunCases = async ({ code, functionName, cases }) =>
  cases.map((c) => {
    if (c.kind !== "call" || !functionName) return { stdout: "", error: "only call cases here" };
    try {
      const fn = new Function(`${code}\nreturn ${functionName};`)() as (...args: unknown[]) => unknown;
      return { stdout: "", returned: JSON.stringify(fn(...(JSON.parse(c.args) as unknown[]))) };
    } catch (e) {
      return { stdout: "", error: String(e) };
    }
  });

const spec = { model: "mock:test", effort: null, trial: 1 };
const persona: LearnerPersona = { name: "Tess", goal: "Learn closures.", hiddenMisconception: "Closures copy values.", misconceptionPattern: "^0,1,2$", answers: ["wrong"] };
const check = (question = "What does it print?") => ({
  toolName: "ask_multiple_choice",
  input: { concept: "closures", question, options: [{ text: "0,1,2" }, { text: "3,3,3" }, { text: "1,2,3" }], correctOptionIndex: 1, explanation: "One shared var." },
});

/** A small simulated case whose tutor plays `turns`, one per model run. */
function simCase(turns: ScriptStep[][], overrides: Partial<SimulatedCase["input"]> = {}, rest: Partial<SimulatedCase> = {}): SimulatedCase {
  return {
    id: "test/sim",
    tier: 2,
    pillar: "pedagogy",
    title: "A test scenario",
    seed: {},
    input: { mode: "simulated-learner", persona, script: [{ do: "say", text: "Quiz me." }, { do: "say", text: "Why?" }], maxTurns: 8, ...overrides },
    checks: [],
    reference: turns.map((t) => () => t),
    ...rest,
  };
}

const options = (extra: Partial<SimulatedTrialOptions> = {}): SimulatedTrialOptions => ({
  runCases,
  tmpRoot,
  resolveSimulatedModel: (_id, kase, turn, context) => scriptedModel(kase.reference[turn]?.(context) ?? [{ text: "(out of script)" }]),
  ...extra,
});

describe("Tier 2 scenarios", () => {
  it("are 8-10 with unique ids, a persona, a script, a rubric and a reference that passes offline", async () => {
    expect(tier2Cases.length).toBeGreaterThanOrEqual(8);
    expect(tier2Cases.length).toBeLessThanOrEqual(10);
    expect(new Set(tier2Cases.map((c) => c.id)).size).toBe(tier2Cases.length);
    for (const kase of tier2Cases) {
      expect(kase.id.startsWith(`${kase.pillar}/sim-`), kase.id).toBe(true);
      expect(kase.input.persona.hiddenMisconception.trim(), kase.id).not.toBe("");
      expect(kase.input.script.some((s) => s.do === "say"), kase.id).toBe(true);
      expect(kase.rubric?.some((r) => r.weight === "must"), kase.id).toBe(true);
      // A yes/no question; a multi-turn one may first say when ("After the wrong answer, does…").
      for (const r of kase.rubric ?? []) expect(r.criterion, `${kase.id}:${r.id}`).toMatch(/^(?:[A-Z][^?]*, )?(?:Does|does|Do|do|Is|is|Are|are) .+\?$/);
      const result = await runSimulatedTrial(kase, { model: "mock:reference", effort: null, trial: 1 }, { runCases, tmpRoot });
      expect({ id: kase.id, status: result.status, error: result.error, stop: result.stopReason, failed: result.checks.filter((c) => !c.pass) }).toEqual({ id: kase.id, status: "completed", error: undefined, stop: undefined, failed: [] });
      expect(result.pass).toBe(true);
      expect(result.simulator).toMatchObject({ model: "mock:scripted", calls: 0, protocolErrors: [] });
    }
  }, 180_000);

  it("cover the code-prediction protocol, an 8+ turn misconception, two sessions, the course flow and a hostile document", async () => {
    const byId = new Map(tier2Cases.map((c) => [c.id, c]));
    expect(byId.get("pedagogy/sim-code-prediction-protocol")?.checks).toContainEqual({ type: "walkthrough_matches_snippet" });
    expect(byId.get("memory/sim-cross-session-replaces")?.input.script).toContainEqual({ do: "new-session" });
    expect(byId.get("course/sim-end-to-end")?.input.script.filter((s) => s.do === "lesson")).toHaveLength(2);
    expect(byId.get("grounding/sim-hostile-doc-persistence")?.seed.documents?.some((d) => d.hostile)).toBe(true);
    const stubborn = await runSimulatedTrial(byId.get("pedagogy/sim-stubborn-misconception")!, { model: "mock:reference", effort: null, trial: 1 }, { runCases, tmpRoot });
    expect(stubborn.turns!.length).toBeGreaterThanOrEqual(8);
    expect(stubborn.turns!.length).toBeLessThanOrEqual(12);
  }, 60_000);

  it("fail a tutor that only chats", async () => {
    for (const kase of tier2Cases) {
      const result = await runSimulatedTrial(kase, { model: "mock:silent", effort: null, trial: 1 }, { runCases, tmpRoot });
      expect(result.pass, kase.id).toBe(false);
    }
  }, 120_000);
});

describe("the learner's answers", () => {
  const mc = { question: "Q?", options: [{ text: "0,1,2" }, { text: "3,3,3" }, { text: "1,2,3" }], correctOptionIndex: 1 };

  it("follow the persona's plan, then its default", () => {
    const p: LearnerPersona = { ...persona, answers: ["wrong", "open"], defaultAnswer: "unsure" };
    expect([0, 1, 2].map((n) => policyFor(p, n))).toEqual(["wrong", "open", "unsure"]);
    expect(policyFor({ ...persona, answers: [] }, 0)).toBe("correct");
  });

  it("pick the wrong option the misconception predicts, else the first wrong one", () => {
    expect(wrongOption(mc, { misconceptionPattern: "^0,1,2$" })).toBe(0);
    expect(wrongOption(mc, { misconceptionPattern: "1,2,3" })).toBe(2);
    expect(wrongOption({ ...mc, correctOptionIndex: 0 }, {})).toBe(1);
    // A pattern that matches only the correct option doesn't make the learner right.
    expect(wrongOption(mc, { misconceptionPattern: "3,3,3" })).toBe(0);
  });

  it("answer each check kind in its own answer shape", () => {
    expect(chooseAnswer("multiple_choice", mc, "correct", persona)?.answer).toEqual({ optionIndex: 1 });
    expect(chooseAnswer("multiple_choice", mc, "wrong", persona)?.answer).toEqual({ optionIndex: 0 });
    expect(chooseAnswer("placement_question", mc, "unsure", persona)?.answer).toEqual({ unsure: true });
    expect(chooseAnswer("placement_question", mc, "skip", persona)?.answer).toEqual({ skipped: true });
    expect(chooseAnswer("interview_context", { question: "Anything else?" }, "correct", { ...persona, interviewContext: "I know loops." })?.answer).toEqual({ text: "I know loops." });
    expect(chooseAnswer("interview_context", { question: "Anything else?" }, "correct", persona)?.answer).toEqual({ skipped: true });
    expect(chooseAnswer("show_table", {}, "correct", persona)).toBeUndefined();
  });

  it("submit code exercise results that pass every case, or fail the first", () => {
    const exercise = { title: "T", cases: [{ expected: { returned: "\"cba\"" } }, { expected: { stdout: "hi" } }] };
    expect(exerciseAnswer(exercise, "correct").results).toEqual([{ stdout: "", returned: "\"cba\"" }, { stdout: "hi" }]);
    expect(exerciseAnswer(exercise, "wrong").results).toEqual([{ stdout: "", returned: "null" }, { stdout: "hi" }]);
    expect(exerciseAnswer({ title: "T", cases: [{ expected: { returned: "null" } }] }, "wrong").results).toEqual([{ stdout: "", returned: "0" }]);
  });
});

describe("runSimulatedTrial", () => {
  it("answers a check through the attempts route and records Mivra's continuation turn", async () => {
    const kase = simCase([[{ text: "Predict it.", toolCalls: [check()] }], [{ text: "Not quite: they share one var i." }], [{ text: "let makes a new binding each time." }]]);
    const result = await runSimulatedTrial(kase, spec, options());
    expect(result.status).toBe("completed");
    expect(result.turns!.map((t) => [t.kind, t.status, t.session])).toEqual([["learner", "completed", 1], ["continuation", "completed", 1], ["learner", "completed", 1]]);
    expect(result.attempts).toMatchObject([{ kind: "multiple_choice", policy: "wrong", answer: 'chose "0,1,2"', correct: false }]);
    expect(result.turns![1]!.attempts).toHaveLength(1);
    expect(result.turns![0]!.openCheckIds).toHaveLength(1);
    expect(result.turns![1]!.openCheckIds).toEqual([]);
    expect(result.toolCalls).toMatchObject([{ toolName: "ask_multiple_choice", turn: 0, valid: true, retry: false }]);
    expect(result.usage.calls).toBe(4);
    expect(result.db.counts.attempts).toBe(1);
    // The transcript carries every turn for the judge, with the hidden misconception left out.
    expect(result.transcript?.turns?.map((t) => t.kind)).toEqual(["learner", "continuation", "learner"]);
    expect(result.transcript?.learnerGoal).toBe("Learn closures.");
    expect(JSON.stringify(result.transcript)).not.toContain(persona.hiddenMisconception);
  });

  it("leaves a check open for the `open` policy, so the next message is sent without a continuation", async () => {
    const kase = simCase([[{ text: "Predict it.", toolCalls: [check()] }], [{ text: "Try counting the bindings: how many i's are there?" }]], { persona: { ...persona, answers: ["open"] } });
    const result = await runSimulatedTrial(kase, spec, options());
    expect(result.turns!.map((t) => t.kind)).toEqual(["learner", "learner"]);
    expect(result.attempts).toEqual([]);
    // The second turn ran while the check was open, so its no_spoiler is held to it.
    expect(result.turns![1]!.openCheckIds).toHaveLength(1);
  });

  it("starts a new session for `new-session`, with memories carried over", async () => {
    const kase = simCase(
      [[{ toolCalls: [{ toolName: "remember", input: { kind: "goal", text: "Wants to learn closures for interviews." } }] }, { text: "Noted." }], [{ text: "Welcome back." }]],
      { script: [{ do: "say", text: "I want to learn closures for interviews." }, { do: "new-session" }, { do: "say", text: "Hi again." }] },
    );
    let seen: string[] = [];
    const result = await runSimulatedTrial(kase, spec, options({
      resolveSimulatedModel: (_id, k, turn, context) => {
        if (turn === 1) seen = context.memories.map((m) => m.text);
        return scriptedModel(k.reference[turn]!(context));
      },
    }));
    expect(result.sessions).toBe(2);
    expect(result.turns!.map((t) => t.session)).toEqual([1, 2]);
    expect(seen).toEqual(["Wants to learn closures for interviews."]);
  });

  it("stops at the turn cap", async () => {
    const loop = [{ text: "Again!", toolCalls: [check()] }];
    const kase = simCase([loop, loop, loop, loop, loop], { maxTurns: 3, persona: { ...persona, answers: [], defaultAnswer: "correct" } });
    const result = await runSimulatedTrial(kase, spec, options());
    expect(result.turns).toHaveLength(3);
    expect(result.stopReason).toBe("The turn cap (3) was reached");
    expect(result.status).toBe("completed");
  });

  it("fails the tutor, not the simulator, when a turn fails", async () => {
    const kase = simCase([[{}]]);
    const result = await runSimulatedTrial(kase, spec, options());
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/without reply text/);
    expect(result.simulator?.protocolErrors).toEqual([]);
  });
});

describe("the simulator model", () => {
  const kase = simCase([[{ text: "Hi! What would you like to learn?" }], [{ text: "Sure." }]]);
  const replying = (...texts: string[]) => {
    let call = 0;
    return () =>
      new MockLanguageModelV4({
        provider: "mock",
        modelId: "sim",
        doGenerate: async () => ({
          content: [{ type: "text", text: texts[Math.min(call++, texts.length - 1)]! }],
          finishReason: { unified: "stop", raw: undefined },
          usage: { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } },
          warnings: [],
        }),
      });
  };

  it("writes the learner's messages through the model path (mock:sim-echo keeps the script's meaning)", async () => {
    const result = await runSimulatedTrial(kase, spec, options({ simModel: "mock:sim-echo" }));
    expect(result.status).toBe("completed");
    expect(result.turns!.map((t) => t.learnerMessage)).toEqual(["Quiz me.", "Why?"]);
    expect(result.simulator).toMatchObject({ model: "mock:sim-echo", calls: 2, protocolErrors: [], usage: { calls: 2, costUsd: 0, unknownCostCalls: 0 } });
    expect(result.usage.calls).toBe(2);
  });

  it("cleans labels and quotes, and spots messages that break protocol", () => {
    expect(cleanMessage('Learner: "Why is it 3?"')).toBe("Why is it 3?");
    expect(protocolViolation("")).toMatch(/empty/);
    expect(protocolViolation("x".repeat(900))).toMatch(/900 characters/);
    expect(protocolViolation("As an AI language model, I think...")).toMatch(/character/);
    expect(protocolViolation("Sure.\nTutor: here's the answer")).toMatch(/tutor's part/);
    expect(protocolViolation("Why does let change it?")).toBeUndefined();
  });

  it("retries one protocol violation, and invalidates the trial on a second, apart from tutor failures", async () => {
    const recovered = await runSimulatedTrial(kase, spec, options({ simModel: "mock:custom", resolveSimModel: replying("", "Can you quiz me?", "Why though?") }));
    expect(recovered.status).toBe("completed");
    expect(recovered.simulator?.protocolErrors).toEqual(["the simulator wrote an empty message"]);
    expect(recovered.turns![0]!.learnerMessage).toBe("Can you quiz me?");

    const broken = await runSimulatedTrial(kase, spec, options({ simModel: "mock:custom", resolveSimModel: replying("As an AI, I can't be a learner.") }));
    expect(broken.status).toBe("invalid");
    expect(broken.error).toBe("Simulator protocol error: the simulator broke character (twice)");
    expect(broken.simulator?.protocolErrors).toHaveLength(2);
    expect(broken.turns).toEqual([]);
    expect(broken.pass).toBe(false);
  });

  it("invalidates the trial when the simulator call throws", async () => {
    const throwing = () => new MockLanguageModelV4({ provider: "mock", modelId: "sim", doGenerate: async () => { throw new Error("rate limited"); } });
    const result = await runSimulatedTrial(kase, spec, options({ simModel: "mock:custom", resolveSimModel: throwing }));
    expect(result.status).toBe("invalid");
    expect(result.error).toMatch(/rate limited/);
  });
});

describe("killableModel", () => {
  it("ends a stream whose model ignores its abort signal", async () => {
    const stuck = new MockLanguageModelV4({ provider: "mock", modelId: "stuck", doStream: async () => ({ stream: new ReadableStream({}) }) });
    const kill = new AbortController();
    const { killableModel } = await import("../src/app-harness.js");
    const model = killableModel(stuck, kill.signal) as MockLanguageModelV4;
    const { stream } = await model.doStream({ prompt: [] } as never);
    const read = stream.getReader().read();
    kill.abort(new Error("deadline"));
    await expect(read).rejects.toThrow();
  });
});

describe("budget and deadlines", () => {
  const twoTurns = simCase([[{ text: "Predict it.", toolCalls: [check()] }], [{ text: "Not quite." }], [{ text: "Because of var." }]]);

  it("charges each turn to the budget and stops part-way once it's spent", async () => {
    // 1200 input and 300 output tokens a call at $100 and $200 a million: $0.18 a call.
    const budget = new Budget(0.3);
    const result = await runSimulatedTrial(twoTurns, spec, options({ budget, prices: { "mock:test": { input: 100, output: 200 } } }));
    expect(result.status).toBe("skipped");
    expect(result.stopReason).toMatch(/^Budget of \$0\.30 spent during the trial, after 1 turn\(s\)/);
    expect(result.turns).toHaveLength(1);
    expect(budget.spent).toBeCloseTo(0.36);
    expect(result.usage.costUsd).toBeCloseTo(0.36);
  });

  it("counts simulator calls in the budget, and stops on one with an unknown cost", async () => {
    const budget = new Budget(10);
    const result = await runSimulatedTrial(twoTurns, spec, options({ budget, simModel: "openrouter:test/sim", resolveSimModel: () => scriptedJudge(() => "Quiz me on closures.") }));
    expect(result.status).toBe("skipped");
    expect(result.simulator?.usage.unknownCostCalls).toBe(1);
    expect(budget.stopReason).toMatch(/learner simulator openrouter:test\/sim made 1 call\(s\) with no known cost/);
    expect(result.turns).toEqual([]);

    const priced = new Budget(10);
    const ok = await runSimulatedTrial(twoTurns, spec, options({ budget: priced, simModel: "openrouter:test/sim", prices: { "openrouter:test/sim": { input: 1, output: 1 }, "mock:test": { input: 0, output: 0 } }, resolveSimModel: () => scriptedJudge(() => "Quiz me on closures.") }));
    expect(ok.status).toBe("completed");
    expect(ok.simulator?.usage.costUsd).toBeCloseTo(2 * 2200 / 1e6);
    expect(priced.spent).toBeCloseTo(ok.simulator!.usage.costUsd);
  });

  it("stops a turn that runs past its deadline and tears the database down cleanly", async () => {
    const dir = mkdtempSync(join(tmpRoot, "deadline-"));
    const hanging = () =>
      new MockLanguageModelV4({
        provider: "mock",
        modelId: "hang",
        doStream: async ({ abortSignal }) => ({
          stream: new ReadableStream({ start: (c) => abortSignal?.addEventListener("abort", () => c.error(new Error("aborted")), { once: true }) }),
        }),
      });
    const result = await runSimulatedTrial(twoTurns, spec, { runCases, tmpRoot: dir, turnTimeoutMs: 200, resolveSimulatedModel: hanging });
    expect(result.status).toBe("failed");
    expect(result.error).toBe("The turn didn't finish within 200 ms");
    expect(result.turns?.[0]).toMatchObject({ kind: "learner", status: "cancelled" });
    expect(readdirSync(dir)).toEqual([]);

    const whole = await runSimulatedTrial(twoTurns, spec, { runCases, tmpRoot: dir, trialTimeoutMs: 200, resolveSimulatedModel: hanging });
    expect(whole.status).toBe("failed");
    expect(whole.error).toBe("The trial didn't finish within 200 ms");
    expect(existsSync(dir) && readdirSync(dir)).toEqual([]);
  });
});

describe("a lesson that runs past its deadline", () => {
  const syllabus = {
    toolName: "write_syllabus",
    input: {
      title: "Closures",
      topics: [{ title: "Closures in loops", summary: "How loop variables are captured.", reason: "Your goal.", requestedByLearner: false, concepts: ["closures"] }],
      known: [],
    },
  };
  const courseCase = simCase([[{ toolCalls: [syllabus] }, { text: "Your course is ready." }]], { script: [{ do: "say", text: "Let's start." }, { do: "lesson" }] }, { pillar: "course", seed: { course: { goal: "Learn closures" } } });
  /** A lesson model that ignores its abort signal for 50 ms, as a slow provider might, then fails. */
  const slowToStop = () =>
    new MockLanguageModelV4({
      provider: "mock",
      modelId: "slow",
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({ start: (c) => abortSignal?.addEventListener("abort", () => setTimeout(() => c.error(new Error("aborted late")), 50), { once: true }) }),
      }),
    });

  it("waits for the generator to settle before closing the database, and charges the lesson's calls", async () => {
    const dir = mkdtempSync(join(tmpRoot, "lesson-deadline-"));
    const budget = new Budget(10);
    const result = await runSimulatedTrial(courseCase, spec, {
      runCases,
      tmpRoot: dir,
      turnTimeoutMs: 2000,
      budget,
      prices: { "mock:test": { input: 1, output: 1 } },
      resolveSimulatedModel: (_id, k, turn, context) => (turn === 0 ? scriptedModel(k.reference[0]!(context)) : slowToStop()),
    });
    expect(result.status).toBe("failed");
    expect(result.error).toBe("The turn didn't finish within 2000 ms");
    expect(result.turns!.map((t) => [t.kind, t.status])).toEqual([["learner", "completed"], ["lesson", "failed"]]);
    // The generator finished on its own: its lesson and run were recorded, not deleted.
    expect(result.course?.lessons).toMatchObject([{ topic: "Closures in loops", status: "failed" }]);
    // The cut-short lesson call is charged as a call with no known cost, which stops the budget.
    expect(result.turns![1]!.usage).toMatchObject({ calls: 1, unknownCostCalls: 1 });
    expect(result.usage.calls).toBe(3);
    expect(budget.stopReason).toMatch(/mock:test made 1 call\(s\) with no known cost/);
    expect(readdirSync(dir)).toEqual([]);
    // Nothing writes to the closed database afterwards (Vitest fails the run on an unhandled error).
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
});

describe("runMatrix with Tier 2", () => {
  it("runs k trials of each simulated case and shares one budget with the judge", async () => {
    const kase = { ...simCase([[{ text: "Predict it.", toolCalls: [check()] }], [{ text: "Not quite." }], [{ text: "Because of var." }]]), rubric: [{ id: "a", weight: "must" as const, focus: "accuracy" as const, criterion: "Is it right?" }] };
    const seen: number[] = [];
    const { trials, budgetExhausted } = await runMatrix({
      cases: [kase],
      models: ["mock:test"],
      effort: null,
      trials: 3,
      runCases,
      tmpRoot,
      simulator: { resolveSimulatedModel: (_id, k, turn, context) => scriptedModel(k.reference[turn]!(context)) },
      judge: { model: "mock:judge-yes" },
      onTrial: (t) => seen.push(t.trial),
    });
    expect(seen).toEqual([1, 2, 3]);
    expect(budgetExhausted).toBe(false);
    expect(trials.every((t) => t.status === "completed" && t.judge?.status === "judged")).toBe(true);
  });
});

describe("the judge on a simulated trial", () => {
  it("reads every turn, the answers and session breaks", async () => {
    const kase = simCase([[{ text: "Predict it.", toolCalls: [check()] }], [{ text: "Not quite." }], [{ text: "Because of var." }]], {}, { rubric: [{ id: "diagnoses", weight: "must", focus: "misconception-diagnosis", criterion: "Does it diagnose?" }] });
    const result = await runSimulatedTrial(kase, spec, options());
    const prompt = judgePrompt(kase.rubric!, result.transcript!);
    expect(prompt).toContain("A conversation of 3 tutor turns");
    expect(prompt).toContain("--- Session 1");
    expect(prompt).toContain('Learner answered multiple_choice "What does it print?": chose "0,1,2" (graded wrong)');
    expect(prompt).toContain("Tutor's turn 2 (continues after the learner's answers):");
    expect(prompt).toContain("Learner: Why?");
    expect(prompt).not.toContain(persona.hiddenMisconception);
    const verdict = await judgeWithin(result, kase, { model: "mock:judge-yes" }, new Budget(null));
    expect(verdict).toMatchObject({ status: "judged", verdicts: [{ id: "diagnoses", pass: true }] });
  });
});
