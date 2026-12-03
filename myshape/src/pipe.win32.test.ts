// The Windows pipe's life with the real service (dist/board-server.js): the
// service makes a fresh pipe key when it starts as the board, answers on the
// pipe that key names, proves the key in its health answers, and removes the
// key when it stops, so a name seen during one run is never listened on
// again. And the client (dist/board-client.js) refuses a pipe that answers on
// the key's name without proving the key. Windows only (the describe.runIf
// below): elsewhere the service listens on board.sock, which
// test/stage-2-service.sh covers.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PIPE_KEY_NAME, pipeName } from "./pipe.js";
import { newNonce, pipeProof, provesKey } from "./pipe-proof.js";
import { STOPPED_LINE } from "./protocol.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVER = path.join(ROOT, "myshape", "dist", "board-server.js");
const CLIENT = path.join(ROOT, "myshape", "dist", "board-client.js");
/** What a fake board says when it answers ok:false: never to be printed as the board's. */
const FAKE_LINE = "FAKE stopped nothing";

let children: ChildProcess[] = [];
let homes: string[] = [];
let fakes: net.Server[] = [];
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
  await Promise.all(fakes.map((fake) => new Promise((resolve) => fake.close(() => resolve(null)))));
  fakes = [];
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
function ask(pipe: string, op: string, args: Record<string, unknown> = {}): Promise<string> {
  return new Promise((resolve) => {
    const connection = net.connect(pipe);
    let data = "";
    connection.on("connect", () => connection.write(`${JSON.stringify({ v: 1, op, args })}\n`));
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

/** The flags myshape.sh passes to both programs, for a home with no binding. */
function configArgs(home: string, port: number): string[] {
  const config = {
    home,
    root: ROOT,
    commit: "test",
    state: path.join(home, "state"),
    data: path.join(home, "data"),
    config: path.join(home, "config"),
  };
  return [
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
}

function makeHome(): { home: string; runtimeDir: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tb-pipe-"));
  homes.push(home);
  const runtimeDir = path.join(home, "state", "myshape");
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(path.join(home, "config"), { recursive: true });
  return { home, runtimeDir };
}

async function start(home: string, port: number): Promise<{ child: ChildProcess; pipe: string }> {
  const runtimeDir = path.join(home, "state", "myshape");
  const child = spawn(process.execPath, [SERVER, ...configArgs(home, port)], {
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

/** Runs the client like myshape.sh does; resolves with its exit code and output. */
function client(
  home: string,
  port: number,
  sub: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLIENT, ...configArgs(home, port), "--", sub], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * How a fake answers health: a healthy-looking "ok" reply with a proof made
 * with a key of its own; ok:false with its own text; a line that is not
 * JSON; {}; {"ok":"yes"}; or nothing at all (the connection ends empty).
 */
type FakeHealth = "ok" | "refused" | "not-json" | "empty-record" | "ok-yes" | "nothing";

/** The bytes a fake sends back to health. */
function fakeHealthReply(answer: FakeHealth, data: Record<string, unknown>): string {
  switch (answer) {
    case "ok":
      return `${JSON.stringify({ ok: true, line: "ok", data })}\n`;
    case "refused":
      return `${JSON.stringify({ ok: false, code: "refused", line: FAKE_LINE })}\n`;
    case "not-json":
      return `${FAKE_LINE}\n`;
    case "empty-record":
      return "{}\n";
    case "ok-yes":
      return `${JSON.stringify({ ok: "yes", line: FAKE_LINE })}\n`;
    case "nothing":
      return "";
  }
}

/**
 * Another account's pipe on the name a left-behind key names: it saw the
 * name, not the key. It answers health as `answer` says, and every other
 * request (stop among them) with ok:true and its own text, as if it had
 * done it.
 */
function fakeBoard(pipe: string, port: number, answer: FakeHealth = "ok"): Promise<string[]> {
  const ops: string[] = [];
  const ownKey = "5a".repeat(32);
  return new Promise((resolve, reject) => {
    const fake = net.createServer((connection) => {
      let line = "";
      connection.setEncoding("utf8");
      connection.on("error", () => {});
      connection.on("data", (chunk: string) => {
        line += chunk;
        if (!line.includes("\n")) return;
        const request = JSON.parse(line.split("\n")[0] ?? "{}") as {
          op: string;
          args: { nonce?: string };
        };
        ops.push(request.op);
        const data = {
          pid: 4242,
          port,
          code_commit: "test",
          binding_sha256: "-",
          root: ROOT,
          boot_id: "fake",
          started_at: "2026-12-01T00:00:00Z",
          proof: pipeProof(ownKey, request.args.nonce ?? newNonce()),
        };
        connection.end(
          request.op === "health"
            ? fakeHealthReply(answer, data)
            : `${JSON.stringify({ ok: true, line: FAKE_LINE })}\n`,
        );
      });
    });
    fakes.push(fake);
    fake.on("error", reject);
    fake.listen(pipe, () => resolve(ops));
  });
}

describe.runIf(process.platform === "win32")("the Windows pipe", () => {
  it("is named afresh at each start and its key is gone after a stop", async () => {
    const { home, runtimeDir } = makeHome();
    const port = await freePort();

    const first = await start(home, port);
    expect(fs.existsSync(path.join(runtimeDir, "board.sock"))).toBe(false);
    // The client's own stop: on Windows it prints its line only once health
    // finds nothing left on the pipe (board-client.ts stop).
    const exited = new Promise((resolve) => first.child.once("exit", resolve));
    const stopped = await client(home, port, "stop");
    expect(stopped).toMatchObject({ code: 0, stdout: `${STOPPED_LINE}\n`, stderr: "" });
    await exited;
    expect(readKey(runtimeDir)).toBeNull();
    const again = await client(home, port, "stop");
    expect(again).toMatchObject({ code: 0, stdout: "ok stop 看板服務本來就沒在跑\n" });
    expect(await ask(first.pipe, "health")).toMatch(/^error /);

    const second = await start(home, port);
    expect(second.pipe).not.toBe(first.pipe);
    expect(await ask(first.pipe, "health")).toMatch(/^error /);
    await stop(second.child, second.pipe);
    expect(readKey(runtimeDir)).toBeNull();
  }, 60000);

  it("answers a health nonce with the HMAC of its key, and the client accepts it", async () => {
    const { home, runtimeDir } = makeHome();
    const port = await freePort();
    const board = await start(home, port);
    const key = readKey(runtimeDir)!;
    const nonce = newNonce();
    const answer = JSON.parse(await ask(board.pipe, "health", { nonce })) as {
      data: { proof?: string };
    };
    expect(provesKey(key, nonce, answer.data.proof)).toBe(true);
    const bare = JSON.parse(await ask(board.pipe, "health")) as { data: { proof?: string } };
    expect(bare.data.proof).toBeUndefined();

    const token = fs.readFileSync(path.join(runtimeDir, "token"), "utf8").trim();
    const opened = await client(home, port, "open");
    expect(opened.stderr).toBe("");
    expect(opened.stdout).toBe(`http://127.0.0.1:${port}/#t=${token}\n`);
    expect(opened.code).toBe(0);
    await stop(board.child, board.pipe);
  }, 60000);

  for (const answer of ["ok", "refused", "not-json", "empty-record", "ok-yes"] as const) {
    it(`is refused by the client when it answers health "${answer}" without the key, and none of its text or the token is printed`, async () => {
      const { home, runtimeDir } = makeHome();
      const port = await freePort();
      // A board that ended without its stop (logoff, Task Manager) left its key.
      const staleKey = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
      const token = "7d".repeat(32);
      fs.writeFileSync(path.join(runtimeDir, "token"), `${token}\n`);
      const ops = await fakeBoard(pipeName(staleKey), port, answer);

      for (const sub of ["open", "stop", "restart"]) {
        const result = await client(home, port, sub);
        expect(result.code, sub).toBe(69);
        expect(result.stdout, sub).toBe("");
        expect(result.stdout + result.stderr, sub).not.toContain(token);
        expect(result.stderr, sub).not.toContain(FAKE_LINE);
        expect(result.stderr, sub).toContain("證明不了自己有 pipe-key");
        expect(result.stderr, sub).toContain(path.join(runtimeDir, PIPE_KEY_NAME));
      }
      const status = await client(home, port, "status");
      expect(status.code).toBe(0);
      expect(status.stdout).toContain(
        "看板服務：named pipe 上回答的不是這個 home 的看板（證明不了 pipe-key）",
      );
      expect(status.stdout + status.stderr).not.toContain(token);
      expect(status.stdout + status.stderr).not.toContain(FAKE_LINE);
      // open and restart asked for health and tried stop, in case it was this
      // home's old board; no request carrying the captain's data reached it.
      expect(new Set(ops)).toEqual(new Set(["health", "stop"]));
      expect(readKey(runtimeDir)).toBe(staleKey);
    }, 60000);
  }

  it("does not print or trust a stop reply from a pipe that says nothing to health", async () => {
    const { home, runtimeDir } = makeHome();
    const port = await freePort();
    const staleKey = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
    const token = "7d".repeat(32);
    fs.writeFileSync(path.join(runtimeDir, "token"), `${token}\n`);
    const ops = await fakeBoard(pipeName(staleKey), port, "nothing");
    const keyFile = path.join(runtimeDir, PIPE_KEY_NAME);

    // It looks like a hung board: stop is still sent (the owner's open
    // decision), but its ok:true reply is neither printed nor taken as done.
    const stopped = await client(home, port, "stop");
    expect(stopped.code).toBe(1);
    expect(stopped.stdout).toBe("");
    expect(stopped.stderr).not.toContain(FAKE_LINE);
    expect(stopped.stderr).toContain("看板服務沒有回應，stop 之後也沒有停下來");
    expect(stopped.stderr).toContain(`刪掉 ${keyFile} 再試`);
    for (const sub of ["open", "restart"]) {
      const result = await client(home, port, sub);
      expect(result.code, sub).toBe(69);
      expect(result.stdout, sub).toBe("");
      expect(result.stdout + result.stderr, sub).not.toContain(token);
      expect(result.stderr, sub).not.toContain(FAKE_LINE);
      expect(result.stderr, sub).toContain(`刪掉 ${keyFile} 再試`);
    }
    const status = await client(home, port, "status");
    expect(status.stdout).toContain("看板服務：沒有回應");
    expect(status.stdout + status.stderr).not.toContain(FAKE_LINE);
    expect(new Set(ops)).toEqual(new Set(["health", "stop"]));
  }, 60000);

  it("is not yielded to by a new service when the port is taken and the pipe cannot prove the key", async () => {
    const { home, runtimeDir } = makeHome();
    const holder = net.createServer();
    fakes.push(holder);
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
    const port = (holder.address() as net.AddressInfo).port;
    const staleKey = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
    const ops = await fakeBoard(pipeName(staleKey), port);

    const child = spawn(process.execPath, [SERVER, ...configArgs(home, port)], {
      cwd: runtimeDir,
      stdio: "ignore",
      windowsHide: true,
    });
    children.push(child);
    const code = await new Promise((resolve) => child.once("exit", resolve));
    expect(code).toBe(1);
    expect(fs.readFileSync(path.join(runtimeDir, "startup-error"), "utf8")).toContain(
      `埠 ${port} 被別的程式佔用`,
    );
    expect(ops).toEqual(["health"]);
    expect(readKey(runtimeDir)).toBe(staleKey);
  }, 60000);

  it("tells the captain to end the node process when the pipe hangs, without running ps", async () => {
    const { home, runtimeDir } = makeHome();
    const port = await freePort();
    const key = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${key}\n`);
    // A live pid that is not the board: this test's own process.
    fs.writeFileSync(path.join(runtimeDir, "pid"), `${process.pid}\n`);
    const held: net.Socket[] = [];
    const silent = net.createServer((connection) => {
      connection.on("error", () => {});
      held.push(connection);
    });
    fakes.push(silent);
    await new Promise<void>((resolve) => silent.listen(pipeName(key), resolve));

    const result = await client(home, port, "open");
    for (const connection of held) connection.destroy();
    expect(result.code).toBe(69);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("看板服務沒有回應，而且找不到它的程序");
    expect(result.stderr).toContain("在工作管理員結束執行 board-server.js 的 node 程序");
    expect(result.stderr).toContain(`刪掉 ${path.join(runtimeDir, PIPE_KEY_NAME)} 再試`);
  }, 60000);
});
