// The Windows pipe's life with the real service (dist/board-server.js): the
// service makes a fresh pipe key when it starts as the board, answers on the
// pipe that key names, and removes the key when it stops, so a name seen
// during one run is never listened on again. Windows only (the describe.runIf
// below): elsewhere the service listens on board.sock, which
// test/stage-2-service.sh covers.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PIPE_KEY_NAME, pipeName } from "./layout.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVER = path.join(ROOT, "myshape", "dist", "board-server.js");

let children: ChildProcess[] = [];
let homes: string[] = [];
afterEach(async () => {
  const exits = children
    .filter((child) => child.exitCode === null && child.signalCode === null)
    .map((child) => {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      return exited;
    });
  await Promise.all(exits);
  children = [];
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
  homes = [];
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

/** One request over the pipe; the first answer line, or the error's code. */
function ask(pipe: string, op: string): Promise<string> {
  return new Promise((resolve) => {
    const connection = net.connect(pipe);
    let data = "";
    connection.on("connect", () => connection.write(`${JSON.stringify({ v: 1, op, args: {} })}\n`));
    connection.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.includes("\n")) {
        connection.destroy();
        resolve(data.split("\n")[0] ?? "");
      }
    });
    connection.on("error", (error: NodeJS.ErrnoException) => resolve(`error ${error.code ?? ""}`));
  });
}

async function until<T>(what: string, probe: () => T | null | Promise<T | null>): Promise<T> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function readKey(runtimeDir: string): string | null {
  try {
    return fs.readFileSync(path.join(runtimeDir, PIPE_KEY_NAME), "utf8").trim();
  } catch {
    return null;
  }
}

async function start(home: string, port: number): Promise<{ child: ChildProcess; pipe: string }> {
  const runtimeDir = path.join(home, "state", "myshape");
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(path.join(home, "config"), { recursive: true });
  const config = {
    home,
    root: ROOT,
    commit: "test",
    state: path.join(home, "state"),
    data: path.join(home, "data"),
    config: path.join(home, "config"),
  };
  const args = [
    SERVER,
    ...(["home", "root", "commit", "state", "data", "config"] as const).flatMap((name) => [
      `--${name}`,
      config[name],
    ]),
    "--binding",
    "-",
    "--exempt",
    "-",
    "--port",
    String(port),
  ];
  const child = spawn(process.execPath, args, {
    cwd: runtimeDir,
    stdio: "ignore",
    windowsHide: true,
  });
  children.push(child);
  const pipe = await until("the service to answer on its pipe", async () => {
    const key = readKey(runtimeDir);
    if (key === null) return null;
    const name = pipeName(key);
    return (await ask(name, "health")).includes('"ok":true') ? name : null;
  });
  return { child, pipe };
}

async function stop(child: ChildProcess, pipe: string): Promise<void> {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  await ask(pipe, "stop");
  await exited;
}

describe.runIf(process.platform === "win32")("the Windows pipe", () => {
  it("is named afresh at each start and its key is gone after a stop", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "tb-pipe-"));
    homes.push(home);
    const runtimeDir = path.join(home, "state", "myshape");
    const port = await freePort();

    const first = await start(home, port);
    expect(fs.existsSync(path.join(runtimeDir, "board.sock"))).toBe(false);
    await stop(first.child, first.pipe);
    expect(readKey(runtimeDir)).toBeNull();
    expect(await ask(first.pipe, "health")).toMatch(/^error /);

    const second = await start(home, port);
    expect(second.pipe).not.toBe(first.pipe);
    expect(await ask(first.pipe, "health")).toMatch(/^error /);
    await stop(second.child, second.pipe);
    expect(readKey(runtimeDir)).toBeNull();
  }, 60000);
});
