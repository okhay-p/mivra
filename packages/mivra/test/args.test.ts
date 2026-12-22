import { describe, expect, it } from "vitest";
import { UsageError, parseCommand } from "../src/args.js";

describe("the command line", () => {
  it("starts in the foreground and opens the browser by default", () => {
    expect(parseCommand([])).toEqual({ name: "start", port: undefined, open: true, detach: false });
    expect(parseCommand(["start", "--detach", "--no-open", "--port", "5000"])).toEqual({ name: "start", port: 5000, open: false, detach: true });
  });

  it("reads auth commands", () => {
    expect(parseCommand(["auth", "set", "openrouter"])).toEqual({ name: "auth-set", provider: "openrouter", check: true });
    expect(parseCommand(["auth", "set", "anthropic", "--no-check"])).toEqual({ name: "auth-set", provider: "anthropic", check: false });
    expect(parseCommand(["auth", "status"])).toEqual({ name: "auth-status" });
    expect(parseCommand(["auth", "remove", "openai"])).toEqual({ name: "auth-remove", provider: "openai" });
    expect(parseCommand(["auth", "login", "chatgpt"])).toEqual({ name: "auth-login", newAccount: false, open: true });
    expect(parseCommand(["auth", "login", "--new-account", "--no-open"])).toEqual({ name: "auth-login", newAccount: true, open: false });
    expect(parseCommand(["auth", "logout", "chatgpt"])).toEqual({ name: "auth-logout" });
    expect(() => parseCommand(["auth", "login", "openrouter"])).toThrow(UsageError);
  });

  it("reads the import command", () => {
    expect(parseCommand(["import", "obsidian", "~/Vault"])).toEqual({ name: "import-obsidian", folder: "~/Vault" });
    expect(parseCommand(["import", "obsidian", "Vault", "--name", "Uni notes"])).toEqual({ name: "import-obsidian", folder: "Vault", importName: "Uni notes" });
    for (const argv of [["import"], ["import", "notion", "x"], ["import", "obsidian"], ["import", "obsidian", "a", "b"]]) {
      expect(() => parseCommand(argv), argv.join(" ")).toThrow(UsageError);
    }
  });

  it("reads the uninstall command", () => {
    expect(parseCommand(["uninstall"])).toEqual({ name: "uninstall", deleteData: undefined });
    expect(parseCommand(["uninstall", "--delete-data"])).toEqual({ name: "uninstall", deleteData: true });
    expect(parseCommand(["uninstall", "--keep-data"])).toEqual({ name: "uninstall", deleteData: false });
    expect(() => parseCommand(["uninstall", "--delete-data", "--keep-data"])).toThrow(UsageError);
    expect(() => parseCommand(["uninstall", "now"])).toThrow(UsageError);
  });

  it("never takes a key as an argument", () => {
    expect(() => parseCommand(["auth", "set", "openrouter", "sk-or-v1-secret"])).toThrow(UsageError);
  });

  it("refuses what it doesn't understand", () => {
    for (const argv of [["bogus"], ["start", "--port", "0"], ["start", "--port", "http"], ["auth"], ["auth", "set"], ["auth", "set", "mistral"], ["stop", "now"], ["--frobnicate"]]) {
      expect(() => parseCommand(argv), argv.join(" ")).toThrow(UsageError);
    }
  });

  it("reads project course commands", () => {
    expect(parseCommand(["link", "c1", "--run", " ./build/mycc {input} "])).toEqual({ name: "link", course: "c1", run: "./build/mycc {input}", local: false });
    expect(parseCommand(["link", "c1", "--run", "./mycc {input}", "--run-output", "./run.sh {output}"])).toEqual({ name: "link", course: "c1", run: "./mycc {input}", runOutput: "./run.sh {output}", local: false });
    expect(() => parseCommand(["link", "--run", "./mycc"])).toThrow(/course's id/);
    expect(() => parseCommand(["link", "c1"])).toThrow(/--run/);
    expect(parseCommand(["check"])).toEqual({ name: "check", timeoutS: 10, dryRun: false, approve: false, watch: false });
    expect(parseCommand(["check", "--timeout", "2.5"])).toEqual({ name: "check", timeoutS: 2.5, dryRun: false, approve: false, watch: false });
    expect(parseCommand(["check", "--dry-run"])).toEqual({ name: "check", timeoutS: 10, dryRun: true, approve: false, watch: false });
    expect(parseCommand(["check", "--watch"])).toEqual({ name: "check", timeoutS: 10, dryRun: false, approve: false, watch: true });
    expect(parseCommand(["check", "--watch", "--approve", "--timeout", "5"])).toEqual({ name: "check", timeoutS: 5, dryRun: false, approve: true, watch: true });
    expect(() => parseCommand(["check", "--watch", "--dry-run"])).toThrow(UsageError);
    expect(() => parseCommand(["check", "--timeout", "0"])).toThrow(UsageError);
    expect(() => parseCommand(["check", "extra"])).toThrow(UsageError);
  });

  it("reads a remote server for link, as an origin, and never a token", () => {
    expect(parseCommand(["link", "--server", "https://home.tail1.ts.net/"])).toEqual({ name: "link", server: "https://home.tail1.ts.net", local: false });
    expect(parseCommand(["link", "c1", "--run", "./mycc", "--server", "http://100.64.0.1:4096"])).toEqual({ name: "link", course: "c1", run: "./mycc", server: "http://100.64.0.1:4096", local: false });
    expect(parseCommand(["link", "--local"])).toEqual({ name: "link", local: true });
    expect(parseCommand(["token"])).toEqual({ name: "token" });
    expect(() => parseCommand(["link", "--server", "https://h.ts.net", "--local"])).toThrow(/not both/);
    expect(() => parseCommand(["link", "--server", "home.ts.net"])).toThrow(/address/);
    expect(() => parseCommand(["link", "--server", "ftp://h.ts.net"])).toThrow(/http/);
    expect(() => parseCommand(["link", "--server", "https://me:secret@h.ts.net"])).toThrow(/user name/);
    expect(() => parseCommand(["link", "--server", "https://h.ts.net/mivra"])).toThrow(/without a path/);
    expect(() => parseCommand(["link", "--server", "https://h.ts.net/?token=x"])).toThrow(/without a path/);
    expect(() => parseCommand(["link", "--server", "https://h.ts.net", "--run", "./mycc"])).toThrow(/course's id/);
    expect(() => parseCommand(["link", "--server", "https://h.ts.net", "--token", "x"])).toThrow();
    expect(() => parseCommand(["token", "extra"])).toThrow(/Unexpected/);
  });

  it("reads direct authoring, state, memory and schema commands", () => {
    expect(parseCommand(["state"])).toEqual({ name: "state", json: false });
    expect(parseCommand(["state", "--json"])).toEqual({ name: "state", json: true });

    expect(parseCommand(["courses"])).toEqual({ name: "courses-list", json: false });
    expect(parseCommand(["courses", "list", "--json"])).toEqual({ name: "courses-list", json: true });
    expect(parseCommand(["course", "show", "c1", "--json"])).toEqual({ name: "courses-show", id: "c1", json: true });
    expect(parseCommand(["courses", "create", "--stdin", "--source", "hermes", "--json"])).toEqual({
      name: "courses-create",
      stdin: true,
      source: "hermes",
      json: true,
    });
    expect(parseCommand(["courses", "create", "--file", "./plan.json"])).toEqual({
      name: "courses-create",
      stdin: false,
      file: "./plan.json",
      json: false,
    });

    expect(parseCommand(["roadmaps"])).toEqual({ name: "roadmaps-list", json: false });
    expect(parseCommand(["roadmaps", "list", "--json"])).toEqual({ name: "roadmaps-list", json: true });
    expect(parseCommand(["roadmap", "show", "r1"])).toEqual({ name: "roadmaps-show", id: "r1", json: false });
    expect(parseCommand(["roadmaps", "create", "--stdin", "--source", "hermes"])).toEqual({
      name: "roadmaps-create",
      stdin: true,
      source: "hermes",
      json: false,
    });

    expect(parseCommand(["memory", "add", "--kind", "preference", "--text", "Code first", "--source", "hermes", "--json"])).toEqual({
      name: "memory-add",
      kind: "preference",
      text: "Code first",
      source: "hermes",
      json: true,
    });
    expect(parseCommand(["memory", "add", "--kind", "misconception", "--text", "Confuses stack and heap", "--concept", "memory"])).toEqual({
      name: "memory-add",
      kind: "misconception",
      text: "Confuses stack and heap",
      concept: "memory",
      json: false,
    });

    expect(parseCommand(["schema", "course"])).toEqual({ name: "schema", target: "course" });
    expect(parseCommand(["schema", "roadmap"])).toEqual({ name: "schema", target: "roadmap" });
    expect(parseCommand(["schema", "memory"])).toEqual({ name: "schema", target: "memory" });

    for (const argv of [
      ["state", "extra"],
      ["state", "--local"],
      ["state", "--server", "https://h.ts.net"],
      ["courses", "show"],
      ["courses", "create"],
      ["courses", "create", "--stdin", "--local"],
      ["courses", "create", "--stdin", "--server", "https://h.ts.net"],
      ["courses", "create", "--stdin", "--file", "a.json"],
      ["courses", "create", "--stdin", "--source", "  "],
      ["courses", "bogus"],
      ["roadmaps", "show"],
      ["roadmaps", "create"],
      ["roadmaps", "create", "--stdin", "--local"],
      ["roadmaps", "create", "--stdin", "--file", "a.json"],
      ["roadmaps", "bogus"],
      ["memory"],
      ["memory", "list"],
      ["memory", "add", "--kind", "goal", "--text", "x", "--local"],
      ["memory", "add", "--kind", "goal", "--text", "x", "--server", "https://h.ts.net"],
      ["memory", "add", "--kind", "bogus", "--text", "x"],
      ["memory", "add", "--kind", "goal"],
      ["memory", "add", "--kind", "misconception", "--text", "x"],
      ["schema"],
      ["schema", "course", "--local"],
      ["schema", "bogus"],
    ]) {
      expect(() => parseCommand(argv), argv.join(" ")).toThrow(UsageError);
    }
  });

  it("has help and version flags", () => {
    expect(parseCommand(["--help"])).toEqual({ name: "help" });
    expect(parseCommand(["-v"])).toEqual({ name: "version" });
  });
});
