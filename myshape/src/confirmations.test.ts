import { describe, expect, it } from "vitest";
import { confirmProgram, emptyConfirmations, isProgramPath } from "./confirmations.js";

const SHA = "a".repeat(64);
const input = (path: string) => ({ path, sha256: SHA, binding_sha256: SHA, roles: ["feed"] });

describe("confirmProgram", () => {
  it("refuses a relative path", () => {
    const result = confirmProgram(
      emptyConfirmations(),
      input("bin/agg.mjs"),
      "2026-12-02T00:00:00Z",
    );
    expect(result.ok).toBe(false);
  });

  it("confirms an absolute POSIX path off Windows, and refuses a drive-letter one", () => {
    const at = "2026-12-02T00:00:00Z";
    expect(confirmProgram(emptyConfirmations(), input("/x/agg.mjs"), at, "linux").ok).toBe(true);
    expect(confirmProgram(emptyConfirmations(), input("C:/x/agg.mjs"), at, "linux").ok).toBe(false);
  });

  it("confirms a drive-letter path on Windows", () => {
    const at = "2026-12-02T00:00:00Z";
    expect(confirmProgram(emptyConfirmations(), input("C:/x/agg.mjs"), at, "win32").ok).toBe(true);
    expect(confirmProgram(emptyConfirmations(), input("C:\\x\\agg.mjs"), at, "win32").ok).toBe(
      true,
    );
  });
});

describe("isProgramPath", () => {
  it("takes an absolute POSIX path off Windows, and nothing else", () => {
    expect(isProgramPath("/opt/agg/feed.mjs", "linux")).toBe(true);
    expect(isProgramPath("C:/agg/feed.mjs", "linux")).toBe(false);
    expect(isProgramPath("bin/feed", "darwin")).toBe(false);
  });

  it("takes a drive-letter path on Windows, either slash, and refuses a relative one", () => {
    expect(isProgramPath("C:/agg/feed.mjs", "win32")).toBe(true);
    expect(isProgramPath("C:\\agg\\feed.mjs", "win32")).toBe(true);
    expect(isProgramPath("bin/feed.mjs", "win32")).toBe(false);
    expect(isProgramPath("C:feed.mjs", "win32")).toBe(false);
  });

  it("refuses on Windows a UNC path and one rooted on the current drive", () => {
    for (const program of [
      "\\\\host\\share\\feed.exe",
      "//host/share/feed.exe",
      "\\agg\\feed.exe",
      "/opt/agg/feed.mjs",
    ])
      expect(isProgramPath(program, "win32")).toBe(false);
  });

  it("refuses on Windows a ':' past the drive letter (an alternate data stream)", () => {
    expect(isProgramPath("C:/agg/notes.txt:x.exe", "win32")).toBe(false);
    expect(isProgramPath("C:\\agg\\feed.mjs:s", "win32")).toBe(false);
  });
});
