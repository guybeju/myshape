import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { newNonce, pipeProof, proofFor, provesKey } from "./pipe-proof.js";

const KEY = "1f".repeat(32);
const OTHER_KEY = "2e".repeat(32);

describe("the pipe proof", () => {
  it("is HMAC-SHA256 of the nonce under the key's bytes", () => {
    const nonce = newNonce();
    const expected = crypto
      .createHmac("sha256", Buffer.from(KEY, "hex"))
      .update(nonce)
      .digest("hex");
    expect(pipeProof(KEY, nonce)).toBe(expected);
  });

  it("accepts the board's answer to the nonce the client sent", () => {
    const nonce = newNonce();
    expect(provesKey(KEY, nonce, proofFor(KEY, nonce))).toBe(true);
  });

  it("refuses an answer made with another key", () => {
    const nonce = newNonce();
    expect(provesKey(KEY, nonce, proofFor(OTHER_KEY, nonce))).toBe(false);
  });

  it("refuses a health answer with no proof, or one that is not 64 hex characters", () => {
    const nonce = newNonce();
    const good = pipeProof(KEY, nonce);
    for (const proof of [
      undefined,
      null,
      "",
      42,
      good.slice(0, 63),
      `${good}0`,
      good.toUpperCase(),
    ])
      expect(provesKey(KEY, nonce, proof)).toBe(false);
  });

  it("refuses an answer recorded for an earlier nonce", () => {
    const earlier = newNonce();
    const recorded = proofFor(KEY, earlier);
    const nonce = newNonce();
    expect(nonce).not.toBe(earlier);
    expect(provesKey(KEY, nonce, recorded)).toBe(false);
  });

  it("is given by the board only for a 64-hex nonce and only when it has a key", () => {
    const nonce = newNonce();
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(proofFor(null, nonce)).toBeNull();
    for (const bad of [undefined, 7, "", "zz".repeat(32), nonce.slice(1)])
      expect(proofFor(KEY, bad)).toBeNull();
  });
});
