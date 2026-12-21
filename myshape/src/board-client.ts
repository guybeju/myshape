// The node half of myshape.sh: makes sure the board service is running, sends
// it one request over the Unix socket (a named pipe on Windows), prints the
// answer, and exits with the code myshape.sh documents (0, 1, 2, 3, or 69).
//
// Usage (called only by myshape.sh):
//   board-client.js --home <dir> --root <dir> --commit <sha> --port <n>
//                   --state <dir> --data <dir> -- <subcommand> [args...]
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CodedError, fileSize, isAlive, isRecord, isWindows, readPidFile } from "./files.js";
import { probeHealth } from "./health-probe.js";
import { exchange, request } from "./ipc.js";
import { boardPaths, isPort, parseConfigArgs } from "./layout.js";
import type { BoardConfig, BoardPaths } from "./layout.js";
import { endpointOf, socketPath } from "./pipe.js";
import {
  NOT_THIS_HOME_LINE,
  NO_LONGER_ANSWERS_LINE,
  REQUEST_TIMEOUT_MS,
  STOPPED_LINE,
  UNPROVEN_STATE_LINE,
} from "./protocol.js";
import type { BoardRequest, BoardResponse, HealthData } from "./protocol.js";
import { stdinArgs } from "./stdin-args.js";

const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
const EXIT_UNKNOWN_OUTCOME = 3;
const EXIT_UNAVAILABLE = 69;
const HEALTH_TIMEOUT_MS = 3000;
const READY_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 5000;
const POLL_MS = 200;
const LOCK_TIMEOUT_MS = 30_000;
const LOG_ROTATE_BYTES = 1024 * 1024;
const SERVER_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "board-server.js");

class Exit extends CodedError {}

function unavailable(reason: string, fix: string): Exit {
  return new Exit(EXIT_UNAVAILABLE, `看板服務無法啟動：${reason}。${fix}。這次的要求沒有寫入。`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * "unproven": something answers on the Windows pipe's name but cannot prove
 * it holds this home's pipe key, so it is not this home's board.
 */
type Health =
  | { kind: "running"; data: HealthData }
  | { kind: "absent" }
  | { kind: "hung" }
  | { kind: "unproven" };

/**
 * Asks the board for its health (health-probe.ts). On Windows the answer
 * must carry the proof of the pipe key read with the pipe's name, checked
 * before anything else, so any bytes from someone else (ok:false, not JSON,
 * {}) are "unproven", not a hung board; only a peer that sends nothing is
 * "hung". On Linux and macOS there is no key and the socket's directory is
 * the proof.
 */
async function health(paths: BoardPaths): Promise<Health> {
  const probe = await probeHealth(endpointOf(paths.runtimeDir), HEALTH_TIMEOUT_MS);
  if (probe.kind === "absent" || probe.kind === "unproven") return { kind: probe.kind };
  if (probe.kind === "silent" || !probe.response.ok) return { kind: "hung" };
  return { kind: "running", data: probe.response.data as unknown as HealthData };
}

/**
 * Whether what holds the Windows pipe's name may be sent nothing but
 * health: it cannot prove the key (someone else), or it sends nothing back
 * (someone else, or this home's board hung). A command that needs the board
 * starts a fresh one instead (startPastPipe), whose new key names a new pipe.
 */
function isHealthOnlyPeer(state: Health): boolean {
  return state.kind === "unproven" || (state.kind === "hung" && isWindows());
}

/**
 * How the captain ends this home's board on Windows, where the client reads
 * no command line and so kills nothing itself.
 */
function endBoardProcess(paths: BoardPaths): string {
  return `在工作管理員結束執行 board-server.js 的 node 程序（pid 記在 ${paths.pid}）之後再跑一次這個指令`;
}

/** A port number read from the runtime port file, or null. */
function recordedPort(paths: BoardPaths): number | null {
  const port = Number(readTrimmed(paths.port));
  return isPort(port) ? port : null;
}

/** Whether something already listens on 127.0.0.1:`port`, where the board binds. */
function portTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "EADDRINUSE"));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(false)));
  });
}

/**
 * Starts a fresh board past a pipe that may be sent nothing but health,
 * unless this home's board may still be running: the configured port is
 * taken, most likely by this home's hung board, or the board in the pid file
 * is alive and the port it recorded at its start (another one, after
 * config/myshape-port changed) is taken. Nothing but the port keeps a second
 * board off the same data, and only the captain can end a board on Windows.
 */
async function startPastPipe(config: BoardConfig, paths: BoardPaths): Promise<HealthData> {
  const noBoardOnPipe = "named pipe 上沒有這個 home 的看板回答";
  if (await portTaken(config.port)) {
    throw unavailable(
      `${noBoardOnPipe}，埠 ${config.port} 又被佔著`,
      `多半是這個 home 卡住的看板還在跑：${endBoardProcess(paths)}；沒有這樣的程序時，是別的程式佔著埠，在 config/myshape-port 寫另一個埠號`,
    );
  }
  const pid = readPidFile(paths.pid);
  const last = recordedPort(paths);
  if (
    pid !== null &&
    isAlive(pid) &&
    last !== null &&
    last !== config.port &&
    (await portTaken(last))
  ) {
    throw unavailable(
      `${noBoardOnPipe}，而上次啟動的看板（pid ${pid}）還在跑，佔著埠 ${last}`,
      `多半是這個 home 卡住的看板，再啟動一個會和它寫同一份資料：${endBoardProcess(paths)}；pid ${pid} 不是執行 board-server.js 的 node 程序時，刪掉 ${paths.pid} 再跑一次這個指令`,
    );
  }
  return start(config, paths);
}

function lastLogLines(paths: BoardPaths, count: number): string {
  if (!fs.existsSync(paths.log)) return "";
  return fs.readFileSync(paths.log, "utf8").trimEnd().split("\n").slice(-count).join("\n");
}

function prepareRuntimeDir(paths: BoardPaths): number {
  try {
    fs.mkdirSync(paths.runtimeDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(paths.runtimeDir, 0o700);
    if (fileSize(paths.log) > LOG_ROTATE_BYTES) fs.renameSync(paths.log, `${paths.log}.1`);
    fs.rmSync(paths.startupError, { force: true });
    return fs.openSync(paths.log, "a", 0o600);
  } catch (error) {
    throw unavailable(`state/ 不可寫（${(error as Error).message}）`, "檢查 state/ 的權限");
  }
}

function readStartupError(paths: BoardPaths): Exit | null {
  if (!fs.existsSync(paths.startupError)) return null;
  try {
    const { reason, fix } = JSON.parse(fs.readFileSync(paths.startupError, "utf8")) as {
      reason: string;
      fix: string;
    };
    return unavailable(reason, fix);
  } catch {
    return null;
  }
}

/** Starts the service detached from this process and waits until that board answers health. */
async function start(config: BoardConfig, paths: BoardPaths): Promise<HealthData> {
  const logFd = prepareRuntimeDir(paths);
  const child = spawn(
    process.execPath,
    [
      SERVER_SCRIPT,
      ...(["home", "root", "commit", "state", "data", "config", "binding"] as const).flatMap(
        (name) => [`--${name}`, config[name]],
      ),
      "--exempt",
      config.exempt.length === 0 ? "-" : config.exempt.join(","),
      "--port",
      String(config.port),
    ],
    // windowsHide: on Windows a detached child gets a console window of its own.
    { detached: true, stdio: ["ignore", logFd, logFd], cwd: paths.runtimeDir, windowsHide: true },
  );
  child.unref();
  fs.closeSync(logFd);
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const failure = readStartupError(paths);
    if (failure !== null) throw failure;
    // Only a proven answer: until the new board writes its key, the old
    // key's name may answer for someone else. And only a board that matches:
    // an older one that has not stopped yet may still answer, on another port.
    const state = await health(paths);
    if (state.kind === "running" && matches(config, state.data)) return state.data;
  }
  throw unavailable(
    "10 秒內沒有就緒",
    `看 ${paths.log} 找原因，最後幾行：\n${lastLogLines(paths, 20)}\n修好後再試`,
  );
}

/**
 * The process's command line, or "" when it cannot be read. Never on
 * Windows: Git Bash's ps cannot show one, and Windows looks for ps in the
 * current directory first.
 */
function commandLineOf(pid: number): string {
  if (isWindows()) return "";
  try {
    return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return "";
  }
}

async function terminate(pid: number): Promise<void> {
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + KILL_GRACE_MS;
  while (isAlive(pid) && Date.now() < deadline) await sleep(POLL_MS);
  if (isAlive(pid)) process.kill(pid, "SIGKILL");
  while (isAlive(pid)) await sleep(POLL_MS);
}

/**
 * Kills the board recorded in the pid file, but only when that process
 * really is this home's board. ensureRunning routes a Windows pipe that hangs
 * around first (startPastPipe), so this runs on Linux and macOS only.
 */
async function killHung(config: BoardConfig, paths: BoardPaths): Promise<void> {
  const pid = readPidFile(paths.pid);
  const commandLine = pid === null ? "" : commandLineOf(pid);
  if (
    pid === null ||
    !commandLine.includes("board-server.js") ||
    !commandLine.includes(config.state)
  ) {
    throw unavailable(
      "看板服務沒有回應，而且找不到它的程序",
      `確認沒有別的程式佔著 ${socketPath(paths.runtimeDir)} 之後刪掉它再試`,
    );
  }
  await terminate(pid);
}

/** Sends stop to a proven running board and waits, like stop, until it no longer answers. */
async function stopAndWait(paths: BoardPaths): Promise<void> {
  await exchange(socketPath(paths.runtimeDir), request("stop"), HEALTH_TIMEOUT_MS);
  await healthAfterStop(paths);
}

/**
 * Whether the running board is the one this command would start: the same
 * code, port and binding file. A board started before the binding was written,
 * or with another one, is replaced.
 */
function matches(config: BoardConfig, data: HealthData): boolean {
  return (
    data.code_commit === config.commit &&
    data.port === config.port &&
    data.binding_sha256 === config.binding
  );
}

/** Creates the lock directory; false when another client holds it. */
function tryLock(lock: string): boolean {
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw unavailable(`state/ 不可寫（${(error as Error).message}）`, "檢查 state/ 的權限");
  }
  fs.writeFileSync(path.join(lock, "pid"), `${process.pid}\n`);
  return true;
}

/**
 * Takes this home's start lock, so only one client at a time starts, kills, or
 * replaces the board. A lock whose owner has died is taken over.
 */
async function acquireStartLock(paths: BoardPaths): Promise<() => void> {
  const lock = path.join(paths.runtimeDir, "start.lock");
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  fs.mkdirSync(paths.runtimeDir, { recursive: true, mode: 0o700 });
  while (!tryLock(lock)) {
    const holder = readPidFile(path.join(lock, "pid"));
    const expired = Date.now() > deadline;
    if (holder === null ? expired : !isAlive(holder))
      fs.rmSync(lock, { recursive: true, force: true });
    else if (expired) throw unavailable("另一個指令正在啟動看板服務，等太久了", "稍後再試一次");
    else await sleep(POLL_MS);
  }
  return () => fs.rmSync(lock, { recursive: true, force: true });
}

/** Returns once a board running this code on the configured port answers health. */
async function ensureRunning(config: BoardConfig, paths: BoardPaths): Promise<HealthData> {
  const first = await health(paths);
  if (first.kind === "running" && matches(config, first.data)) return first.data;
  const release = await acquireStartLock(paths);
  try {
    // Another client may have fixed things while this one waited for the lock.
    const state = await health(paths);
    if (state.kind === "running" && matches(config, state.data)) return state.data;
    // Nothing is sent to a pipe that cannot prove the key or says nothing
    // (Windows): the fresh board's new key names a new pipe, and whoever
    // holds the old name is left behind.
    if (isHealthOnlyPeer(state)) return await startPastPipe(config, paths);
    if (state.kind === "hung") await killHung(config, paths);
    if (state.kind === "running") await stopAndWait(paths);
    return await start(config, paths);
  } finally {
    release();
  }
}

interface ParsedArgs {
  positional: string[];
  flags: Map<string, string | true | string[]>;
}

/** Which flags a command takes, and how. */
interface FlagShape {
  valued: string[];
  bare: string[];
  repeated: Record<string, string>;
}

/** Records the flag at `args[index]` and returns the index of the last argument it took. */
function takeFlag(parsed: ParsedArgs, args: string[], index: number, shape: FlagShape): number {
  const arg = args[index] as string;
  const name = arg.slice(2);
  const value = args[index + 1];
  if (Object.hasOwn(shape.repeated, name) && value !== undefined) {
    const list = shape.repeated[name] as string;
    const values = parsed.flags.get(list);
    parsed.flags.set(list, [...(Array.isArray(values) ? values : []), value]);
    return index + 1;
  }
  if (shape.bare.includes(name)) {
    parsed.flags.set(name, true);
    return index;
  }
  if (shape.valued.includes(name) && value !== undefined) {
    parsed.flags.set(name, value);
    return index + 1;
  }
  throw new Exit(EXIT_USAGE, `不認得或缺值的參數：${arg}（myshape.sh --help 看用法）`);
}

/**
 * Splits arguments into positionals and the named flags; `valued` flags take
 * the next argument, and `repeated` ones (flag name to argument name) collect
 * every value they are given.
 */
function parseArgs(
  args: string[],
  valued: string[],
  bare: string[] = [],
  repeated: Record<string, string> = {},
): ParsedArgs {
  const parsed: ParsedArgs = { positional: [], flags: new Map() };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg.startsWith("--")) index = takeFlag(parsed, args, index, { valued, bare, repeated });
    else parsed.positional.push(arg);
  }
  return parsed;
}

function withFlags(base: Record<string, unknown>, parsed: ParsedArgs): Record<string, unknown> {
  return { ...base, ...Object.fromEntries(parsed.flags) };
}

interface CommandShape {
  positional: string[];
  valued?: string[];
  bare?: string[];
  repeated?: Record<string, string>;
  required?: string[];
}

/** schedule add and edit: the topic, then the rule's parts, each optional for edit. */
const SCHEDULE_SHAPE: CommandShape = {
  positional: ["topic"],
  valued: ["weekly", "at", "tz", "duration", "lead", "rt", "until"],
  bare: ["daily"],
};

const TOPIC_COMMANDS: Record<string, CommandShape> = {
  create: {
    positional: ["name"],
    valued: ["goal", "id", "queue"],
    repeated: { hashtag: "hashtags", "new-hashtag": "new_hashtags" },
    required: ["goal"],
  },
  merge: { positional: ["from", "into"], valued: ["reason"] },
  "close-propose": { positional: ["id"], valued: ["reason"], required: ["reason"] },
  move: { positional: ["id", "queue"], valued: ["before"], bare: ["first"] },
  rename: { positional: ["id", "value"] },
  split: {
    positional: ["from", "name"],
    valued: ["goal", "id", "reason"],
    bare: ["dry"],
    required: ["goal"],
  },
  goal: { positional: ["id", "value"] },
  archive: { positional: ["id"] },
  reopen: { positional: ["id"], valued: ["queue"] },
  recurring: { positional: ["id"], valued: ["run-by", "cadence", "queue"], bare: ["clear"] },
  "reset-token": { positional: [] },
  which: { positional: ["task"], valued: ["home"] },
  find: { positional: ["query"], bare: ["all"] },
  "todo-done": { positional: ["task"] },
  "todo-failed": { positional: ["task"], valued: ["reason"], required: ["reason"] },
  "todo-obsolete": { positional: ["task"], valued: ["reason"], required: ["reason"] },
  "schedule-add": SCHEDULE_SHAPE,
  "schedule-edit": SCHEDULE_SHAPE,
  "schedule-pause": { positional: ["topic"] },
  "schedule-resume": { positional: ["topic"] },
  "schedule-skip": { positional: ["topic"] },
  "schedule-run": { positional: ["topic"] },
  "schedule-rt": { positional: ["topic", "rt"] },
  "schedule-delete": { positional: ["topic"] },
  "schedule-take": { positional: ["key"], valued: ["note"] },
  "schedule-close": { positional: ["key", "outcome"], valued: ["note", "link", "parts"] },
  "schedule-tick": { positional: [] },
};

function buildTopicRequest(sub: string, shape: CommandShape, args: string[]): BoardRequest {
  const parsed = parseArgs(args, shape.valued ?? [], shape.bare ?? [], shape.repeated ?? {});
  const missingFlag = (shape.required ?? []).find((name) => !parsed.flags.has(name));
  if (parsed.positional.length !== shape.positional.length || missingFlag !== undefined) {
    const wanted = [
      ...shape.positional.map((name) => `<${name}>`),
      ...(shape.required ?? []).map((name) => `--${name} <…>`),
    ].join(" ");
    throw new Exit(
      EXIT_USAGE,
      `${sub} 的用法：myshape.sh ${sub} ${wanted}（myshape.sh --help 看用法）`,
    );
  }
  const named = Object.fromEntries(
    shape.positional.map((name, index) => [name, parsed.positional[index]]),
  );
  return request(sub, withFlags(named, parsed));
}

function finish(response: BoardResponse): never {
  if (response.ok) {
    process.stdout.write(`${response.line}\n`);
    process.exit(0);
  }
  throw new Exit(response.code === "usage" ? EXIT_USAGE : EXIT_REFUSED, response.line);
}

/** Sends a request to a board known to be running and maps the outcome to an exit. */
async function send(
  config: BoardConfig,
  paths: BoardPaths,
  message: BoardRequest,
): Promise<BoardResponse> {
  let outcome = await exchange(socketPath(paths.runtimeDir), message, REQUEST_TIMEOUT_MS);
  if (outcome.kind === "absent") {
    // The board went away between the health check and the request; nothing was sent.
    await ensureRunning(config, paths);
    outcome = await exchange(socketPath(paths.runtimeDir), message, REQUEST_TIMEOUT_MS);
  }
  if (outcome.kind === "answer") return outcome.response;
  if (outcome.kind === "silent" && outcome.sent) {
    throw new Exit(
      EXIT_UNKNOWN_OUTCOME,
      "結果不明：要求已送出，但沒有收到回應。可以原樣重做一次。",
    );
  }
  throw unavailable("看板服務沒有回應", "跑 myshape.sh status 看狀況");
}

const VERSION_LABEL: Record<string, string> = {
  same: "相同",
  different: "版本不同",
  incompatible: "版本不相容",
  unreported: "無法回報",
  unknown: "還沒讀到",
};

/** Whether the service reaches the agent side, and why not; then the binding it runs. */
function aggregatorLines(raw: unknown): string[] {
  const aggregator = isRecord(raw) ? raw : {};
  const binding = isRecord(aggregator["binding"]) ? aggregator["binding"] : null;
  const reach =
    aggregator["connected"] === true
      ? `aggregator：已接上（${String(aggregator["label"])}）`
      : `aggregator：沒有接上（${String(aggregator["unavailable"] ?? "看板沒有回報原因")}）`;
  if (binding === null) return [reach];
  return [
    reach,
    `aggregator 設定：${String(binding["name"])}，feed ${String(binding["feed"])}，deliver ${String(binding["deliver"])}`,
  ];
}

/** One line per home with how its code version compares to the main home's. */
function homeLines(homes: unknown): string[] {
  if (!Array.isArray(homes)) return [];
  return homes.map(
    (home: { id: string; version: string }) =>
      `home ${home.id}：${VERSION_LABEL[home.version] ?? home.version}`,
  );
}

function describeFiles(paths: BoardPaths): string[] {
  return [
    `events.jsonl：${fileSize(paths.events)} 位元組`,
    `summaries.jsonl：${fileSize(paths.summaries)} 位元組`,
    `audit.jsonl：${fileSize(paths.audit)} 位元組`,
  ];
}

function readTrimmed(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "（沒有）";
}

const STATE_LINE: Record<Exclude<Health["kind"], "running">, string> = {
  hung: "看板服務：沒有回應",
  absent: "看板服務：沒在跑",
  unproven: UNPROVEN_STATE_LINE,
};

async function status(config: BoardConfig, paths: BoardPaths): Promise<never> {
  const state = await health(paths);
  const lines: string[] = [];
  if (state.kind === "running") {
    const outcome = await exchange(
      socketPath(paths.runtimeDir),
      request("status"),
      HEALTH_TIMEOUT_MS,
    );
    const data = outcome.kind === "answer" ? (outcome.response.data ?? {}) : {};
    lines.push(
      "看板服務：在跑",
      `pid：${state.data.pid}`,
      `埠：${state.data.port}`,
      `程式版本：${state.data.code_commit}`,
      `程式目錄：${state.data.root}`,
      ...(state.data.code_commit === config.commit
        ? []
        : [`目前的程式是 ${config.commit}；下一個指令或 restart 會換成新版`]),
      ...(state.data.binding_sha256 === config.binding
        ? []
        : [`config/myshape-aggregator.json 和看板啟動時不同；下一個指令或 restart 會換上它`]),
      `啟動時間：${state.data.started_at}`,
      `輪詢：${data["polling"] === true ? "進行中" : "沒在跑"}`,
      ...aggregatorLines(data["aggregator"]),
      ...homeLines(data["homes"]),
    );
  } else {
    lines.push(
      STATE_LINE[state.kind],
      `上次的 pid：${readTrimmed(paths.pid)}`,
      `上次的埠：${readTrimmed(paths.port)}`,
    );
  }
  process.stdout.write(`${[...lines, ...describeFiles(paths)].join("\n")}\n`);
  process.exit(0);
}

async function stop(paths: BoardPaths): Promise<never> {
  const state = await health(paths);
  if (state.kind === "absent") finish({ ok: true, line: "ok stop 看板服務本來就沒在跑" });
  // Windows: a pipe that cannot prove the key, or says nothing, is sent nothing.
  if (state.kind === "unproven") finish({ ok: true, line: NOT_THIS_HOME_LINE });
  if (state.kind === "hung" && isWindows())
    throw new Exit(
      EXIT_REFUSED,
      `named pipe 上沒有看板回答（連上了，但什麼都沒回），所以沒有送 stop。這個 home 的看板卡住的話，${endBoardProcess(paths)}。`,
    );
  const outcome = await exchange(socketPath(paths.runtimeDir), request("stop"), HEALTH_TIMEOUT_MS);
  if (!isWindows()) {
    if (outcome.kind === "answer") finish(outcome.response);
    throw new Exit(EXIT_REFUSED, "看板服務沒有回應 stop。跑 myshape.sh restart 會把它換掉。");
  }
  // On Windows the reply to stop carries no proof, so it is neither printed
  // nor taken as success: only what health says afterwards counts.
  const after = await healthAfterStop(paths);
  if (after === "absent") finish({ ok: true, line: STOPPED_LINE });
  // The proven board no longer answers; something else holds the old name.
  if (after === "unproven") finish({ ok: true, line: NO_LONGER_ANSWERS_LINE });
  if (after === "running")
    throw new Exit(
      EXIT_REFUSED,
      "看板服務收到 stop 之後還在跑。跑 myshape.sh restart 會把它換掉。",
    );
  throw new Exit(
    EXIT_REFUSED,
    `看板服務沒有回應，stop 之後也沒有停下來。${endBoardProcess(paths)}。`,
  );
}

/**
 * Asks health until nothing listens on the pipe or what answers cannot
 * prove the key, or until KILL_GRACE_MS has passed; the last answer's kind.
 * Each answer is proven or counted as someone else's (health-probe.ts).
 */
async function healthAfterStop(paths: BoardPaths): Promise<Health["kind"]> {
  const deadline = Date.now() + KILL_GRACE_MS;
  let kind: Health["kind"] = (await health(paths)).kind;
  while (kind !== "absent" && kind !== "unproven" && Date.now() < deadline) {
    await sleep(POLL_MS);
    kind = (await health(paths)).kind;
  }
  return kind;
}

async function restart(config: BoardConfig, paths: BoardPaths): Promise<never> {
  if ((await health(paths)).kind === "running") await stopAndWait(paths);
  await ensureRunning(config, paths);
  return finish({ ok: true, line: "ok restart 看板服務已重啟" });
}

/** The page's address: the configured port, never one a reply names. */
async function open(config: BoardConfig, paths: BoardPaths): Promise<never> {
  await ensureRunning(config, paths);
  return finish({
    ok: true,
    line: `http://127.0.0.1:${config.port}/#t=${readTrimmed(paths.token)}`,
  });
}

/** summary and retract read their text from stdin: `<op> [--home <id>] <task-id> <kind> -`. */
async function summaryCommand(
  config: BoardConfig,
  paths: BoardPaths,
  [op, ...args]: string[],
): Promise<never> {
  const parsed = parseArgs(args, ["home"]);
  const [task, kind, dash] = parsed.positional;
  if (parsed.positional.length !== 3 || dash !== "-") {
    throw new Exit(
      EXIT_USAGE,
      `${op} 的用法：myshape.sh ${op} [--home <id>] <task-id> <kind> -（本文走 stdin）`,
    );
  }
  const text = fs.readFileSync(0, "utf8");
  await ensureRunning(config, paths);
  return finish(
    await send(config, paths, request(String(op), withFlags({ task, kind, text }, parsed))),
  );
}

type Handler = (config: BoardConfig, paths: BoardPaths, args: string[]) => Promise<never>;

/** A command whose text comes on stdin: `<op> <subject> -`, or `--clear` without one. */
function stdinCommand(op: string, name: string, usage: string): Handler {
  return async (config, paths, args) => {
    const { positional, flags } = parseArgs(args, [], ["clear"]);
    const forms = {
      read: () => fs.readFileSync(0, "utf8"),
      usage: () => {
        throw new Exit(EXIT_USAGE, usage);
      },
    };
    const asked = stdinArgs(name, positional, flags.has("clear"), forms);
    await ensureRunning(config, paths);
    return finish(await send(config, paths, request(op, asked)));
  };
}

/** todo-add reads the item, one JSON object built by myshape.sh, from stdin. */
async function todoAdd(config: BoardConfig, paths: BoardPaths, args: string[]): Promise<never> {
  let item: unknown = null;
  try {
    item = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    item = null;
  }
  if (!isRecord(item) || args.length !== 1 || args[0] !== "-")
    throw new Exit(
      EXIT_USAGE,
      "todo-add 的項目要是一個 JSON 物件，從 stdin 讀（myshape.sh todo add 會組好）",
    );
  await ensureRunning(config, paths);
  return finish(await send(config, paths, request("todo-add", item)));
}

const HASHTAG_USAGE =
  "hashtag 的用法：myshape.sh hashtag <議題 id> +<名稱> [--new]，或 myshape.sh hashtag <議題 id> --remove <名稱>（myshape.sh --help 看用法）";

/** The name in a `+NAME` argument, or null when the argument is not one. */
function addedName(change: string | undefined): string | null {
  return change !== undefined && /^\+./u.test(change) ? change.slice(1) : null;
}

/**
 * `hashtag <topic> +NAME` puts a hashtag on, with `--new` when the name is
 * meant as a new hashtag; `hashtag <topic> --remove NAME` takes it off.
 */
function hashtagRequest(args: string[]): BoardRequest {
  const parsed = parseArgs(args, ["remove"], ["new"]);
  const [id, change, ...rest] = parsed.positional;
  const remove = parsed.flags.get("remove");
  const said = parsed.flags.has("new");
  if (id === undefined || rest.length > 0) throw new Exit(EXIT_USAGE, HASHTAG_USAGE);
  if (remove === undefined) return addRequest(id, change, said);
  if (change !== undefined || said || typeof remove !== "string")
    throw new Exit(EXIT_USAGE, HASHTAG_USAGE);
  return request("hashtag-remove", { id, name: remove });
}

/** `hashtag <topic> +NAME [--new]`. */
function addRequest(id: string, change: string | undefined, said: boolean): BoardRequest {
  const name = addedName(change);
  if (name === null) throw new Exit(EXIT_USAGE, HASHTAG_USAGE);
  return request("hashtag-add", { id, name, ...(said ? { new: true } : {}) });
}

async function topicCommand(
  config: BoardConfig,
  paths: BoardPaths,
  sub: string,
  args: string[],
): Promise<never> {
  const shape = TOPIC_COMMANDS[sub];
  if (sub !== "hashtag" && shape === undefined)
    throw new Exit(EXIT_USAGE, `不認得的子命令：${sub}（myshape.sh --help 看用法）`);
  const message = shape === undefined ? hashtagRequest(args) : buildTopicRequest(sub, shape, args);
  await ensureRunning(config, paths);
  return finish(await send(config, paths, message));
}

/** The subcommands that are not one operation's plain arguments, by name. */
const HANDLERS: Record<string, Handler> = {
  status,
  stop: (_config, paths) => stop(paths),
  restart,
  open,
  "schedule-note": stdinCommand(
    "schedule-note",
    "topic",
    "schedule note 的用法：myshape.sh schedule note <議題 id> -（備註走 stdin），或 --clear 清掉",
  ),
  "machine-score": stdinCommand(
    "machine-score",
    "id",
    "machine score 的用法：myshape.sh machine score <機器 id> -（跑分的 JSON 走 stdin），或 --clear 拿掉",
  ),
};

async function run(): Promise<never> {
  const { config, rest } = parseConfigArgs(process.argv.slice(2));
  const paths = boardPaths(config);
  const [sub = "", ...args] = rest;
  if (sub === "summary" || sub === "retract") return summaryCommand(config, paths, [sub, ...args]);
  if (sub === "todo-add") return todoAdd(config, paths, args);
  const handler = HANDLERS[sub];
  if (handler) return handler(config, paths, args);
  return topicCommand(config, paths, sub, args);
}

run().catch((error: unknown) => {
  if (error instanceof Exit) {
    process.stderr.write(`${error.message}\n`);
    process.exit(error.code);
  }
  process.stderr.write(`myshape.sh: ${(error as Error).stack ?? String(error)}\n`);
  process.exit(EXIT_REFUSED);
});
