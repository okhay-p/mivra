import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWatchScheduler, isIgnoredEntry, isIgnoredPath, watchDirectory } from "../src/watch.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("watch ignore rules", () => {
  it("ignores version control, dependencies, build artifacts and editor swap files", () => {
    for (const path of [
      ".git",
      ".git/HEAD",
      "node_modules/pkg/index.js",
      "dist/bundle.js",
      "build/mycc",
      "target/debug/app",
      "src/__pycache__/mod.cpython-312.pyc",
      "src/main.py.swp",
      "src/main.c~",
      ".DS_Store",
    ]) {
      expect(isIgnoredPath(path), path).toBe(true);
    }
    expect(isIgnoredEntry("#autosave#")).toBe(true);
  });

  it("keeps ordinary source files and .mivra.json", () => {
    for (const path of ["src/main.ts", "main.py", "lib/parser.rs", ".mivra.json", "Makefile"]) {
      expect(isIgnoredPath(path), path).toBe(false);
    }
  });
});

describe("createWatchScheduler", () => {
  it("coalesces rapid triggers within the debounce window into one run", async () => {
    vi.useFakeTimers();
    let runs = 0;
    const scheduler = createWatchScheduler({
      debounceMs: 500,
      run: async () => {
        runs++;
      },
    });

    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(200);
    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(200);
    scheduler.trigger();
    expect(runs).toBe(0);

    await vi.advanceTimersByTimeAsync(500);
    expect(runs).toBe(1);
    scheduler.stop();
  });

  it("never overlaps an in-flight run and schedules one debounced follow-up run", async () => {
    vi.useFakeTimers();
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    let finishFirst: (() => void) | undefined;

    const scheduler = createWatchScheduler({
      debounceMs: 250,
      run: async () => {
        runs++;
        active++;
        maxActive = Math.max(maxActive, active);
        if (runs === 1) {
          await new Promise<void>((resolve) => {
            finishFirst = resolve;
          });
        }
        active--;
      },
    });

    const initial = scheduler.runNow();
    expect(runs).toBe(1);
    expect(active).toBe(1);

    // Multiple file changes while run 1 is in flight must not start a concurrent run.
    scheduler.trigger();
    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toBe(1);
    expect(maxActive).toBe(1);

    // Finishing run 1 schedules a single debounced follow-up run.
    finishFirst!();
    await initial;
    expect(runs).toBe(1);

    await vi.advanceTimersByTimeAsync(250);
    await scheduler.waitForIdle();
    expect(runs).toBe(2);
    expect(maxActive).toBe(1);
    scheduler.stop();
  });

  it("cancels pending runs on stop", async () => {
    vi.useFakeTimers();
    let runs = 0;
    const scheduler = createWatchScheduler({
      debounceMs: 300,
      run: async () => {
        runs++;
      },
    });

    scheduler.trigger();
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toBe(0);
  });
});

describe("watchDirectory", () => {
  it("warns once when the watched directory limit is reached", () => {
    const root = mkdtempSync(join(tmpdir(), "mivra-watch-limit-"));
    try {
      mkdirSync(join(root, "a"), { recursive: true });
      mkdirSync(join(root, "b"), { recursive: true });
      mkdirSync(join(root, "c"), { recursive: true });
      const warnings: string[] = [];
      const watcher = watchDirectory(root, () => {}, {
        maxDirs: 2,
        onWarning: (msg) => warnings.push(msg),
      });
      watcher.close();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("Watch limit reached (2 directories)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
