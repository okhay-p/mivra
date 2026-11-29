import { createHash } from "node:crypto";
import type { DistillationView, SkipReason, VaultFile, VaultImportResult } from "@mivra/protocol";
import { DuplicateImportName, StaleSnapshot, type NoteStore, type PreparedNote, type VaultImportRow } from "../store/note-store.js";
import { isMivraGenerated, noteKey, parseNote } from "./parse.js";
import { resolveGraph } from "./resolve.js";
import { cleanVaultPath, type SkippedFile } from "./vault-path.js";

export { cleanVaultPath, resolveGraph, type SkippedFile };

/**
 * Turns the files a client sent into a snapshot of the vault and stores it (ADR-014). No model runs here: the
 * same files always give the same notes, links and tags.
 */

/** Most links and tags one request can write across all its notes, on top of each note's own limit. */
export const MAX_VAULT_LINKS = 200_000;
export const MAX_VAULT_TAGS = 100_000;
/** How many skipped paths a result lists; the rest are only counted. */
const MAX_SKIPPED_LISTED = 20;

export type ImportOutcome =
  | { ok: true; result: VaultImportResult }
  | { ok: false; kind: "duplicate_name" | "not_found" | "conflict"; message: string };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function importView(row: VaultImportRow, distillation: DistillationView): VaultImportResult["import"] {
  return { id: row.id, name: row.name, source: row.source, noteCount: row.noteCount, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), distillation };
}

/** Called once a vault is stored: starts distilling its changed notes (ADR-014) and says where that stands. */
export type AfterImport = (importId: string) => DistillationView;

/** How long parsing runs before letting other requests (such as a streaming reply) through. */
const YIELD_EVERY_MS = 20;
export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Sorts the files into notes to write, notes unchanged since the last import, and skipped paths. Parsing a large
 * vault takes seconds, so it pauses between notes to keep the server responsive.
 */
async function prepare(files: VaultFile[], previous: Map<string, string>) {
  let slice = performance.now();
  const skipped: SkippedFile[] = [];
  const seen = new Set<string>();
  const write: PreparedNote[] = [];
  const keep: string[] = [];
  let links = 0;
  let tags = 0;
  let truncated = false;
  for (const file of files) {
    if (performance.now() - slice > YIELD_EVERY_MS) {
      await yieldToEventLoop();
      slice = performance.now();
    }
    const cleaned = cleanVaultPath(file.path);
    if ("reason" in cleaned) {
      skipped.push({ path: file.path, reason: cleaned.reason });
      continue;
    }
    // Mivra's own export dropped into the vault (vault-export.ts): its files aren't the learner's notes.
    if (isMivraGenerated(file.text)) {
      skipped.push({ path: file.path, reason: "generated" });
      continue;
    }
    // Two paths that differ only in case are the same file on macOS and Windows.
    const key = cleaned.path.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ path: file.path, reason: "duplicate" });
      continue;
    }
    seen.add(key);
    const hash = sha256(file.text);
    if (previous.get(cleaned.path) === hash) {
      keep.push(cleaned.path);
      continue;
    }
    const parsed = parseNote(cleaned.path, file.text);
    if (links + parsed.links.length > MAX_VAULT_LINKS) {
      parsed.links = parsed.links.slice(0, Math.max(0, MAX_VAULT_LINKS - links));
      parsed.truncated = true;
    }
    if (tags + parsed.tags.length > MAX_VAULT_TAGS) {
      parsed.tags = parsed.tags.slice(0, Math.max(0, MAX_VAULT_TAGS - tags));
      parsed.truncated = true;
    }
    links += parsed.links.length;
    tags += parsed.tags.length;
    truncated ||= parsed.truncated;
    write.push({
      path: cleaned.path,
      hash,
      body: file.text,
      titleKey: noteKey(parsed.title),
      aliasKeys: [...new Set(parsed.aliases.map(noteKey).filter(Boolean))],
      parsed,
    });
  }
  return { snapshot: { write, keep }, skipped, truncated };
}

/**
 * Re-imports of one import, in the order they arrived, per store. Preparing yields to the event loop, so without this
 * two re-imports of the same vault could each compare against the notes as they were before the other, and the slower
 * would write a snapshot matching neither upload (keeping notes the other removed, or removing notes it added).
 */
const reimports = new WeakMap<NoteStore, Map<string, Promise<unknown>>>();

function serialized<T>(store: NoteStore, importId: string, task: () => Promise<T>): Promise<T> {
  let queues = reimports.get(store);
  if (!queues) reimports.set(store, (queues = new Map()));
  const before = queues.get(importId) ?? Promise.resolve();
  const run = before.then(task, task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(importId, settled);
  void settled.then(() => {
    if (queues.get(importId) === settled) queues.delete(importId);
  });
  return run;
}

/**
 * Starts a new import from a vault's files, or replaces an existing import's notes with them when `importId` is given.
 * `alreadySkipped` lists files a caller left out before this, such as a zip's attachments, to report with the rest.
 * Re-imports of one import run one at a time, and each stores its snapshot only if the import's notes are still those
 * it compared against, so overlapping uploads always leave exactly one of them.
 */
export async function importVault(
  store: NoteStore,
  input: { name: string; files: VaultFile[] } | { importId: string; files: VaultFile[] },
  alreadySkipped: SkippedFile[] = [],
  after: AfterImport,
): Promise<ImportOutcome> {
  if ("importId" in input) return serialized(store, input.importId, () => importOnce(store, input, alreadySkipped, after));
  return importOnce(store, input, alreadySkipped, after);
}

async function importOnce(
  store: NoteStore,
  input: { name: string; files: VaultFile[] } | { importId: string; files: VaultFile[] },
  alreadySkipped: SkippedFile[],
  after: AfterImport,
): Promise<ImportOutcome> {
  const previous = "importId" in input ? store.noteHashes(input.importId) : new Map<string, string>();
  const { snapshot, skipped, truncated } = await prepare(input.files, previous);
  let stored;
  if ("importId" in input) {
    try {
      stored = store.replaceSnapshot(input.importId, { ...snapshot, basis: previous });
    } catch (error) {
      // Only something outside importVault could change the notes meanwhile; refuse rather than mix two snapshots.
      if (error instanceof StaleSnapshot) return { ok: false, kind: "conflict", message: "The import changed while it was being read. Try again." };
      throw error;
    }
    if (!stored) return { ok: false, kind: "not_found", message: "Import not found" };
  } else {
    try {
      stored = store.createImport(input.name, snapshot);
    } catch (error) {
      if (error instanceof DuplicateImportName) return { ok: false, kind: "duplicate_name", message: error.message };
      throw error;
    }
  }
  return {
    ok: true,
    result: {
      import: importView(stored.row, after(stored.row.id)),
      added: stored.added,
      updated: stored.updated,
      removed: stored.removed,
      unchanged: snapshot.keep.length,
      skippedCount: skipped.length + alreadySkipped.length,
      // Attachments and Mivra's own exported files are the least surprising, so they're listed last.
      skipped: [
        ...skipped.filter((f) => f.reason !== "generated"),
        ...alreadySkipped.filter((f) => f.reason !== "not_markdown"),
        ...alreadySkipped.filter((f) => f.reason === "not_markdown"),
        ...skipped.filter((f) => f.reason === "generated"),
      ].slice(0, MAX_SKIPPED_LISTED),
      truncated,
    },
  };
}
