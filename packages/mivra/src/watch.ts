import { lstatSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { join, relative } from "node:path";

/**
 * Directories ignored by `mivra check --watch`: version control, dependency trees and common build/cache folders.
 * Skipping them before attaching watchers also avoids exhausting inotify watch limits on Linux.
 */
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  "out",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".venv",
  "venv",
  "coverage",
]);

/** Upper bound on watched subdirectories so a huge tree can't exhaust OS file-watch handles. */
const MAX_WATCHED_DIRS = 2_000;

/** Whether a single file or directory name is ignored by watch mode. */
export function isIgnoredEntry(name: string): boolean {
  if (!name) return false;
  if (IGNORED_DIRS.has(name)) return true;
  if (name === ".DS_Store" || name.endsWith("~") || name.endsWith(".swp") || name.endsWith(".swo") || name.endsWith(".tmp")) return true;
  if (name.startsWith("#") && name.endsWith("#")) return true;
  return false;
}

/** Whether a path relative to the project root falls inside an ignored directory or matches an ignored file. */
export function isIgnoredPath(relativePath: string): boolean {
  if (!relativePath || relativePath === ".") return false;
  return relativePath.split(/[/\\]+/).some((segment) => segment !== "" && isIgnoredEntry(segment));
}

export interface DirectoryWatcher {
  close(): void;
}

export interface WatchDirectoryOptions {
  /** Maximum number of directories to watch before warning and skipping deeper ones. */
  maxDirs?: number;
  /** Called at most once per reason when watch coverage is incomplete. */
  onWarning?: (message: string) => void;
}

/**
 * Watches `root` and its non-ignored subdirectories without following symlinks. Calls `onChange` with the path
 * relative to `root` whenever a non-ignored file or folder changes.
 */
export function watchDirectory(
  root: string,
  onChange: (relativePath: string) => void,
  { maxDirs = MAX_WATCHED_DIRS, onWarning }: WatchDirectoryOptions = {},
): DirectoryWatcher {
  const watchers = new Map<string, FSWatcher>();
  let closed = false;
  let warnedLimit = false;
  let warnedError = false;

  const warnLimit = () => {
    if (warnedLimit) return;
    warnedLimit = true;
    onWarning?.(`Watch limit reached (${maxDirs} directories); changes in deeper folders may not trigger automatic re-runs.`);
  };

  const warnError = () => {
    if (warnedError) return;
    warnedError = true;
    onWarning?.(`Couldn't watch all directories in ${root}; some file changes may not trigger automatic re-runs.`);
  };

  const removeDir = (dir: string) => {
    const existing = watchers.get(dir);
    if (!existing) return;
    watchers.delete(dir);
    try {
      existing.close();
    } catch {
      // Already closed.
    }
  };

  const addDir = (dir: string) => {
    if (closed || watchers.has(dir)) return;
    if (watchers.size >= maxDirs) {
      warnLimit();
      return;
    }
    let watcher: FSWatcher;
    try {
      watcher = watch(dir, { persistent: true }, (_event, filename) => {
        if (closed) return;
        if (typeof filename === "string" && filename.length > 0) {
          if (isIgnoredEntry(filename)) return;
          const full = join(dir, filename);
          const rel = relative(root, full);
          if (isIgnoredPath(rel)) return;
          try {
            const stat = lstatSync(full);
            if (!stat.isSymbolicLink() && stat.isDirectory()) addTree(full);
          } catch {
            // The entry was deleted or renamed away; drop its watcher if it was a directory.
            removeDir(full);
          }
          onChange(rel);
          return;
        }
        const rel = relative(root, dir);
        if (!isIgnoredPath(rel)) onChange(rel || ".");
      });
    } catch {
      warnError();
      return;
    }
    watcher.on("error", () => removeDir(dir));
    watchers.set(dir, watcher);
  };

  const addTree = (dir: string) => {
    if (closed) return;
    if (watchers.size >= maxDirs) {
      warnLimit();
      return;
    }
    addDir(dir);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (closed) return;
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (isIgnoredEntry(entry.name)) continue;
      if (watchers.size >= maxDirs) {
        warnLimit();
        return;
      }
      addTree(join(dir, entry.name));
    }
  };

  addTree(root);

  return {
    close() {
      closed = true;
      for (const watcher of watchers.values()) {
        try {
          watcher.close();
        } catch {
          // Already closed.
        }
      }
      watchers.clear();
    },
  };
}

export interface WatchScheduler {
  /** Schedules a debounced run, or queues one follow-up run if a run is already in flight. */
  trigger(): void;
  /** Runs once immediately without debouncing (e.g. the initial check on startup). */
  runNow(): Promise<void>;
  /** Stops scheduling new runs and cancels any pending debounce timer. */
  stop(): void;
  /** Resolves once any currently in-flight run has finished. */
  waitForIdle(): Promise<void>;
}

/**
 * Serialises debounced check runs so rapid file saves coalesce into one run and a run in flight never overlaps
 * with another. If changes arrive while a run is in flight, one debounced follow-up run is scheduled once it finishes.
 */
export function createWatchScheduler({
  debounceMs,
  run,
}: {
  debounceMs: number;
  run: () => Promise<void>;
}): WatchScheduler {
  let running = false;
  let pending = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;

  const schedule = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void execute();
    }, debounceMs);
  };

  const execute = async () => {
    if (stopped || running) return;
    running = true;
    pending = false;
    const current = (async () => {
      try {
        await run();
      } finally {
        running = false;
        if (!stopped && pending) {
          pending = false;
          schedule();
        }
      }
    })();
    inFlight = current;
    await current;
    if (inFlight === current) inFlight = undefined;
  };

  return {
    trigger() {
      if (stopped) return;
      if (running) {
        pending = true;
        return;
      }
      schedule();
    },
    async runNow() {
      if (stopped) return;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (running) {
        pending = true;
        await inFlight;
        return;
      }
      await execute();
    },
    stop() {
      stopped = true;
      pending = false;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    async waitForIdle() {
      await inFlight;
    },
  };
}
