import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { removeHomes, removeTrees, writeHome } from "./fixtures.test-helper.js";

const scratch = mkdtempSync(join(tmpdir(), "claude-agg-removal-"));
afterAll(() => removeTrees([scratch]));

/** A folder holding a 0400 file and a 0500 folder with a file in it, as a failed test leaves. */
function readOnlyInside(dir: string): void {
  const identity = join(dir, ".claude-agg-identity", "s-1");
  mkdirSync(identity, { recursive: true });
  writeFileSync(join(identity, ".gitconfig"), "[user]\n", { mode: 0o400 });
  const handled = join(dir, "inbox", "handled");
  mkdirSync(handled, { recursive: true });
  writeFileSync(join(handled, "w-1.json"), "{}");
  chmodSync(handled, 0o500);
  chmodSync(join(dir, "inbox"), 0o500);
}

describe("removeHomes", () => {
  it("removes a home holding a read-only file and read-only folders", () => {
    const home = writeHome({});
    readOnlyInside(home);
    removeHomes();
    expect(existsSync(home)).toBe(false);
  });
});

describe("removeTrees", () => {
  it("removes every folder it can, then names each one it could not", () => {
    const locked = join(scratch, "locked");
    const stuck = join(locked, "stuck");
    mkdirSync(stuck, { recursive: true });
    chmodSync(locked, 0o500);
    const free = join(scratch, "free");
    mkdirSync(free);
    readOnlyInside(free);
    try {
      expect(() => removeTrees([stuck, free])).toThrow(`could not remove ${stuck}`);
      expect(existsSync(free)).toBe(false);
      expect(existsSync(stuck)).toBe(true);
    } finally {
      chmodSync(locked, 0o700);
    }
  });
});
