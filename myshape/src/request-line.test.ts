import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { takeRequestLine } from "./request-line.js";
import type { RequestLine } from "./request-line.js";

let servers: net.Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(() => resolve(null)))),
  );
  servers = [];
});

/** A server on a free local port that reads each connection with takeRequestLine. */
function serve(
  deadlineMs: number,
  maxBytes: number,
  onRequest: (request: RequestLine, connection: net.Socket) => void,
): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer((connection) => {
      connection.on("error", () => {});
      takeRequestLine(connection, deadlineMs, maxBytes, (request) =>
        onRequest(request, connection),
      );
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
}

/** Connects, sends `text`, and resolves with what came back and how long until the close. */
function visit(port: number, text: string): Promise<{ received: string; ms: number }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const connection = net.connect(port, "127.0.0.1");
    let received = "";
    connection.setEncoding("utf8");
    connection.on("connect", () => {
      if (text !== "") connection.write(text);
    });
    connection.on("data", (chunk: string) => {
      received += chunk;
    });
    connection.on("error", () => {});
    connection.on("close", () => resolve({ received, ms: Date.now() - started }));
  });
}

describe("takeRequestLine", () => {
  it("closes a connection that sends nothing once the deadline passes", async () => {
    const seen: RequestLine[] = [];
    const port = await serve(150, 1024, (request) => seen.push(request));
    const { received, ms } = await visit(port, "");
    expect(received).toBe("");
    expect(ms).toBeGreaterThanOrEqual(100);
    expect(ms).toBeLessThan(5000);
    expect(seen).toEqual([]);
  });

  it("closes a connection that never finishes its line", async () => {
    const seen: RequestLine[] = [];
    const port = await serve(150, 1024, (request) => seen.push(request));
    const { received } = await visit(port, '{"v":1,"op":"health"');
    expect(received).toBe("");
    expect(seen).toEqual([]);
  });

  it("hands over the first line, and the answer may come after the deadline", async () => {
    const seen: RequestLine[] = [];
    const port = await serve(100, 1024, (request, connection) => {
      seen.push(request);
      setTimeout(() => connection.end("answer\n"), 300);
    });
    const { received } = await visit(port, "first\nsecond\n");
    expect(seen).toEqual([{ kind: "line", line: "first" }]);
    expect(received).toBe("answer\n");
  });

  it("says too-large when more than the limit arrives with no newline", async () => {
    const seen: RequestLine[] = [];
    const port = await serve(5000, 16, (request, connection) => {
      seen.push(request);
      connection.end("too large\n");
    });
    const { received } = await visit(port, "x".repeat(17));
    expect(seen).toEqual([{ kind: "too-large" }]);
    expect(received).toBe("too large\n");
  });
});
