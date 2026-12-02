import { describe, expect, it } from "vitest";
import { confirmProgram, emptyConfirmations } from "./confirmations.js";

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

  it.runIf(process.platform !== "win32")("confirms an absolute POSIX path", () => {
    const result = confirmProgram(
      emptyConfirmations(),
      input("/x/agg.mjs"),
      "2026-12-02T00:00:00Z",
    );
    expect(result.ok).toBe(true);
  });

  it.runIf(process.platform === "win32")("confirms a drive-letter path on Windows", () => {
    const result = confirmProgram(
      emptyConfirmations(),
      input("C:/x/agg.mjs"),
      "2026-12-02T00:00:00Z",
    );
    expect(result.ok).toBe(true);
  });
});
