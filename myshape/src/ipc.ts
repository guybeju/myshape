// One request over the board's socket (a named pipe on Windows) and its one
// answer line: the transport the client's commands (board-client.ts) and the
// health probe (health-probe.ts) share, so both read an answer the same way.
import net from "node:net";
import { isRecord } from "./files.js";
import type { BoardRequest, BoardResponse } from "./protocol.js";

/**
 * answer: the first line is a response (a JSON record with a boolean `ok`).
 * absent: nothing listens there and nothing was sent. silent: the connection
 * was accepted but gave no response in time, or bytes that are not one.
 * `received` is every byte that came back, for a caller that must tell a
 * peer that said nothing from one that said something else.
 */
export type Outcome =
  | { kind: "answer"; response: BoardResponse; received: string }
  | { kind: "absent" }
  | { kind: "silent"; sent: boolean; received: string };

export function request(op: string, args: Record<string, unknown> = {}): BoardRequest {
  return { v: 1, op, args };
}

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

/** Sends one request and waits at most `timeoutMs` for the connection to end with its answer. */
export function exchange(
  socket: string,
  message: BoardRequest,
  timeoutMs: number,
): Promise<Outcome> {
  return new Promise((resolve) => {
    const connection = net.connect(socket);
    let received = "";
    let sent = false;
    let settled = false;
    const settle = (outcome: Outcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connection.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => settle({ kind: "silent", sent, received }), timeoutMs);
    connection.setEncoding("utf8");
    connection.on("connect", () => {
      connection.write(`${JSON.stringify(message)}\n`, () => {
        sent = true;
      });
    });
    connection.on("data", (chunk: string) => {
      received += chunk;
    });
    connection.on("end", () => {
      const response = responseIn(received);
      settle(
        response === null
          ? { kind: "silent", sent: true, received }
          : { kind: "answer", response, received },
      );
    });
    connection.on("error", (error: NodeJS.ErrnoException) => {
      if (!sent && (error.code === "ENOENT" || error.code === "ECONNREFUSED"))
        settle({ kind: "absent" });
      else settle({ kind: "silent", sent, received });
    });
  });
}
