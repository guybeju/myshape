import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { removeTrees } from "./fixtures.test-helper.js";
import { jam } from "./harness.test-helper.js";
import { removeSessionDir } from "./session-dir.js";

const scratch = mkdtempSync(join(tmpdir(), "claude-agg-session-dir-"));
afterAll(() => removeTrees([scratch]));

/** Removes `dir` as the supervisor does, and returns what it logged. */
function remove(dir: string): string[] {
  const logs: string[] = [];
  removeSessionDir(dir, (line) => logs.push(line));
  return logs;
}

describe("removeSessionDir", () => {
  it("removes the folder and all it holds, and logs nothing", () => {
    const dir = join(scratch, "full");
    mkdirSync(join(dir, "inner"), { recursive: true });
    writeFileSync(join(dir, "inner", "file"), "x");
    expect(remove(dir)).toEqual([]);
    expect(existsSync(dir)).toBe(false);
  });

  it("takes a folder that is already gone as removed", () => {
    expect(remove(join(scratch, "gone"))).toEqual([]);
  });

  it("logs the folder and the error code, and no name from inside it, when it cannot", () => {
    const dir = join(scratch, "stuck");
    mkdirSync(dir);
    jam(dir);
    expect(remove(dir)).toEqual([`could not remove the session folder ${dir} (EACCES); it stays`]);
    expect(existsSync(dir)).toBe(true);
  });
});
