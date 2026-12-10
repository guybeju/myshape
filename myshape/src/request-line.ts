// How the service reads the one request line a myshape.sh connection sends.
// A client that connects and sends nothing, or never finishes its line, is
// cut off after a deadline: on Windows the named pipe lets other accounts
// connect, and without one they could hold connections open for as long as
// they like.
import type net from "node:net";

export type RequestLine = { kind: "line"; line: string } | { kind: "too-large" };

/**
 * Calls `onRequest` once, with the first line the client sends, or with
 * "too-large" when `maxBytes` arrive with no newline. A connection that has
 * sent neither within `deadlineMs` of connecting is destroyed and
 * `onRequest` is never called. After the line arrives the deadline no longer
 * applies: the answer may take as long as the request needs.
 */
export function takeRequestLine(
  connection: net.Socket,
  deadlineMs: number,
  maxBytes: number,
  onRequest: (request: RequestLine) => void,
): void {
  let buffered = "";
  let answered = false;
  const timer = setTimeout(() => connection.destroy(), deadlineMs);
  connection.on("close", () => clearTimeout(timer));
  connection.setEncoding("utf8");
  connection.on("data", (chunk: string) => {
    if (answered) return;
    buffered += chunk;
    const newline = buffered.indexOf("\n");
    if (newline === -1 && Buffer.byteLength(buffered) <= maxBytes) return;
    answered = true;
    clearTimeout(timer);
    onRequest(
      newline === -1 ? { kind: "too-large" } : { kind: "line", line: buffered.slice(0, newline) },
    );
  });
}
