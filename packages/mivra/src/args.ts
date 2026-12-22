import { parseArgs } from "node:util";
import { MemoryKind } from "@mivra/protocol";
import { providerIds, type ProviderId } from "../../server/src/credentials.js";
import type { SchemaTarget } from "./authoring.js";

export type Command =
  | { name: "start"; port?: number; open: boolean; detach: boolean }
  | { name: "stop" }
  | { name: "status" }
  | { name: "state"; json: boolean }
  | { name: "courses-list"; json: boolean }
  | { name: "courses-show"; id: string; json: boolean }
  | { name: "courses-create"; stdin: boolean; file?: string; source?: string; json: boolean }
  | { name: "roadmaps-list"; json: boolean }
  | { name: "roadmaps-show"; id: string; json: boolean }
  | { name: "roadmaps-create"; stdin: boolean; file?: string; source?: string; json: boolean }
  | { name: "memory-add"; kind: MemoryKind; text: string; concept?: string; replaces?: string; source?: string; json: boolean }
  | { name: "schema"; target: SchemaTarget }
  | { name: "auth-set"; provider: ProviderId; check: boolean }
  | { name: "auth-status" }
  | { name: "auth-remove"; provider: ProviderId }
  | { name: "auth-login"; newAccount: boolean; open: boolean }
  | { name: "auth-logout" }
  | { name: "import-obsidian"; folder: string; importName?: string }
  | { name: "link"; course?: string; run?: string; runOutput?: string; server?: string; local: boolean }
  | { name: "token" }
  | { name: "check"; timeoutS: number; dryRun: boolean; approve: boolean; watch: boolean }
  | { name: "uninstall"; deleteData: boolean | undefined }
  | { name: "help" }
  | { name: "version" };

export const USAGE = `Usage: mivra [command] [options]

Commands:
  start                    Start Mivra and open it in the browser (the default)
    --port <n>             Use this port, and fail if it's taken (default: 4096, or the next free one)
    --detach               Run in the background; stop it with \`mivra stop\`
    --no-open              Don't open the browser
  stop                     Stop Mivra running in the background
  status                   Say whether Mivra is running, and where
  state                    Show learner mastery, memories, courses, roadmaps and due reviews
    --json                 Output raw JSON
  courses list             List courses
    --json                 Output raw JSON
  courses show <id>        Show a course and its syllabus
    --json                 Output raw JSON
  courses create           Create an active course directly from a syllabus JSON payload
    --stdin | --file <p>   Read the JSON payload from stdin or a file
    --source <name>        Tag the creator shown in Mivra (default: "cli", e.g. "hermes")
    --json                 Output raw JSON
  roadmaps list            List learning roadmaps
    --json                 Output raw JSON
  roadmaps show <id>       Show a roadmap, its nodes and prerequisite edges
    --json                 Output raw JSON
  roadmaps create          Create an active roadmap directly from a DAG JSON payload
    --stdin | --file <p>   Read the JSON payload from stdin or a file
    --source <name>        Tag the creator shown in Mivra (default: "cli", e.g. "hermes")
    --json                 Output raw JSON
  memory add               Save a learner memory (goal, preference, misconception or known)
    --kind <kind>          goal | preference | misconception | known
    --text <text>          Short sentence about the learner
    --concept <name>       Concept name (required for misconception)
    --replaces <id>        Active memory id this entry replaces
    --source <name>        Tag the creator shown in Mivra (default: "cli", e.g. "hermes")
    --json                 Output raw JSON
  schema <target>          Print the JSON Schema for: course, roadmap, memory
  auth set <provider>      Save an API key (asks for it; or pipe it in)
    --no-check             Save without asking the provider whether the key works
  auth status              Show which providers have a key
  auth remove <provider>   Remove a saved key
  auth login chatgpt       Sign in with ChatGPT to use your Plus or Pro plan instead of a key
    --new-account          Sign in to a different account than last time
    --no-open              Print the sign-in address instead of opening the browser
  auth logout chatgpt      Sign out of ChatGPT
  import obsidian <folder> Import an Obsidian vault's notes into a running Mivra; run it again to re-import
    --name <name>          Name the import (default: the folder's name)
  link <course>            Link this folder to a project course, in .mivra.json (no secrets; safe to commit)
    --run <command>        How to run your program, e.g. "./build/mycc {input}": {input} becomes the path to a
                           file holding a case's input, which also comes on stdin. Runs without a shell
    --run-output <command> For cases that run your program's output (e.g. assembly): {output} is its path
  link --server <url>      Use the Mivra at this address (on another computer) for link and check. Asks for its
                           token (or pipe it in) and saves both in the data dir, never in .mivra.json
  link --local             Go back to the Mivra running on this computer
  token                    Print this Mivra's token, for \`mivra link --server\` on another computer
  check                    Run your program on the current milestone's cases and record the result in Mivra
    --timeout <seconds>    Time limit for each run (default: 10)
    --dry-run              List exactly what would be sent for review, without running or sending anything
    --approve              Approve the commands in .mivra.json for this folder without asking. Check runs only
                           commands you approved here: \`mivra link\` approves the ones it writes, and a
                           .mivra.json that's new here or changed (from a clone or a pull) needs approving again
    --watch                Watch the project folder and re-run check when files change
  uninstall                Stop Mivra and ask whether to delete its data, before you remove the package
    --delete-data          Delete the data without asking
    --keep-data            Keep the data without asking

Providers: ${providerIds.join(", ")}
Data lives in ~/.mivra, or MIVRA_DATA_DIR.`;

export class UsageError extends Error {}

/**
 * A remote Mivra's address for `--server`, as its origin: http(s) only, with nothing a token could leak through or
 * that Mivra wouldn't serve (a user name, a path, a query).
 */
export function serverUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UsageError(`--server needs an address such as https://mivra.example.ts.net, not "${input}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UsageError("--server needs an http:// or https:// address.");
  if (url.username || url.password) throw new UsageError("Leave the user name and password out of --server: Mivra asks for its token separately.");
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) throw new UsageError(`--server takes the address Mivra opens at, without a path: ${url.origin}`);
  return url.origin;
}

const provider = (value: string | undefined): ProviderId => {
  if (!value) throw new UsageError(`Name a provider: ${providerIds.join(", ")}.`);
  if (!providerIds.includes(value as ProviderId)) throw new UsageError(`Unknown provider "${value}". Use one of: ${providerIds.join(", ")}.`);
  return value as ProviderId;
};

/** Reads the command line. Throws UsageError for anything it doesn't understand. */
export function parseCommand(argv: string[]): Command {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      allowNegative: true,
      options: {
        port: { type: "string" },
        name: { type: "string" },
        run: { type: "string" },
        "run-output": { type: "string" },
        server: { type: "string" },
        local: { type: "boolean", default: false },
        timeout: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        approve: { type: "boolean", default: false },
        watch: { type: "boolean", default: false },
        detach: { type: "boolean", default: false },
        open: { type: "boolean", default: true },
        check: { type: "boolean", default: true },
        "new-account": { type: "boolean", default: false },
        "delete-data": { type: "boolean", default: false },
        "keep-data": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        stdin: { type: "boolean", default: false },
        file: { type: "string" },
        source: { type: "string" },
        kind: { type: "string" },
        text: { type: "string" },
        concept: { type: "string" },
        replaces: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) return { name: "help" };
  if (values.version) return { name: "version" };
  const [command = "start", sub, arg, ...rest] = positionals;
  const tooMany = (n: number) => {
    if (positionals.length > n) throw new UsageError(`Unexpected "${positionals[n]}".`);
  };
  const noServerFlags = () => {
    if (values.local || values.server !== undefined) {
      throw new UsageError("Choose which Mivra to talk to with `mivra link --server <url>` or `mivra link --local`, not on this command.");
    }
  };

  switch (command) {
    case "start": {
      tooMany(1);
      let port: number | undefined;
      if (values.port !== undefined) {
        port = Number(values.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError(`--port needs a port number from 1 to 65535, not "${values.port}".`);
      }
      return { name: "start", port, open: values.open, detach: values.detach };
    }
    case "stop":
    case "status":
      tooMany(1);
      return { name: command };
    case "state":
      tooMany(1);
      noServerFlags();
      return { name: "state", json: values.json };
    case "courses":
    case "course": {
      noServerFlags();
      if (sub === "list" || sub === undefined) {
        tooMany(2);
        return { name: "courses-list", json: values.json };
      }
      if (sub === "show") {
        if (!arg) throw new UsageError("Give the course's id: `mivra courses show <id>`.");
        tooMany(3);
        return { name: "courses-show", id: arg, json: values.json };
      }
      if (sub === "create") {
        tooMany(2);
        if (values.stdin && values.file) throw new UsageError("Use --stdin or --file, not both.");
        if (!values.stdin && !values.file) throw new UsageError("Pass the course JSON with --stdin or --file <path>.");
        const source = values.source?.trim();
        if (values.source !== undefined && !source) throw new UsageError("--source can't be empty.");
        return {
          name: "courses-create",
          stdin: values.stdin,
          ...(values.file ? { file: values.file } : {}),
          ...(source ? { source } : {}),
          json: values.json,
        };
      }
      throw new UsageError(`Unknown courses command "${sub}". Use list, show or create.`);
    }
    case "roadmaps":
    case "roadmap": {
      noServerFlags();
      if (sub === "list" || sub === undefined) {
        tooMany(2);
        return { name: "roadmaps-list", json: values.json };
      }
      if (sub === "show") {
        if (!arg) throw new UsageError("Give the roadmap's id: `mivra roadmaps show <id>`.");
        tooMany(3);
        return { name: "roadmaps-show", id: arg, json: values.json };
      }
      if (sub === "create") {
        tooMany(2);
        if (values.stdin && values.file) throw new UsageError("Use --stdin or --file, not both.");
        if (!values.stdin && !values.file) throw new UsageError("Pass the roadmap JSON with --stdin or --file <path>.");
        const source = values.source?.trim();
        if (values.source !== undefined && !source) throw new UsageError("--source can't be empty.");
        return {
          name: "roadmaps-create",
          stdin: values.stdin,
          ...(values.file ? { file: values.file } : {}),
          ...(source ? { source } : {}),
          json: values.json,
        };
      }
      throw new UsageError(`Unknown roadmaps command "${sub}". Use list, show or create.`);
    }
    case "memory": {
      noServerFlags();
      if (sub !== "add") throw new UsageError(sub ? `Unknown memory command "${sub}". Use add.` : "Use `mivra memory add --kind <kind> --text <text>`.");
      tooMany(2);
      const parsedKind = MemoryKind.safeParse(values.kind);
      if (!parsedKind.success) {
        throw new UsageError(`--kind must be one of: ${MemoryKind.options.join(", ")}.`);
      }
      const text = values.text?.trim();
      if (!text) throw new UsageError('Give the memory text with --text "...".');
      const concept = values.concept?.trim();
      if (parsedKind.data === "misconception" && !concept) {
        throw new UsageError("A misconception needs --concept <name>.");
      }
      const replaces = values.replaces?.trim();
      const source = values.source?.trim();
      if (values.source !== undefined && !source) throw new UsageError("--source can't be empty.");
      return {
        name: "memory-add",
        kind: parsedKind.data,
        text,
        ...(concept ? { concept } : {}),
        ...(replaces ? { replaces } : {}),
        ...(source ? { source } : {}),
        json: values.json,
      };
    }
    case "schema": {
      tooMany(2);
      noServerFlags();
      if (sub !== "course" && sub !== "roadmap" && sub !== "memory") {
        throw new UsageError(sub ? `Unknown schema "${sub}". Use course, roadmap or memory.` : "Name a schema: `mivra schema course|roadmap|memory`.");
      }
      return { name: "schema", target: sub };
    }
    case "auth":
      if (sub === "set") {
        tooMany(3);
        return { name: "auth-set", provider: provider(arg), check: values.check };
      }
      if (sub === "remove") {
        tooMany(3);
        return { name: "auth-remove", provider: provider(arg) };
      }
      if (sub === "login" || sub === "logout") {
        tooMany(3);
        if (arg !== undefined && arg !== "chatgpt") throw new UsageError(`Only ChatGPT has a sign-in: \`mivra auth ${sub} chatgpt\`. API keys use \`mivra auth set\`.`);
        return sub === "login" ? { name: "auth-login", newAccount: values["new-account"], open: values.open } : { name: "auth-logout" };
      }
      if (sub === "status") {
        tooMany(2);
        return { name: "auth-status" };
      }
      throw new UsageError(sub ? `Unknown auth command "${sub}". Use set, status, remove, login or logout.` : "Use `mivra auth set|status|remove|login|logout`.");
    case "import":
      if (sub !== "obsidian") throw new UsageError(sub ? `Unknown import source "${sub}". Use obsidian.` : "Use `mivra import obsidian <folder>`.");
      if (!arg) throw new UsageError("Give the vault's folder: `mivra import obsidian <folder>`.");
      tooMany(3);
      return { name: "import-obsidian", folder: arg, ...(values.name === undefined ? {} : { importName: values.name }) };
    case "link": {
      tooMany(2);
      const runOutput = values["run-output"]?.trim();
      const server = values.server === undefined ? undefined : serverUrl(values.server);
      if (server && values.local) throw new UsageError("Use --server or --local, not both.");
      if (!sub) {
        if (server || values.local) {
          if (values.run !== undefined || runOutput) throw new UsageError('Give the course\'s id with --run: `mivra link <course> --run "<command>"`.');
          return { name: "link", ...(server ? { server } : {}), local: values.local };
        }
        throw new UsageError('Give the course\'s id, as the milestone in Mivra shows it: `mivra link <course> --run "<command>"`.');
      }
      if (!values.run?.trim()) throw new UsageError('Say how to run your program with --run, e.g. `mivra link <course> --run "./build/mycc {input}"`.');
      return { name: "link", course: sub, run: values.run.trim(), ...(runOutput ? { runOutput } : {}), ...(server ? { server } : {}), local: values.local };
    }
    case "token":
      tooMany(1);
      return { name: "token" };
    case "check": {
      tooMany(1);
      let timeoutS = 10;
      if (values.timeout !== undefined) {
        timeoutS = Number(values.timeout);
        if (!Number.isFinite(timeoutS) || timeoutS < 1 || timeoutS > 600) throw new UsageError(`--timeout needs a number of seconds from 1 to 600, not "${values.timeout}".`);
      }
      if (values.approve && values["dry-run"]) throw new UsageError("Use --approve or --dry-run, not both: a dry run runs nothing.");
      if (values.watch && values["dry-run"]) throw new UsageError("Use --watch or --dry-run, not both: a dry run runs once and runs nothing.");
      return { name: "check", timeoutS, dryRun: values["dry-run"], approve: values.approve, watch: values.watch };
    }
    case "uninstall":
      tooMany(1);
      if (values["delete-data"] && values["keep-data"]) throw new UsageError("Use --delete-data or --keep-data, not both.");
      return { name: "uninstall", deleteData: values["delete-data"] ? true : values["keep-data"] ? false : undefined };
    case "help":
      return { name: "help" };
    default:
      void rest;
      throw new UsageError(`Unknown command "${command}".`);
  }
}
