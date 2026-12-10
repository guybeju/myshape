// The Windows pipe's life with the real service (dist/board-server.js): the
// service makes a fresh pipe key when it starts as the board, answers on the
// pipe that key names, proves the key in its health answers, and removes the
// key when it stops, so a name seen during one run is never listened on
// again. And the client (dist/board-client.js) sends a pipe that answers on
// the key's name without proving the key, or says nothing, nothing but
// health: a command that needs the board starts a fresh one on a new pipe.
// Windows only (the describe.runIf below): elsewhere the service listens on
// board.sock, which test/stage-2-service.sh covers.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isAlive, readPidFile } from "./files.js";
import { PIPE_KEY_NAME, pipeName } from "./pipe.js";
import { newNonce, pipeProof, provesKey } from "./pipe-proof.js";
import {
  NOT_THIS_HOME_LINE,
  NO_LONGER_ANSWERS_LINE,
  STOPPED_LINE,
  UNPROVEN_STATE_LINE,
} from "./protocol.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVER = path.join(ROOT, "myshape", "dist", "board-server.js");
const CLIENT = path.join(ROOT, "myshape", "dist", "board-client.js");
/** What a fake board says when it answers ok:false: never to be printed as the board's. */
const FAKE_LINE = "FAKE stopped nothing";

let children: ChildProcess[] = [];
let homes: string[] = [];
let fakes: net.Server[] = [];
let clientBoards: number[] = [];
/** Connections the fake pipes took (a hanging pipe keeps them open); closed after each test. */
let held: net.Socket[] = [];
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
  for (const connection of held) connection.destroy();
  held = [];
  await Promise.all(fakes.map((fake) => new Promise((resolve) => fake.close(() => resolve(null)))));
  fakes = [];
  // A board the client started (detached) that a failed test left running.
  for (const pid of clientBoards) {
    if (!isAlive(pid)) continue;
    process.kill(pid);
    while (isAlive(pid)) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  clientBoards = [];
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
  homes = [];
});

/** The pid of the board the client just started for this home; ended after the test if still alive. */
function clientBoard(runtimeDir: string): number {
  const pid = readPidFile(path.join(runtimeDir, "pid"));
  expect(pid).not.toBeNull();
  clientBoards.push(pid as number);
  return pid as number;
}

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
  ...args: string[]
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLIENT, ...configArgs(home, port), "--", sub, ...args], {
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

/** A request a fake pipe read: its op and nonce. */
interface FakeRequest {
  op: string;
  args: { nonce?: string };
}

/**
 * Serves `pipe` with a server that reads each connection's first request
 * line, records its op in the returned list, and hands it to `onRequest`.
 */
function fakePipe(
  pipe: string,
  onRequest: (connection: net.Socket, request: FakeRequest) => void,
): Promise<string[]> {
  const ops: string[] = [];
  return new Promise((resolve, reject) => {
    const fake = net.createServer((connection) => {
      held.push(connection);
      let line = "";
      connection.setEncoding("utf8");
      connection.on("error", () => {});
      connection.on("data", (chunk: string) => {
        if (line.includes("\n")) return;
        line += chunk;
        if (!line.includes("\n")) return;
        const request = JSON.parse(line.split("\n")[0] ?? "{}") as FakeRequest;
        request.args ??= {};
        ops.push(request.op);
        onRequest(connection, request);
      });
    });
    fakes.push(fake);
    fake.on("error", reject);
    fake.listen(pipe, () => resolve(ops));
  });
}

/**
 * Another account's pipe on the name a left-behind key names: it saw the
 * name, not the key. It answers health as `answer` says, with a proof made
 * with the key `keyFor` gives for the request (by default a key of its own),
 * and would answer every other request (stop among them) with ok:true and
 * its own text, as if it had done it; the client must send it none.
 */
function fakeBoard(
  pipe: string,
  port: number,
  answer: FakeHealth = "ok",
  keyFor: (op: string) => string = () => "5a".repeat(32),
): Promise<string[]> {
  return fakePipe(pipe, (connection, request) => {
    const data = {
      pid: 4242,
      port,
      code_commit: "test",
      binding_sha256: "-",
      root: ROOT,
      boot_id: "fake",
      started_at: "2026-12-01T00:00:00Z",
      proof: pipeProof(keyFor(request.op), request.args.nonce ?? newNonce()),
    };
    connection.end(
      request.op === "health"
        ? fakeHealthReply(answer, data)
        : `${JSON.stringify({ ok: true, line: FAKE_LINE })}\n`,
    );
  });
}

/**
 * A pipe on `pipe` that takes each connection, reads the request and never
 * answers or closes (a hung board, or someone stalling); the ops it got.
 */
function hangingPipe(pipe: string): Promise<string[]> {
  return fakePipe(pipe, () => {});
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

  for (const answer of [
    "ok",
    "refused",
    "not-json",
    "empty-record",
    "ok-yes",
    "nothing",
  ] as const) {
    it(`is sent nothing but health when it answers "${answer}" without the key: stop sends nothing, open and restart start a fresh board on a new pipe`, async () => {
      const { home, runtimeDir } = makeHome();
      const port = await freePort();
      // A board that ended without its stop (logoff, Task Manager) left its key.
      const keyFile = path.join(runtimeDir, PIPE_KEY_NAME);
      const staleKey = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(keyFile, `${staleKey}\n`);
      const token = "7d".repeat(32);
      fs.writeFileSync(path.join(runtimeDir, "token"), `${token}\n`);
      const stalePipe = pipeName(staleKey);
      const ops = await fakeBoard(stalePipe, port, answer);
      const silent = answer === "nothing";

      const status = await client(home, port, "status");
      expect(status.code).toBe(0);
      expect(status.stdout).toContain(silent ? "看板服務：沒有回應" : UNPROVEN_STATE_LINE);
      expect(status.stdout + status.stderr).not.toContain(token);
      expect(status.stdout + status.stderr).not.toContain(FAKE_LINE);

      const stopped = await client(home, port, "stop");
      expect(stopped.stdout + stopped.stderr).not.toContain(FAKE_LINE);
      expect(stopped.stdout + stopped.stderr).not.toContain(token);
      expect(stopped.stdout + stopped.stderr).not.toContain(keyFile);
      if (silent) {
        expect(stopped).toMatchObject({ code: 1, stdout: "" });
        expect(stopped.stderr).toContain("所以沒有送 stop");
        expect(stopped.stderr).toContain(path.join(runtimeDir, "pid"));
      } else {
        expect(stopped).toMatchObject({ code: 0, stdout: `${NOT_THIS_HOME_LINE}\n`, stderr: "" });
      }

      // restart and open leave the pipe behind: the fresh board's new key
      // names another pipe, and only its proven answer counts.
      const restarted = await client(home, port, "restart");
      clientBoard(runtimeDir);
      expect(restarted).toMatchObject({
        code: 0,
        stdout: "ok restart 看板服務已重啟\n",
        stderr: "",
      });
      const firstKey = readKey(runtimeDir);
      expect(firstKey).not.toBeNull();
      expect(firstKey).not.toBe(staleKey);
      expect(pipeName(firstKey as string)).not.toBe(stalePipe);
      expect(await client(home, port, "stop")).toMatchObject({
        code: 0,
        stdout: `${STOPPED_LINE}\n`,
        stderr: "",
      });

      fs.writeFileSync(keyFile, `${staleKey}\n`);
      const opened = await client(home, port, "open");
      clientBoard(runtimeDir);
      expect(opened).toMatchObject({
        code: 0,
        stdout: `http://127.0.0.1:${port}/#t=${token}\n`,
        stderr: "",
      });
      const secondKey = readKey(runtimeDir);
      expect(secondKey).not.toBeNull();
      expect([staleKey, firstKey]).not.toContain(secondKey);
      expect(await client(home, port, "stop")).toMatchObject({ code: 0, stderr: "" });

      // Not even stop: the pipe on the stale name got health and nothing else.
      expect(ops.length).toBeGreaterThan(0);
      expect(new Set(ops)).toEqual(new Set(["health"]));
    }, 120000);
  }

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

  it("tells the captain to end this home's hung board when the pipe cannot prove the key and the port is taken", async () => {
    const { home, runtimeDir } = makeHome();
    // This home's board, hung, still holds the port.
    const holder = net.createServer();
    fakes.push(holder);
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
    const port = (holder.address() as net.AddressInfo).port;
    const keyFile = path.join(runtimeDir, PIPE_KEY_NAME);
    const staleKey = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(keyFile, `${staleKey}\n`);
    const token = "7d".repeat(32);
    fs.writeFileSync(path.join(runtimeDir, "token"), `${token}\n`);
    const ops = await fakeBoard(pipeName(staleKey), port);

    for (const sub of ["open", "restart"]) {
      const result = await client(home, port, sub);
      expect(result.code, sub).toBe(69);
      expect(result.stdout, sub).toBe("");
      expect(result.stdout + result.stderr, sub).not.toContain(token);
      expect(result.stderr, sub).not.toContain(FAKE_LINE);
      expect(result.stderr, sub).toContain(`埠 ${port} 又被佔著`);
      expect(result.stderr, sub).toContain("多半是這個 home 卡住的看板還在跑");
      expect(result.stderr, sub).toContain(
        `在工作管理員結束執行 board-server.js 的 node 程序（pid 記在 ${path.join(runtimeDir, "pid")}）之後再跑一次這個指令`,
      );
      expect(result.stderr, sub).not.toContain(keyFile);
    }
    expect(new Set(ops)).toEqual(new Set(["health"]));
    expect(readKey(runtimeDir)).toBe(staleKey);
  }, 60000);

  it("sends a pipe that hangs only health: stop sends nothing, open and restart start a fresh board while the port is free", async () => {
    const { home, runtimeDir } = makeHome();
    const port = await freePort();
    const staleKey = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
    const ops = await hangingPipe(pipeName(staleKey));

    const stopped = await client(home, port, "stop");
    expect(stopped).toMatchObject({ code: 1, stdout: "" });
    expect(stopped.stderr).toContain("所以沒有送 stop");
    expect(stopped.stderr).toContain(path.join(runtimeDir, "pid"));

    for (const sub of ["open", "restart"]) {
      fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
      const result = await client(home, port, sub);
      clientBoard(runtimeDir);
      expect(result.stderr, sub).toBe("");
      expect(result.code, sub).toBe(0);
      const key = readKey(runtimeDir);
      expect(key, sub).not.toBeNull();
      expect(key, sub).not.toBe(staleKey);
      expect(await client(home, port, "stop")).toMatchObject({
        code: 0,
        stdout: `${STOPPED_LINE}\n`,
      });
    }
    expect(ops.length).toBeGreaterThan(0);
    expect(new Set(ops)).toEqual(new Set(["health"]));
  }, 120000);

  for (const peer of ["unproven", "hanging"] as const) {
    it(`gives a topic's text only to the fresh board, never to a ${peer} pipe on the stale name, and writes nothing while the port is taken`, async () => {
      const { home, runtimeDir } = makeHome();
      const port = await freePort();
      const keyFile = path.join(runtimeDir, PIPE_KEY_NAME);
      const staleKey = crypto.randomBytes(32).toString("hex");
      const ops =
        peer === "unproven"
          ? await fakeBoard(pipeName(staleKey), port)
          : await hangingPipe(pipeName(staleKey));
      const topicsFile = path.join(home, "data", "topics.json");
      const createTopic = (id: string, goal: string) =>
        client(home, port, "create", `Topic ${id}`, "--goal", goal, "--id", id);

      // The port is taken (this home's hung board): nothing starts, nothing is written.
      const holder = net.createServer();
      fakes.push(holder);
      await new Promise<void>((resolve) => holder.listen(port, "127.0.0.1", () => resolve()));
      fs.writeFileSync(keyFile, `${staleKey}\n`);
      const refused = await createTopic("held", "goal-text-while-held");
      expect(refused.code).toBe(69);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).toContain(`埠 ${port} 又被佔著`);
      expect(refused.stderr).not.toContain(FAKE_LINE);
      expect(fs.existsSync(topicsFile)).toBe(false);
      expect(readKey(runtimeDir)).toBe(staleKey);
      await new Promise((resolve) => holder.close(resolve));

      // The port is free: the fresh board gets the topic, the stale pipe only health.
      const created = await createTopic("fresh", "goal-text-for-the-board");
      clientBoard(runtimeDir);
      expect(created).toMatchObject({
        code: 0,
        stdout: "ok fresh 已建立，排在「一般」最後\n",
        stderr: "",
      });
      expect(readKey(runtimeDir)).not.toBe(staleKey);
      expect(fs.readFileSync(topicsFile, "utf8")).toContain("goal-text-for-the-board");
      expect(await client(home, port, "stop")).toMatchObject({
        code: 0,
        stdout: `${STOPPED_LINE}\n`,
      });

      expect(ops.length).toBeGreaterThan(0);
      expect(new Set(ops)).toEqual(new Set(["health"]));
    }, 120000);
  }

  it("tells the captain to end the node process when the pipe hangs and the port is taken, sending the pipe only health", async () => {
    const { home, runtimeDir } = makeHome();
    const holder = net.createServer();
    fakes.push(holder);
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
    const port = (holder.address() as net.AddressInfo).port;
    const key = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${key}\n`);
    // A live pid that is not the board: this test's own process.
    fs.writeFileSync(path.join(runtimeDir, "pid"), `${process.pid}\n`);
    const ops = await hangingPipe(pipeName(key));

    const result = await client(home, port, "open");
    expect(result.code).toBe(69);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("在工作管理員結束執行 board-server.js 的 node 程序");
    expect(result.stderr).toContain(path.join(runtimeDir, "pid"));
    expect(result.stderr).not.toContain(path.join(runtimeDir, PIPE_KEY_NAME));
    expect(new Set(ops)).toEqual(new Set(["health"]));
  }, 60000);

  it("starts no second board while the board in the pid file lives and holds the port it recorded, after the configured port changed", async () => {
    const { home, runtimeDir } = makeHome();
    // This home's board, hung, holds the port it started on; the configured
    // port has changed since, and is free.
    const holder = net.createServer();
    fakes.push(holder);
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
    const oldPort = (holder.address() as net.AddressInfo).port;
    const port = await freePort();
    fs.writeFileSync(path.join(runtimeDir, "port"), `${oldPort}\n`);
    // A live pid standing for that board: this test's own process.
    fs.writeFileSync(path.join(runtimeDir, "pid"), `${process.pid}\n`);
    const staleKey = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
    const ops = await hangingPipe(pipeName(staleKey));

    for (const sub of ["open", "restart"]) {
      const result = await client(home, port, sub);
      // A second board, if one started after all, is ended after the test.
      const started = readPidFile(path.join(runtimeDir, "pid"));
      if (started !== null && started !== process.pid) clientBoards.push(started);
      expect(result.code, sub).toBe(69);
      expect(result.stdout, sub).toBe("");
      expect(result.stderr, sub).toContain(`佔著埠 ${oldPort}`);
      expect(result.stderr, sub).toContain(`pid ${process.pid}`);
      expect(result.stderr, sub).toContain(
        `在工作管理員結束執行 board-server.js 的 node 程序（pid 記在 ${path.join(runtimeDir, "pid")}）`,
      );
      expect(result.stderr, sub).toContain(
        `pid ${process.pid} 不是執行 board-server.js 的 node 程序時，刪掉 ${path.join(runtimeDir, "pid")} 再跑一次這個指令`,
      );
      expect(result.stderr, sub).not.toContain("config/myshape-port");
    }
    expect(readKey(runtimeDir)).toBe(staleKey);
    expect(fs.existsSync(path.join(runtimeDir, "startup-error"))).toBe(false);
    expect(new Set(ops)).toEqual(new Set(["health"]));
  }, 60000);

  it("starts a fresh board when the pid file's process is gone or its recorded port is free", async () => {
    const { home, runtimeDir } = makeHome();
    const holder = net.createServer();
    fakes.push(holder);
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
    const oldPort = (holder.address() as net.AddressInfo).port;
    const port = await freePort();
    const staleKey = crypto.randomBytes(32).toString("hex");
    const ops = await hangingPipe(pipeName(staleKey));
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    expect(isAlive(gone)).toBe(false);
    const cases = [
      // An unclean exit left the pid file; another program took the old port.
      { name: "a dead pid, its recorded port still taken", pid: gone },
      // The pid is alive (reused), but nothing holds the recorded port.
      { name: "a live pid, its recorded port free", pid: process.pid, freeOldPort: true },
    ];
    for (const { name, pid, freeOldPort } of cases) {
      if (freeOldPort) await new Promise((resolve) => holder.close(resolve));
      fs.writeFileSync(path.join(runtimeDir, "pid"), `${pid}\n`);
      fs.writeFileSync(path.join(runtimeDir, "port"), `${oldPort}\n`);
      fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${staleKey}\n`);
      const opened = await client(home, port, "open");
      clientBoard(runtimeDir);
      expect(opened.stderr, name).toBe("");
      expect(opened.code, name).toBe(0);
      expect(readKey(runtimeDir), name).not.toBe(staleKey);
      expect(await client(home, port, "stop")).toMatchObject({
        code: 0,
        stdout: `${STOPPED_LINE}\n`,
      });
    }
    expect(new Set(ops)).toEqual(new Set(["health"]));
  }, 120000);

  it("reports a stop done when the proven board goes quiet and what answers then cannot prove the key", async () => {
    const { home, runtimeDir } = makeHome();
    const port = await freePort();
    const key = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(runtimeDir, PIPE_KEY_NAME), `${key}\n`);
    // Proves the key until it gets stop; from then on what answers on the
    // name cannot (the board ended without removing its key, someone else
    // took the name).
    let stopped = false;
    const ops = await fakeBoard(pipeName(key), port, "ok", (op) => {
      if (op === "stop") stopped = true;
      return stopped ? "5a".repeat(32) : key;
    });

    const result = await client(home, port, "stop");
    expect(result).toEqual({ code: 0, stdout: `${NO_LONGER_ANSWERS_LINE}\n`, stderr: "" });
    expect(ops.filter((op) => op === "stop")).toEqual(["stop"]);
  }, 60000);
});
