// The repository checks text out with LF on every platform (.gitattributes):
// a Windows clone with core.autocrlf=true would otherwise get CRLF, so
// check-dist.sh would fail and the SHA-256 the page confirms for an
// aggregator's program would differ from the repository's bytes. The test
// reads the working tree's line endings, not only the attribute: a clone made
// before .gitattributes keeps its CRLF files until they are checked out again.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** `git ls-files --eol` for one file: index and working-tree endings, and the attribute. */
function lineEndings(file: string): string | null {
  try {
    return execFileSync("git", ["-C", ROOT, "ls-files", "--eol", "--", file], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

const inGit = (lineEndings("README.md") ?? "") !== "";

describe.runIf(inGit)("the checkout", () => {
  it("is LF on disk for the scripts, a source, the built service and the aggregator's program", () => {
    for (const file of [
      "bin/myshape.sh",
      "myshape/src/layout.ts",
      "myshape/dist/board-server.js",
      "adapters/claude-agg/bin/agg-board.mjs",
    ]) {
      const endings = lineEndings(file);
      expect(endings, file).toMatch(/\bw\/lf\b/);
      expect(endings, file).toMatch(/\beol=lf\b/);
    }
  });
});
