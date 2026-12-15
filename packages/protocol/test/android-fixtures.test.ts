import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ArtifactView, artifactKinds } from "../src/index.js";
import { buildArtifactViewFixtures, buildUiMessageFixtures } from "./android-fixtures.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = resolve(HERE, "../../../apps/android/app/src/test/resources/fixtures");

function syncOrCheck(filename: string, data: unknown) {
  const target = resolve(FIXTURES_DIR, filename);
  const expected = `${JSON.stringify(data, null, 2)}\n`;
  if (process.env.UPDATE_ANDROID_FIXTURES === "1") {
    mkdirSync(FIXTURES_DIR, { recursive: true });
    writeFileSync(target, expected, "utf8");
    return;
  }
  const actual = readFileSync(target, "utf8");
  expect(
    actual,
    `${filename} is out of date with @mivra/protocol. Run UPDATE_ANDROID_FIXTURES=1 pnpm --filter @mivra/protocol test android-fixtures`,
  ).toBe(expected);
}

describe("Android protocol contract fixtures (ADR-020)", () => {
  it("covers every registered ArtifactKind and validates every ArtifactView", () => {
    const artifacts = buildArtifactViewFixtures();
    const kinds = new Set(artifacts.map((a) => a.kind));
    for (const kind of Object.keys(artifactKinds)) {
      expect(kinds.has(kind as keyof typeof artifactKinds)).toBe(true);
    }
    for (const artifact of artifacts) {
      expect(() => ArtifactView.parse(artifact)).not.toThrow();
    }
  });

  it("matches the JSON fixtures committed in apps/android", () => {
    const artifacts = buildArtifactViewFixtures();
    const messages = buildUiMessageFixtures(artifacts);
    syncOrCheck("artifact-views.json", artifacts);
    syncOrCheck("ui-messages.json", messages);
  });
});
