import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelCatalog, RunCases } from "@mivra/server/eval-runtime";
import { afterAll, describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli.js";
import { defaultJudgeModel, modelFamily, unpinnedReason } from "../src/judge.js";
import { liveKeys, registryFor } from "../src/keys.js";
import { runTrial, scriptedModel } from "../src/runner.js";
import { benchCase } from "./support.js";

// No test here calls Google: models are scripted and keys are fake.
const tmpRoot = mkdtempSync(join(tmpdir(), "mivra-evals-google-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));
const runCases: RunCases = async ({ cases }) => cases.map(() => ({ stdout: "" }));

describe("google: models in the benchmark", () => {
  it("count as the google family, so a Gemini model is never its own judge", () => {
    expect(modelFamily("google:gemini-4-neon")).toBe("google");
    expect(modelFamily("openrouter:google/gemini-4-neon")).toBe("google");
    expect(modelFamily("custom:lab/gemini-4-neon")).toBe("google");
    expect(defaultJudgeModel(["google:gemini-4-neon"])).toEqual({ model: "openrouter:anthropic/claude-sonnet-5.5" });
    expect(unpinnedReason("google:gemini-4-neon")).toBeUndefined();
    expect(unpinnedReason("google:gemini-flash-latest")).toContain("floating alias");
  });

  it("parse from the command line, with a price for one the catalog doesn't list", () => {
    expect(parseArgs(["--models", "google:gemini-4-neon,mock:reference", "--price", "google:gemini-4-neon=1.25/10", "--effort", "high"])).toMatchObject({
      models: ["google:gemini-4-neon", "mock:reference"],
      prices: { "google:gemini-4-neon": { input: 1.25, output: 10 } },
      effort: "high",
    });
  });

  it("resolve through Mivra's registry with the Google key", () => {
    const model = registryFor({ google: "AIzaSy-test-key" }).languageModel("google:gemini-4-neon");
    expect(model.modelId).toBe("gemini-4-neon");
    expect(model.provider).toMatch(/^google/);
  });

  it("are priced from the catalog, and from --price when the catalog has none", async () => {
    const id = "google:gemini-4-neon";
    const spec = { model: id, effort: "high" as const, trial: 1 };
    const catalog: ModelCatalog = {
      list: async () => ({ models: [{ id, name: "Gemini 4 Neon", contextLength: 1048576, price: { input: 10, output: 20 }, reasoning: { efforts: ["low", "high"], defaultEffort: null } }], state: "fresh" }),
    };
    const fromCatalog = await runTrial(benchCase([]), spec, { resolveModel: () => scriptedModel([{ text: "Hi" }]), runCases, tmpRoot, catalog });
    expect(fromCatalog.status).toBe("completed");
    expect(fromCatalog.model).toBe(id);
    // One call of 1200 input and 300 output tokens: 1200 × $10/M + 300 × $20/M.
    expect(fromCatalog.usage).toMatchObject({ calls: 1, unknownCostCalls: 0 });
    expect(fromCatalog.usage.costUsd).toBeCloseTo(0.018, 6);

    const fromFlag = await runTrial(benchCase([]), spec, { resolveModel: () => scriptedModel([{ text: "Hi" }]), runCases, tmpRoot, prices: { [id]: { input: 10, output: 20 } } });
    expect(fromFlag.usage.costUsd).toBeCloseTo(0.018, 6);
  });
});

describe("live keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "mivra-evals-keys-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "credentials.json"), JSON.stringify({ keys: { google: "saved-google-key-1234", openrouter: "saved-openrouter-key" } }));

  it("come from the environment first, then from `mivra auth set`", () => {
    expect(liveKeys({ MIVRA_DATA_DIR: dir })).toEqual({ google: "saved-google-key-1234", openrouter: "saved-openrouter-key" });
    expect(liveKeys({ MIVRA_DATA_DIR: dir, GEMINI_API_KEY: "gemini-env-key" }).google).toBe("gemini-env-key");
    expect(liveKeys({ MIVRA_DATA_DIR: dir, GOOGLE_GENERATIVE_AI_API_KEY: "sdk-env-key" }).google).toBe("sdk-env-key");
    expect(liveKeys({ MIVRA_DATA_DIR: dir, GEMINI_API_KEY: "gemini-env-key", GOOGLE_GENERATIVE_AI_API_KEY: "sdk-env-key" }).google).toBe("gemini-env-key");
    expect(liveKeys({ MIVRA_DATA_DIR: join(dir, "missing"), OPENAI_API_KEY: "sk-env" })).toEqual({ openai: "sk-env" });
  });
});
