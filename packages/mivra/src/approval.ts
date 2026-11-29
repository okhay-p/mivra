import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * Which commands this computer agreed to run for a checkout (ADR-016). `.mivra.json` is meant to be committed, so a
 * clone or a pull can bring one the learner never wrote: `mivra check` runs its commands only when this record, kept
 * in the data dir (outside every repository), says the learner approved exactly these, for exactly this folder.
 */

export const APPROVALS_FILE = "approved-commands.json";

/** What an approval covers: the course and both commands, as `.mivra.json` holds them. */
export type Approved = { course: string; run: string; runOutput?: string };

const Record = z.object({ course: z.string(), run: z.string(), runOutput: z.string().optional(), approvedAt: z.string() });
const File = z.object({ checkouts: z.record(z.string(), Record) });
type File = z.infer<typeof File>;

/** The folder holding `.mivra.json`, with links resolved, so the same checkout always has the same key. */
export const checkoutKey = (dir: string) => realpathSync(dir);

/** Reads the file; one that's missing or damaged approves nothing, so it fails closed. */
function read(dataDir: string): File {
  try {
    const parsed = File.safeParse(JSON.parse(readFileSync(join(dataDir, APPROVALS_FILE), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or not JSON.
  }
  return { checkouts: {} };
}

/** Whether the learner approved exactly this course and these commands for this checkout. */
export function isApproved(dataDir: string, dir: string, wanted: Approved): boolean {
  const record = read(dataDir).checkouts[checkoutKey(dir)];
  return record !== undefined && record.course === wanted.course && record.run === wanted.run && record.runOutput === wanted.runOutput;
}

/** Records the learner's approval for this checkout, replacing any earlier one for it. */
export function approve(dataDir: string, dir: string, approved: Approved) {
  const file = read(dataDir);
  file.checkouts[checkoutKey(dir)] = {
    course: approved.course,
    run: approved.run,
    ...(approved.runOutput !== undefined ? { runOutput: approved.runOutput } : {}),
    approvedAt: new Date().toISOString(),
  };
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, APPROVALS_FILE);
  // Written whole to a private temp file and renamed over the old one, so a reader never sees half a file.
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** A command as it's shown to be approved: control characters escaped, so the text can't redraw the terminal. */
export const shown = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
