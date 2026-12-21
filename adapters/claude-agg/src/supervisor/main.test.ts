// The entry point with everything real but the model: a real supervisor on
// a scratch board home, real git in a sandbox repository under the test's own
// temporary directory (its global config the scratch HOME's .gitconfig), a stand-in for the board's command that only answers
// `status`, and a query double that is never asked (no topic is
// dispatchable). No board service, no claude, no model.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterAll, describe, expect, it } from "vitest";

import { removeTrees } from "./fixtures.test-helper.js";
import { boardHome, CANARY, ScriptedQuery, takeScratch } from "./harness.test-helper.js";
import { MACHINE_ID } from "./machine.js";
import { main, plainEnv, USAGE, type MainDeps } from "./main.js";
import { LOCK_NAME } from "./settings.js";
import { PLANNER_DIR } from "./supervisor.js";

const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "claude-agg-main-")));
afterAll(() => removeTrees([sandbox, ...takeScratch()]));
const uid = process.getuid?.() ?? 0;
const ENV = {
  PATH: process.env["PATH"] ?? "/usr/bin:/bin",
  HOME: join(sandbox, "h"),
  LANG: "C.UTF-8",
  TMPDIR: tmpdir(),
};
mkdirSync(ENV.HOME);
writeFileSync(
  join(ENV.HOME, ".gitconfig"),
  "[user]\n\tname = Global Ann\n\temail = ann@example.com\n[credential]\n\thelper = store\n",
);
/** A HOME with no git configuration at all. */
const BARE_HOME = join(sandbox, "bare");
mkdirSync(BARE_HOME);

let n = 0;

/** A board home, a worktree root, a sandbox repository, a stand-in board command and the files. */
function scene(
  auth = "subscription-token",
  line = `CLAUDE_CODE_OAUTH_TOKEN=${CANARY}`,
  extra: Record<string, unknown> = {},
) {
  n += 1;
  const { home, root } = boardHome({ normal: [] });
  const repo = join(sandbox, `repo-${n}`);
  mkdirSync(repo);
  spawnSync("git", ["-C", repo, "init", "-q", "-b", "main"], { env: ENV });
  const board = join(sandbox, `myshape-${n}.sh`);
  writeFileSync(board, '#!/bin/sh\n[ "$1" = status ] && echo "看板服務：在跑"\nexit 0\n');
  chmodSync(board, 0o755);
  const credentialFile = join(sandbox, `credential-${n}`);
  writeFileSync(credentialFile, `${line}\n`);
  chmodSync(credentialFile, 0o600);
  const settings = join(sandbox, `settings-${n}.json`);
  const file = {
    v: 1,
    home,
    worktreeRoot: root,
    boardCommand: board,
    repos: { app: { path: repo, base: "origin/main", defaultBranch: "main" } },
    auth,
    credentialFile,
    ...extra,
  };
  writeFileSync(settings, JSON.stringify(file));
  chmodSync(settings, 0o600);
  return { home, root, settings, credentialFile };
}

function deps(root: string, stop: Promise<string>, logs: string[], home = ENV.HOME): MainDeps {
  return {
    query: new ScriptedQuery(root).query,
    env: { ...ENV, HOME: home, ANTHROPIC_API_KEY: "sk-ant-terminal-not-real" },
    uid,
    pid: process.pid,
    log: (line) => logs.push(line),
    stopSignal: stop,
    pollMs: 60_000,
  };
}

describe("main", () => {
  it("prints its usage for anything but one argument", async () => {
    const logs: string[] = [];
    expect(await main([], deps(sandbox, new Promise(() => {}), logs))).toBe(2);
    expect(await main(["a", "b"], deps(sandbox, new Promise(() => {}), logs))).toBe(2);
    expect(logs).toEqual([USAGE, USAGE]);
  });

  it("starts, runs a pass, and on the signal stops and gives the lock back", async () => {
    const { home, root, settings } = scene();
    const logs: string[] = [];
    let signal: (name: string) => void = () => {};
    const stop = new Promise<string>((done) => (signal = done));
    const running = main([settings], deps(root, stop, logs));
    await expect.poll(() => existsSync(join(home, "agg", "tasks.json"))).toBe(true);
    expect(readFileSync(join(root, LOCK_NAME), "utf8")).toBe(`${process.pid}\n`);
    expect(existsSync(join(root, PLANNER_DIR))).toBe(true);
    signal("SIGTERM");
    expect(await running).toBe(0);
    expect(existsSync(join(root, LOCK_NAME))).toBe(false);
    expect(logs.at(-1)).toBe("claude-agg: stopped");
    expect(logs.join("\n")).not.toContain(CANARY);
  });

  it("writes the machine's reading at the start and again on the timer, until it stops", async () => {
    const { home, root, settings } = scene();
    let signal: (name: string) => void = () => {};
    const stop = new Promise<string>((done) => (signal = done));
    const running = main([settings], { ...deps(root, stop, []), pollMs: 20 });
    const reading = join(home, "agg", "machine.json");
    await expect.poll(() => existsSync(reading)).toBe(true);
    const file = JSON.parse(readFileSync(reading, "utf8")) as {
      machines: { generated_epoch: number; machines: unknown[] };
    };
    expect(Math.abs(file.machines.generated_epoch - Date.now() / 1000)).toBeLessThan(60);
    expect(file.machines.machines).toEqual([
      expect.objectContaining({ id: MACHINE_ID, measured_epoch: file.machines.generated_epoch }),
    ]);
    unlinkSync(reading);
    await expect.poll(() => existsSync(reading)).toBe(true);
    signal("SIGINT");
    expect(await running).toBe(0);
    unlinkSync(reading);
    await sleep(100);
    expect(existsSync(reading)).toBe(false);
  });

  it("takes the API key mode from the settings", async () => {
    const { root, settings } = scene("api-key", `ANTHROPIC_API_KEY=${CANARY}`);
    const logs: string[] = [];
    const running = main([settings], deps(root, Promise.resolve("SIGINT"), logs));
    expect(await running).toBe(0);
  });

  it("does not start a second supervisor on the same worktree root", async () => {
    const { root, settings } = scene();
    const logs: string[] = [];
    let signal: (name: string) => void = () => {};
    const first = main([settings], deps(root, new Promise((done) => (signal = done)), logs));
    await expect.poll(() => existsSync(join(root, LOCK_NAME))).toBe(true);
    expect(await main([settings], deps(root, new Promise(() => {}), logs))).toBe(1);
    expect(logs).toContainEqual(expect.stringContaining("another supervisor"));
    signal("SIGINT");
    expect(await first).toBe(0);
  });

  it.each([
    [
      "a settings file others can read",
      (s: ReturnType<typeof scene>) => chmodSync(s.settings, 0o644),
      "chmod 600",
    ],
    [
      "a credential file of the other mode",
      (s: ReturnType<typeof scene>) =>
        writeFileSync(s.credentialFile, `ANTHROPIC_API_KEY=${CANARY}\n`),
      "CLAUDE_CODE_OAUTH_TOKEN=<value>",
    ],
    [
      "a missing credential file",
      (s: ReturnType<typeof scene>) => rmSync(s.credentialFile),
      "ENOENT",
    ],
  ])("does not start with %s, and says why", async (_what, spoil, why) => {
    const s = scene();
    spoil(s);
    const logs: string[] = [];
    expect(await main([s.settings], deps(s.root, new Promise(() => {}), logs))).toBe(1);
    expect(logs).toEqual([expect.stringContaining(why)]);
    expect(logs.join("\n")).not.toContain(CANARY);
    expect(existsSync(join(s.root, LOCK_NAME))).toBe(false);
  });
});

describe("main: the author of workers' commits", () => {
  it("takes user.name and user.email of the global git config when the settings name none", async () => {
    const { root, settings } = scene();
    const logs: string[] = [];
    expect(await main([settings], deps(root, Promise.resolve("SIGINT"), logs))).toBe(0);
  });

  it("does not start when neither the settings nor the global git config name one", async () => {
    const { root, settings } = scene();
    const logs: string[] = [];
    expect(await main([settings], deps(root, new Promise(() => {}), logs, BARE_HOME))).toBe(1);
    expect(logs).toEqual([
      "claude-agg: not started: claude-agg settings: git user.name is not set " +
        "(git config --global), and workers' commits need it: set " +
        '"gitIdentity": {"name": "Your Name", "email": "you@example.com"} in the settings ' +
        'file, or run git config --global user.name "Your Name"',
    ]);
    expect(existsSync(join(root, LOCK_NAME))).toBe(false);
  });

  it("takes the settings' gitIdentity without any git config", async () => {
    const gitIdentity = { name: "Settings Ann", email: "ann@example.org" };
    const { root, settings } = scene(undefined, undefined, { gitIdentity });
    const logs: string[] = [];
    expect(await main([settings], deps(root, Promise.resolve("SIGINT"), logs, BARE_HOME))).toBe(0);
  });

  it("does not start with a gitIdentity it cannot use, before taking the lock", async () => {
    const gitIdentity = { name: "Ann", email: "ann@localhost" };
    const { root, settings } = scene(undefined, undefined, { gitIdentity });
    const logs: string[] = [];
    expect(await main([settings], deps(root, new Promise(() => {}), logs))).toBe(1);
    expect(logs).toEqual([
      expect.stringContaining(
        "git user.email is not an address like you@example.com (the settings' gitIdentity)",
      ),
    ]);
    expect(existsSync(join(root, LOCK_NAME))).toBe(false);
  });
});

describe("plainEnv", () => {
  it("takes four names and nothing else of the terminal's environment", () => {
    const env = plainEnv({ ...ENV, ANTHROPIC_API_KEY: "x", GH_TOKEN: "y", SSH_AUTH_SOCK: "/s" });
    expect(env).toEqual(ENV);
  });

  it("fills LANG and TMPDIR, and needs PATH and an absolute HOME", () => {
    expect(plainEnv({ PATH: "/bin", HOME: "/h" })).toEqual({
      PATH: "/bin",
      HOME: "/h",
      LANG: "C.UTF-8",
      TMPDIR: "/tmp",
    });
    expect(() => plainEnv({ HOME: "/h" })).toThrow("PATH is not set");
    expect(() => plainEnv({ PATH: "/bin", HOME: "h" })).toThrow("HOME is not an absolute path");
  });
});
