// One health request to the board, for the client (board-client.ts health)
// and for a new service that finds its port taken (board-server.ts
// yieldOrFail), so both judge an answer the same way. On Windows the request
// carries a fresh nonce, and whatever comes back counts only with the proof
// of the pipe key read together with the pipe's name (pipe-proof.ts): any
// bytes without it, ok:false or not JSON at all, are someone else's. Only a
// peer that sends nothing is "silent".
import { isRecord } from "./files.js";
import { exchange, request } from "./ipc.js";
import { newNonce, provesKey } from "./pipe-proof.js";
import type { Endpoint } from "./pipe.js";
import type { BoardResponse } from "./protocol.js";

/**
 * absent: nothing listens there. silent: something accepted the connection
 * but sent nothing back in time (or, with no key, nothing that is a
 * response). unproven: bytes without this home's proof (Windows only).
 * answer: what this home's board said.
 */
export type HealthProbe =
  | { kind: "absent" }
  | { kind: "silent" }
  | { kind: "unproven" }
  | { kind: "answer"; response: BoardResponse };

/** Asks `endpoint` for its health once, waiting at most `timeoutMs`. */
export async function probeHealth(endpoint: Endpoint, timeoutMs: number): Promise<HealthProbe> {
  const nonce = endpoint.key === null ? null : newNonce();
  const outcome = await exchange(
    endpoint.socket,
    request("health", nonce === null ? {} : { nonce }),
    timeoutMs,
  );
  if (outcome.kind === "absent") return { kind: "absent" };
  if (endpoint.key !== null && nonce !== null) {
    const data = outcome.kind === "answer" ? outcome.response.data : undefined;
    const proof = isRecord(data) ? data["proof"] : undefined;
    if (!provesKey(endpoint.key, nonce, proof))
      return outcome.received === "" ? { kind: "silent" } : { kind: "unproven" };
  }
  return outcome.kind === "answer"
    ? { kind: "answer", response: outcome.response }
    : { kind: "silent" };
}
