import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTrees } from "./fixtures.test-helper.js";
import { jam } from "./harness.test-helper.js";

describe("jam", () => {
  const scratch = mkdtempSync(join(tmpdir(), "claude-agg-jam-"));
  const before = process.cwd();
  beforeAll(() => process.chdir(scratch));
  afterAll(() => {
    process.chdir(before);
    removeTrees([scratch]);
  });

  it.each(["", "."])("refuses %j, which is the working directory, and makes nothing", (dir) => {
    expect(() => jam(dir)).toThrow("not an absolute path");
    expect(readdirSync(scratch)).toEqual([]);
  });
});
