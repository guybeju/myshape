// The answer that shows a health reply on Windows comes from this home's
// board. A named pipe's name can be listed while it exists, and the pipe key
// that named it is left behind whenever the board ends without its stop
// (logoff, reboot, Task Manager), so another account that saw the name can
// listen on it later. The name alone therefore proves nothing: the client
// sends a fresh random nonce with `health`, the board answers
// HMAC-SHA256(pipe key, nonce), and the client checks that answer with the
// key it read. Only the owner can read the key, so only the board that made
// it can answer, and an answer recorded once is no answer to the next nonce.
// On Linux and macOS there is no key (the socket's 0700 directory keeps other
// accounts out) and nothing here is used.
import crypto from "node:crypto";

const HEX_64 = /^[0-9a-f]{64}$/;

/** A fresh nonce for one health request: 32 random bytes in hex. */
export function newNonce(): string {
  return crypto.randomBytes(32).toString("hex");
}

/** HMAC-SHA256 of the nonce, keyed with the pipe key's 32 bytes, in hex. */
export function pipeProof(key: string, nonce: string): string {
  return crypto.createHmac("sha256", Buffer.from(key, "hex")).update(nonce, "utf8").digest("hex");
}

/**
 * The board's side: the proof to put in its health answer, or null when the
 * request carries no nonce of the right shape or this run has no key.
 */
export function proofFor(key: string | null, nonce: unknown): string | null {
  return key !== null && typeof nonce === "string" && HEX_64.test(nonce)
    ? pipeProof(key, nonce)
    : null;
}

/**
 * The client's side: whether `proof` is the answer to `nonce` under `key`.
 * Anything that is not 64 hex characters fails; the rest is compared in
 * constant time.
 */
export function provesKey(key: string, nonce: string, proof: unknown): boolean {
  if (typeof proof !== "string" || !HEX_64.test(proof)) return false;
  return crypto.timingSafeEqual(
    Buffer.from(proof, "hex"),
    Buffer.from(pipeProof(key, nonce), "hex"),
  );
}
