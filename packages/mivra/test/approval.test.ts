import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { APPROVALS_FILE, approve, isApproved, shown } from "../src/approval.js";
import { check } from "../src/project.js";
import { canAsk } from "../src/terminal.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "mivra-approval-"));
  dirs.push(dir);
  return dir;
};

const commands = { course: "course-1", run: "./mycc {input}", runOutput: "./run.sh {output}" };

describe("approved commands", () => {
  it("match only the same checkout, course and commands", () => {
    const dataDir = tempDir();
    const repo = tempDir();
    expect(isApproved(dataDir, repo, commands)).toBe(false);
    approve(dataDir, repo, commands);
    expect(isApproved(dataDir, repo, commands)).toBe(true);
    expect(isApproved(dataDir, repo, { ...commands, course: "course-2" })).toBe(false);
    expect(isApproved(dataDir, repo, { ...commands, run: "./mycc {input} extra" })).toBe(false);
    expect(isApproved(dataDir, repo, { ...commands, runOutput: "./other.sh {output}" })).toBe(false);
    expect(isApproved(dataDir, repo, { course: commands.course, run: commands.run })).toBe(false);
    expect(isApproved(dataDir, tempDir(), commands)).toBe(false);
  });

  it("key a checkout by its real path, so a link to it is the same checkout", () => {
    const dataDir = tempDir();
    const repo = tempDir();
    const alias = join(tempDir(), "alias");
    symlinkSync(repo, alias);
    approve(dataDir, alias, commands);
    expect(isApproved(dataDir, repo, commands)).toBe(true);
  });

  it("fail closed when the record is damaged", () => {
    const dataDir = tempDir();
    const repo = tempDir();
    approve(dataDir, repo, commands);
    writeFileSync(join(dataDir, APPROVALS_FILE), "{ not json");
    expect(isApproved(dataDir, repo, commands)).toBe(false);
    approve(dataDir, repo, commands);
    expect(isApproved(dataDir, repo, commands)).toBe(true);
  });

  it("show control characters escaped, so a command can't hide itself on the terminal", () => {
    expect(shown("rm -rf ~\u001b[2K\r./mycc‮")).toBe("rm -rf ~\\u001b[2K\\u000d./mycc\\u202e");
  });
});

describe("mivra check asking at a terminal", () => {
  it("asks only when the question can be seen and answered", () => {
    const tty = { isTTY: true };
    const pipe = {};
    expect(canAsk({ stdin: tty, stdout: tty, stderr: tty })).toBe(true);
    // `mivra check 2>log` would otherwise wait on a question nobody sees.
    expect(canAsk({ stdin: tty, stdout: tty, stderr: pipe })).toBe(false);
    expect(canAsk({ stdin: tty, stdout: pipe, stderr: tty })).toBe(false);
    expect(canAsk({ stdin: pipe, stdout: tty, stderr: tty })).toBe(false);
  });

  const io = () => {
    const lines: string[] = [];
    return { lines, io: { out: (m: string) => lines.push(m), err: (m: string) => lines.push(m) } };
  };
  const repoWith = (file: object) => {
    const repo = tempDir();
    writeFileSync(join(repo, ".mivra.json"), JSON.stringify(file));
    mkdirSync(join(repo, "src"));
    return repo;
  };

  it("runs nothing on a no, and asks again next time", async () => {
    const dataDir = tempDir();
    const repo = repoWith(commands);
    const questions: string[] = [];
    const { lines, io: out } = io();
    const code = await check({ timeoutS: 1 }, { dataDir, cwd: join(repo, "src"), ask: async (q) => (questions.push(q), false) }, out);
    expect(code).toBe(1);
    expect(questions).toHaveLength(1);
    expect(lines.join("\n")).toContain("run:         ./mycc {input}");
    expect(lines.join("\n")).toContain("run-output:  ./run.sh {output}");
    expect(lines.at(-1)).toBe("Nothing was run.");
    expect(isApproved(dataDir, repo, commands)).toBe(false);
  });

  it("saves a yes, so the next check doesn't ask", async () => {
    const dataDir = tempDir();
    const repo = repoWith(commands);
    let asked = 0;
    const ask = async () => (asked++, true);
    // Approved, it goes on to find Mivra, which isn't running here.
    const first = io();
    expect(await check({ timeoutS: 1 }, { dataDir, cwd: repo, ask }, first.io)).toBe(1);
    expect(first.lines.join("\n")).toContain("Approved these commands");
    expect(asked).toBe(1);
    expect(isApproved(dataDir, repo, commands)).toBe(true);
    const second = io();
    await check({ timeoutS: 1 }, { dataDir, cwd: repo, ask }, second.io);
    expect(asked).toBe(1);
    expect(second.lines.join("\n")).toContain("Mivra isn't running");
    // Kept outside the repository.
    expect(Object.keys(JSON.parse(readFileSync(join(dataDir, APPROVALS_FILE), "utf8")).checkouts)).toHaveLength(1);
  });
});
