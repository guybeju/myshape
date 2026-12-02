// One health request to the board, for the client (board-client.ts health)
// and for a new service that finds its port taken (board-server.ts
// yieldOrFail), so both judge an answer the same way. On Windows the request
// carries a fresh nonce and an answer counts only with the proof of the pipe
// key read together with the pipe's name (pipe-proof.ts), whatever else it
// says: an answer of ok:false without the proof is someone else's too.
import net from "node:net";
import { newNonce, provesKey } from "./pipe-proof.js";
import { isRecord } from "./files.js";
import type { BoardResponse } from "./protocol.js";

/** Where to ask: the socket or pipe, and on Windows the key that named it (pipe.ts endpointOf). */
export interface Endpoint {
  socket: string;
  key: string | null;
}

/**
 * absent: nothing listens there. silent: something accepted the connection
 * but gave no whole answer in time. unproven: an answer without this home's
 * proof (Windows only). answer: what this home's board said.
 */
export type HealthProbe =
  | { kind: "absent" }
  | { kind: "silent" }
  | { kind: "unproven" }
  | { kind: "answer"; response: BoardResponse };

/** The first line of `received` as a response, or null when it is not one. */
function responseIn(received: string): BoardResponse | null {
  try {
    const parsed = JSON.parse(received.split("\n")[0] ?? "") as unknown;
    return isRecord(parsed) && typeof parsed["ok"] === "boolean"
      ? (parsed as unknown as BoardResponse)
      : null;
  } catch {
    return null;
  }
}

/** Asks `endpoint` for its health once, waiting at most `timeoutMs`. */
export function probeHealth(endpoint: Endpoint, timeoutMs: number): Promise<HealthProbe> {
  const nonce = endpoint.key === null ? null : newNonce();
  return new Promise((resolve) => {
    const connection = net.connect(endpoint.socket);
    let received = "";
    let sent = false;
    let settled = false;
    const settle = (probe: HealthProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connection.destroy();
      resolve(probe);
    };
    const judge = (): void => {
      const response = responseIn(received);
      if (response === null) return settle({ kind: "silent" });
      const proof = isRecord(response.data) ? response.data["proof"] : undefined;
      if (endpoint.key !== null && nonce !== null && !provesKey(endpoint.key, nonce, proof))
        return settle({ kind: "unproven" });
      settle({ kind: "answer", response });
    };
    const timer = setTimeout(() => settle({ kind: "silent" }), timeoutMs);
    connection.setEncoding("utf8");
    connection.on("connect", () => {
      const args = nonce === null ? {} : { nonce };
      connection.write(`${JSON.stringify({ v: 1, op: "health", args })}\n`, () => {
        sent = true;
      });
    });
    connection.on("data", (chunk: string) => {
      received += chunk;
    });
    connection.on("end", judge);
    connection.on("error", (error: NodeJS.ErrnoException) => {
      if (!sent && (error.code === "ENOENT" || error.code === "ECONNREFUSED"))
        settle({ kind: "absent" });
      else settle({ kind: "silent" });
    });
  });
}
