// The supervisor's entry point as the captain starts it: bin/ runs the build
// in dist/, so this builds it (the package's own `build` script, the same
// tsc) and runs the program only where it stops before starting anything:
// with no argument and with a settings file that is not there. `agg-state.mjs
// watch`, the one command of that script that runs the build, is tested here
// too, after the same build.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeHomes, writeHome } from "./supervisor/fixtures.test-helper.js";
import { WATCH_FORMS } from "./supervisor/watch-command.js";
import { readWatches } from "./supervisor/watches.js";
import { given, GIVEN, writeWatches } from "./supervisor/watches.test-helper.js";
import { PACKAGE_DIR, runProgram } from "./test-home.js";

const ENTRY = join(PACKAGE_DIR, "bin", "claude-agg-supervisor.mjs");

function runEntry(args: string[]) {
  return spawnSync(process.execPath, [ENTRY, ...args], {
    cwd: PACKAGE_DIR,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: "/nonexistent", LANG: "C.UTF-8" },
    timeout: 30_000,
  });
}

beforeAll(() => {
  const tsc = join(PACKAGE_DIR, "node_modules", ".bin", "tsc");
  const build = spawnSync(tsc, ["-p", "tsconfig.build.json"], {
    cwd: PACKAGE_DIR,
    encoding: "utf8",
  });
  expect(build.status, build.stdout + build.stderr).toBe(0);
}, 120_000);

describe("bin/claude-agg-supervisor.mjs", () => {
  it("prints its usage and exits 2 with no argument", () => {
    const run = runEntry([]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("usage: claude-agg-supervisor.mjs <settings.json>");
  });

  it("does not start without a readable settings file, and exits 1", () => {
    const run = runEntry(["/nonexistent/settings.json"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("claude-agg: not started: /nonexistent/settings.json");
  });

  it("is an executable with a node shebang that the board never runs", () => {
    const source = readFileSync(ENTRY, "utf8");
    expect(source.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(statSync(ENTRY).mode & 0o111).toBe(0o111);
    expect(source).not.toContain("agg-board");
  });
});

describe("agg-state.mjs watch", () => {
  afterAll(removeHomes);
  const AGG_STATE = join(PACKAGE_DIR, "bin", "agg-state.mjs");

  function newHome(): { home: string; path: string } {
    const home = writeHome({});
    expect(runProgram(home, ["init"], "", AGG_STATE).status).toBe(0);
    return { home, path: join(home, "agg", "watches.json") };
  }

  const { id, title, then, topic, hold_until, repo, branch, path: watched } = GIVEN;
  const ADD = ["watch", "add", id, "--title", title, "--then", then, "--topic", topic];
  ADD.push("--review", hold_until, "--repo", repo, "--branch", branch, "--path", watched);

  it("adds, lists and retires a watch the supervisor reads", () => {
    const { home, path } = newHome();
    const added = runProgram(home, ADD, "", AGG_STATE);
    expect(added).toMatchObject({ status: 0, stdout: "added the watch forge-look\n", stderr: "" });
    expect(readWatches(path)).toEqual({
      ok: true,
      file: { v: 1, next_k: 2, watches: [given(GIVEN)] },
    });
    expect(runProgram(home, ["watch", "list"], "", AGG_STATE).stdout).toContain(
      "watches: github.com/owner/app main: src/forge.ts",
    );
    expect(runProgram(home, ["watch", "retire", id], "", AGG_STATE).status).toBe(0);
    expect(readWatches(path)).toEqual({ ok: true, file: { v: 1, next_k: 2, watches: [] } });
    const left = readdirSync(join(home, "agg")).filter((name) => name.startsWith("."));
    expect(left).toEqual([]);
  });

  it("refuses with exit 2 what is no watch, and writes nothing", () => {
    const { home, path } = newHome();
    const bad = runProgram(home, [...ADD, "--path", "../x"], "", AGG_STATE);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/^agg-state: the watch was not added: .+\n$/);
    const none = runProgram(home, ["watch"], "", AGG_STATE);
    expect(none).toMatchObject({ status: 2, stderr: `agg-state: watch takes ${WATCH_FORMS}\n` });
    expect(existsSync(path)).toBe(false);
  });

  it("leaves a watches.json it cannot use as it is, with exit 1", () => {
    const { home } = newHome();
    const path = writeWatches(join(home, "agg"), '{"v":2}');
    const run = runProgram(home, ADD, "", AGG_STATE);
    const stderr = `agg-state: ${path}: it was written by a newer version\n`;
    expect(run).toMatchObject({ status: 1, stderr });
    expect(readFileSync(path, "utf8")).toBe('{"v":2}');
  });

  it("says how to build the package when it is not built", () => {
    const { home } = newHome();
    const copy = join(home, "package");
    mkdirSync(join(copy, "bin"), { recursive: true });
    copyFileSync(join(PACKAGE_DIR, "package.json"), join(copy, "package.json"));
    copyFileSync(AGG_STATE, join(copy, "bin", "agg-state.mjs"));
    const script = join(copy, "bin", "agg-state.mjs");
    const run = runProgram(home, ["watch", "list"], "", script);
    const build = "run pnpm --dir adapters/claude-agg run build first";
    expect(run).toMatchObject({
      status: 2,
      stderr: `agg-state: watch needs the build: ${build}\n`,
    });
    expect(runProgram(home, ["show"], "", script).status).toBe(0);
    mkdirSync(join(copy, "dist", "supervisor"), { recursive: true });
    writeFileSync(join(copy, "dist", "supervisor", "watch-command.js"), "throw new Error('bad');");
    expect(runProgram(home, ["watch", "list"], "", script)).toMatchObject({
      status: 1,
      stderr: "agg-state: bad\n",
    });
  });
});
