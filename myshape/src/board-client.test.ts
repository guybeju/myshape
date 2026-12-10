// The client (dist/board-client.js) and a board of this home that keeps
// running on its old port: the client must not take it for the board it just
// started. No board service runs here: the client is a copy of dist/ whose
// board-server.js only exits, as the real one does when its port is taken
// while the old board is alive. Not on Windows, where the client needs a pipe
// key (pipe.win32.test.ts).
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const TOKEN = "7d".repeat(32);
const OLD_PORT = 40001;
const NEW_PORT = 40002;

let scratch = "";
let oldBoard: net.Server;
beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tb-client-"));
  fs.cpSync(DIST, path.join(scratch, "dist"), { recursive: true });
  fs.writeFileSync(path.join(scratch, "package.json"), '{"type":"module"}\n');
  fs.writeFileSync(path.join(scratch, "dist", "board-server.js"), "process.exit(0);\n");
  fs.mkdirSync(path.join(scratch, "state", "myshape"), { recursive: true });
  fs.writeFileSync(path.join(scratch, "state", "myshape", "token"), `${TOKEN}\n`);
});
afterEach(async () => {
  await new Promise((resolve) => oldBoard.close(resolve));
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** A board on `port` that answers health and never goes away when told to stop; its requests. */
async function runOldBoard(port: number): Promise<string[]> {
  const ops: string[] = [];
  oldBoard = net.createServer((connection) => {
    connection.on("error", () => {});
    connection.once("data", (chunk) => {
      ops.push((JSON.parse(chunk.toString("utf8")) as { op: string }).op);
      const data = { pid: process.pid, port, code_commit: "test", binding_sha256: "-" };
      connection.end(`${JSON.stringify({ ok: true, line: "ok", data })}\n`);
    });
  });
  const socket = path.join(scratch, "state", "myshape", "board.sock");
  await new Promise<void>((resolve) => oldBoard.listen(socket, resolve));
  return ops;
}

/** Runs `open` for a home whose configured port is NEW_PORT. */
function open(): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const flags = {
    home: scratch,
    root: scratch,
    commit: "test",
    state: path.join(scratch, "state"),
    data: path.join(scratch, "data"),
    config: path.join(scratch, "config"),
    binding: "-",
    exempt: "-",
    port: String(NEW_PORT),
  };
  const args = Object.entries(flags).flatMap(([name, value]) => [`--${name}`, value]);
  return new Promise((resolve) => {
    const client = path.join(scratch, "dist", "board-client.js");
    const child = spawn(process.execPath, [client, ...args, "--", "open"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe.skipIf(process.platform === "win32")("myshape.sh open", () => {
  it("prints no URL while only a board on another port answers", async () => {
    const ops = await runOldBoard(OLD_PORT);
    const result = await open();
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("10 秒內沒有就緒");
    expect(result.stderr).not.toContain(TOKEN);
    expect(result.code).toBe(69);
    expect(new Set(ops)).toEqual(new Set(["health", "stop"]));
  }, 60_000);

  it("prints the URL when the board on the configured port answers", async () => {
    await runOldBoard(NEW_PORT);
    expect(await open()).toEqual({
      code: 0,
      stdout: `http://127.0.0.1:${NEW_PORT}/#t=${TOKEN}\n`,
      stderr: "",
    });
  }, 60_000);
});
