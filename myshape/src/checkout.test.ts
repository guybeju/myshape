// The repository checks text out with LF on every platform (.gitattributes):
// a Windows clone with core.autocrlf=true would otherwise get CRLF, so
// check-dist.sh would fail and the SHA-256 the page confirms for an
// aggregator's program would differ from the repository's bytes.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function gitAttribute(file: string): string | null {
  try {
    return execFileSync("git", ["-C", ROOT, "check-attr", "eol", "--", file], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

const inGit = gitAttribute("README.md") !== null;

describe.runIf(inGit)("the checkout", () => {
  it("is LF for the scripts, the built service and the aggregator's program", () => {
    for (const file of [
      "bin/myshape.sh",
      "myshape/dist/board-server.js",
      "myshape/src/layout.ts",
      "adapters/claude-agg/bin/agg-board.mjs",
    ]) {
      expect(gitAttribute(file)).toBe(`${file}: eol: lf`);
    }
  });
});
