import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult, PlainEnv } from "./commands.js";
import { generator } from "./fixtures.test-helper.js";
import {
  checkGitIdentity,
  EMAIL_MAX,
  gitConfigText,
  GLOBAL_SOURCE,
  identityEnvCommand,
  identityPathProblem,
  makeIdentityDir,
  NAME_MAX,
  resolveGitIdentity,
  writeGitConfig,
  type GitIdentity,
} from "./git-identity.js";
import { SettingsError } from "./settings.js";

const scratch = mkdtempSync(join(tmpdir(), "claude-agg-identity-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const GOOD: GitIdentity = { name: "Ann Example", email: "ann@example.com" };
const ENV: PlainEnv = { PATH: "/usr/bin:/bin", HOME: "/home/ann", LANG: "C.UTF-8", TMPDIR: "/t" };

/** The refusal checkGitIdentity raises for `identity`, or undefined when it accepts it. */
function refusalOf(identity: GitIdentity, where = "the settings' gitIdentity"): string | undefined {
  try {
    checkGitIdentity(identity, where);
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(SettingsError);
    return (error as Error).message;
  }
}

describe("checkGitIdentity", () => {
  it.each([
    ["an empty name", { ...GOOD, name: "" }, "git user.name is not set"],
    ["a blank name", { ...GOOD, name: "  " }, "git user.name is not set"],
    ["an empty email", { ...GOOD, email: "" }, "git user.email is not set"],
    ["a two-line name", { ...GOOD, name: "Ann\nEve" }, "user.name has more than one line"],
    ["a carriage return", { ...GOOD, email: "a@b.c\r" }, "user.email has more than one line"],
    ["a tab", { ...GOOD, name: "Ann\tEve" }, "user.name holds a control character"],
    ["a bell", { ...GOOD, name: "Ann\u0007" }, "user.name holds a control character"],
    ["DEL", { ...GOOD, email: "a\u007f@b.c" }, "user.email holds a control character"],
    ["a C1 next line", { ...GOOD, name: "Ann\u0085" }, "user.name holds a control character"],
    ["a line separator", { ...GOOD, name: "A\u2028B" }, "user.name holds a control character"],
    ["a name too long", { ...GOOD, name: "x".repeat(NAME_MAX + 1) }, "longer than 128"],
    [
      "an email too long",
      { ...GOOD, email: `${"x".repeat(EMAIL_MAX)}@b.c` },
      "user.email is longer than 254",
    ],
    ["< in the name", { ...GOOD, name: "Ann <x> B" }, "user.name holds < or >"],
    ["a name of a semicolon", { ...GOOD, name: ";" }, "user.name starts or ends with a space"],
    ["a name of a quote", { ...GOOD, name: "'" }, "user.name starts or ends with a space"],
    ["a leading space", { ...GOOD, name: " Ann" }, "user.name starts or ends with a space"],
    ["a trailing comma", { ...GOOD, name: "Ann," }, "user.name starts or ends with a space"],
    ["a trailing backslash", { ...GOOD, name: "Ann\\" }, "user.name starts or ends with"],
    ["an email led by a quote", { ...GOOD, email: "'a@b.c" }, "user.email starts or ends"],
    ["no @", { ...GOOD, email: "ann.example.com" }, "user.email is not an address"],
    ["two @", { ...GOOD, email: "a@b@c.d" }, "user.email is not an address"],
    ["no dot in the domain", { ...GOOD, email: "ann@localhost" }, "user.email is not an address"],
    ["an empty label", { ...GOOD, email: "ann@b..c" }, "user.email is not an address"],
    ["a space", { ...GOOD, email: "ann x@b.c" }, "user.email is not an address"],
    ["a quote", { ...GOOD, email: 'a"b@c.d' }, "user.email is not an address"],
    ["angle brackets", { ...GOOD, email: "a<b@c.d" }, "user.email is not an address"],
  ])("refuses %s", (_, identity, said) => {
    expect(refusalOf(identity)).toContain(said);
  });

  it("takes names and emails at their length limits and with git's special characters", () => {
    const name = "名".repeat(NAME_MAX);
    const email = `${"x".repeat(EMAIL_MAX - 4)}@b.c`;
    expect(checkGitIdentity({ name, email }, "x")).toEqual({ name, email });
    const odd = { name: 'Ann "A" \\ [x] ;# =.', email: "a+b.c@d-e.f.example" };
    expect(checkGitIdentity(odd, "x")).toEqual(odd);
  });

  it("says in one line which value, from where, and the two ways to set it, never the value", () => {
    const text = refusalOf({ ...GOOD, email: "bad\nvalue@x" }, GLOBAL_SOURCE) ?? "";
    expect(text).toBe(
      "claude-agg settings: git user.email has more than one line (git config --global), " +
        "and workers' commits need it: set " +
        '"gitIdentity": {"name": "Your Name", "email": "you@example.com"} in the settings ' +
        "file, or run git config --global user.email you@example.com",
    );
    expect(refusalOf({ ...GOOD, name: "" })).toContain(
      'or run git config --global user.name "Your Name"',
    );
  });
});

/** A runner that answers `git config --global --get` from `values`, recording every request. */
function fakeGit(values: Record<string, CommandResult>) {
  const calls: CommandRequest[] = [];
  const run = async (request: CommandRequest): Promise<CommandResult> => {
    calls.push(request);
    return values[request.args.at(-1) ?? ""] ?? { status: 1, stdout: "", stderr: "" };
  };
  return { calls, run };
}

const found = (stdout: string): CommandResult => ({ status: 0, stdout, stderr: "" });

describe("resolveGitIdentity", () => {
  it("takes the settings' identity and runs nothing", async () => {
    const git = fakeGit({});
    const fromSettings = checkGitIdentity(GOOD, "the settings' gitIdentity");
    expect(await resolveGitIdentity(fromSettings, git.run, ENV)).toEqual(GOOD);
    expect(git.calls).toEqual([]);
  });

  it("without one, reads only user.name and user.email of the global config, in the plain environment", async () => {
    const git = fakeGit({
      "user.name": found("Ann Example\n"),
      "user.email": found("ann@example.com\n"),
    });
    expect(await resolveGitIdentity(undefined, git.run, ENV)).toEqual(GOOD);
    expect(git.calls).toEqual(
      ["user.name", "user.email"].map((key) => ({
        file: "git",
        args: ["config", "--global", "--no-includes", "--get", key],
        env: { ...ENV },
      })),
    );
  });

  it("refuses to start when the global config has no email, naming both ways to set it", async () => {
    const git = fakeGit({ "user.name": found("Ann Example\n") });
    await expect(resolveGitIdentity(undefined, git.run, ENV)).rejects.toThrow(
      /^claude-agg settings: git user\.email is not set \(git config --global\), .*"gitIdentity".*git config --global user\.email you@example\.com$/u,
    );
  });

  it("refuses a value of the global config that fails the checks", async () => {
    const git = fakeGit({ "user.name": found("Ann\n"), "user.email": found("ann@host\n") });
    await expect(resolveGitIdentity(undefined, git.run, ENV)).rejects.toThrow(
      "git user.email is not an address like you@example.com (git config --global)",
    );
  });

  it("stops with git's own first line when git fails otherwise", async () => {
    const broken = { status: 128, stdout: "", stderr: "fatal: bad config line 1\nmore\n" };
    const git = fakeGit({ "user.name": broken });
    await expect(resolveGitIdentity(undefined, git.run, ENV)).rejects.toThrow(
      "git config --global --no-includes --get user.name failed (status 128): fatal: bad config line 1",
    );
  });
});

describe("the identity file", () => {
  it("holds exactly a [user] section with the quoted name and email", () => {
    const identity = checkGitIdentity({ name: 'Ann "A" \\ B', email: "a@b.c" }, "x");
    expect(gitConfigText(identity)).toBe(
      '[user]\n\tname = "Ann \\"A\\" \\\\ B"\n\temail = "a@b.c"\n',
    );
  });

  it("is written mode 0400 in a 0700 folder of its own under the worktree root, never over a file already there", () => {
    const root = mkdtempSync(join(scratch, "root-"));
    const dir = makeIdentityDir(root);
    expect(dir.startsWith(join(root, ".claude-agg-identity", "s-"))).toBe(true);
    expect(statSync(join(root, ".claude-agg-identity")).mode & 0o777).toBe(0o700);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(makeIdentityDir(root), "each session gets its own folder").not.toBe(dir);
    const identity = checkGitIdentity(GOOD, "x");
    const path = writeGitConfig(dir, identity);
    expect(path).toBe(join(dir, ".gitconfig"));
    expect(statSync(path).mode & 0o777).toBe(0o400);
    expect(readFileSync(path, "utf8")).toBe(gitConfigText(identity));
    expect(() => writeGitConfig(dir, identity)).toThrow(/EEXIST/u);
  });
});

// --- property: no name or email adds a line, a key or a section ----------------

const PLAIN = [..."aZ09 .-_é名"];
const SPECIAL = [..."\"\\[]#;='{}"];
const BAD = ["\n", "\r", "\t", "\u0000", "\u001b", "\u0085", "\u2028", "<", ">", "@"];

function pick(next: () => number, from: readonly string[]): string {
  return from[Math.floor(next() * from.length)] ?? "";
}

function draw(next: () => number, from: readonly string[], most: number): string {
  const length = Math.floor(next() * most);
  return Array.from({ length }, () => pick(next, from)).join("");
}

/** A name and an email that are often valid and often full of git config syntax. */
function candidate(next: () => number): GitIdentity {
  const chars = next() < 0.3 ? [...PLAIN, ...SPECIAL, ...BAD] : [...PLAIN, ...SPECIAL];
  const inEmail = chars.filter((char) => !/[\s@<>"\\]/u.test(char));
  const local = draw(next, inEmail, 10) || "a";
  const label = () =>
    draw(
      next,
      inEmail.filter((char) => char !== "."),
      6,
    ) || "x";
  const email = next() < 0.1 ? draw(next, chars, 16) : `${local}@${label()}.${label()}`;
  const name = draw(next, chars, 20);
  return { name: next() < 0.7 ? `N${name}N` : name, email };
}

/** Every `key value` pair git itself reads from `file`, no system or global config. */
function gitReads(file: string): string[] {
  const out = spawnSync("git", ["config", "--file", file, "--list", "-z"], {
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: scratch, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  });
  expect(out.status, out.stderr).toBe(0);
  return out.stdout.split("\0").filter((entry) => entry !== "");
}

describe("property: the identity file holds the name and email and nothing else", () => {
  it("for every name and email checkGitIdentity accepts, git reads back exactly the two keys", () => {
    const next = generator(20_261_202);
    const dir = mkdtempSync(join(scratch, "property-"));
    let accepted = 0;
    for (let at = 0; at < 500; at += 1) {
      const input = candidate(next);
      let identity;
      try {
        identity = checkGitIdentity(input, "x");
      } catch {
        continue;
      }
      accepted += 1;
      const text = gitConfigText(identity);
      expect(text.split("\n")).toHaveLength(4);
      const file = join(dir, `${at}.gitconfig`);
      writeFileSync(file, text);
      expect(gitReads(file), JSON.stringify(input)).toEqual([
        `user.name\n${input.name}`,
        `user.email\n${input.email}`,
      ]);
    }
    expect(accepted).toBeGreaterThan(200);
  });
});

describe("identityEnvCommand", () => {
  it("writes exactly the two export lines for the identity file to CLAUDE_ENV_FILE", () => {
    expect(identityEnvCommand("/home/u/agg-work/.claude-agg-identity/s-Ab9_x/.gitconfig")).toBe(
      "printf '%s\\n' \"export GIT_CONFIG_GLOBAL='/home/u/agg-work/.claude-agg-identity/s-Ab9_x/.gitconfig'\" " +
        "'export GIT_CONFIG_NOSYSTEM=1' > \"$CLAUDE_ENV_FILE\"",
    );
  });

  it("leaves exactly those two lines in the env file, run once or again on resume", () => {
    const dir = mkdtempSync(join(tmpdir(), "cagg-envfile-"));
    const envFile = join(dir, "sessionstart-hook-0.sh");
    const command = identityEnvCommand("/w/.claude-agg-identity/s-1/.gitconfig");
    for (let run = 0; run < 2; run += 1) {
      const done = spawnSync("sh", ["-c", command], { env: { CLAUDE_ENV_FILE: envFile } });
      expect(done.status).toBe(0);
    }
    expect(readFileSync(envFile, "utf8")).toBe(
      "export GIT_CONFIG_GLOBAL='/w/.claude-agg-identity/s-1/.gitconfig'\nexport GIT_CONFIG_NOSYSTEM=1\n",
    );
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["a space", "/home/u/agg work/.claude-agg-identity/s-1/.gitconfig"],
    ["a single quote", "/home/u/it's/.gitconfig"],
    ["a double quote", '/home/u/a"b/.gitconfig'],
    ["a dollar sign", "/home/u/$HOME/.gitconfig"],
    ["a backtick", "/home/u/`id`/.gitconfig"],
    ["a semicolon", "/home/u/a;b/.gitconfig"],
    ["a newline", "/home/u/a\nb/.gitconfig"],
    ["a non-ASCII letter", "/home/u/café/.gitconfig"],
    ["nothing", ""],
  ])("refuses a path with %s, naming the characters allowed", (_what, path) => {
    const problem = identityPathProblem(path);
    expect(problem).toBe(
      `身分檔的路徑 ${path} 有 A-Z、a-z、0-9、/、.、_、- 以外的字元，worker 不啟動：把 worktreeRoot 換到只用這些字元的路徑。`,
    );
    expect(() => identityEnvCommand(path)).toThrow(problem);
  });

  it("takes a path of letters, digits, / . _ and - only", () => {
    expect(identityPathProblem("/Users/a-b/x_y.z/.claude-agg-identity/s-AZaz09/.gitconfig")).toBe(
      undefined,
    );
  });
});
