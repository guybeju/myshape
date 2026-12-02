// Where the board keeps its files. One place, so the service and the client
// can never disagree about a path.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BINDING_NAME } from "./binding.js";

export const DEFAULT_PORT = 47819;

export interface BoardConfig {
  /** The main home. */
  home: string;
  /** The code root whose bin/ scripts the board runs. */
  root: string;
  /** The code root's git commit, read by myshape.sh. */
  commit: string;
  port: number;
  /** The home's state directory. */
  state: string;
  /** The home's data directory. */
  data: string;
  /** The home's config directory, which holds the binding file. */
  config: string;
  /** The SHA-256 of the binding file myshape.sh read when it started the service, or "-". */
  binding: string;
  /**
   * The binding's paths that myshape.sh found tracked by git under the code
   * root's bin/ and equal to HEAD; they run without a confirmation while the
   * binding file is the one it read.
   */
  exempt: string[];
}

export interface BoardPaths {
  runtimeDir: string;
  socket: string;
  token: string;
  port: string;
  pid: string;
  log: string;
  startupError: string;
  audit: string;
  topics: string;
  archive: string;
  dataDir: string;
  boardDataDir: string;
  events: string;
  summaries: string;
  /** The topics waiting out the delay before their dispatchable notice. */
  notifyPending: string;
  /** The aggregator block of the last root report, for texts written while no report is at hand. */
  aggregator: string;
  /** The hands-on items the board keeps for the captain. */
  todos: string;
  /** Per home: which decisions the board saw at its last read, and the closed decisions' cursor. */
  decisions: string;
  /** The aggregator's binding (config/myshape-aggregator.json). */
  binding: string;
  /** The captain's one remote name for the browser (config/myshape-remote.json). */
  remote: string;
  /** The captain's confirmations of programs the board runs. */
  confirmations: string;
  /** The hashtags on topics, the captain's saved views and hashtag settings. */
  hashtags: string;
  /** The schedules, their open occurrences and the captain's schedule settings. */
  schedules: string;
  /** The lifecycle deadlines, 先不關 dates, and what the board saw of every timed card. */
  lifecycle: string;
  /** When the board started looking for missing summaries (summary-gaps.ts go-live). */
  summaryGaps: string;
  /** The captain's 延後 on 待辦's cards: only the page writes it, and it is never sent to the aggregator (snoozes.ts). */
  snoozes: string;
}

/** The file in the runtime directory whose secret names the home's pipe on Windows. */
export const PIPE_KEY_NAME = "pipe-key";
const PIPE_KEY = /^[0-9a-f]{64}$/;

/**
 * Gives the home a fresh pipe key: 32 random bytes in hex, readable by the
 * owner only, written whole (a temporary file and a rename). Only Windows uses
 * it. The service calls it each time it starts as the board, so a pipe name
 * another account saw while an earlier run listened is never used again.
 */
export function newPipeKey(runtimeDir: string): void {
  const file = path.join(runtimeDir, PIPE_KEY_NAME);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${crypto.randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

/** Takes the pipe key away when the service stops, so no client looks for a pipe nobody owns. */
export function removePipeKey(runtimeDir: string): void {
  fs.rmSync(path.join(runtimeDir, PIPE_KEY_NAME), { force: true });
}

/** The pipe a home's key names: a hash of the secret, so the key itself never shows. */
export function pipeName(key: string): string {
  const digest = crypto.createHash("sha256").update(`myshape-board-pipe\n${key}`).digest("hex");
  return `\\\\.\\pipe\\myshape-board-${digest.slice(0, 32)}`;
}

function readPipeKey(runtimeDir: string): string | null {
  try {
    const key = fs.readFileSync(path.join(runtimeDir, PIPE_KEY_NAME), "utf8").trim();
    return PIPE_KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * Where the service listens for myshape.sh. A Unix socket in the runtime
 * directory, whose mode keeps other accounts out, except on Windows, where
 * Node cannot bind a socket at a file path (listen fails with EACCES) and
 * listens on a named pipe instead. Pipe names share one machine-wide namespace
 * that any account can read and create in, so a name worked out from the
 * home's path could be taken first by another account. The name comes from
 * the home's pipe key instead, a secret only the owner can read, made anew at
 * each start and removed at stop; with no key it is a name nobody listens on,
 * so nothing is sent to a stranger. Pipe names can be listed while a pipe
 * exists, so the name hides nothing from a running board's neighbours: what
 * the fresh key stops is another account taking a name it saw earlier.
 */
export function socketPath(
  runtimeDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return path.posix.join(runtimeDir, "board.sock");
  return pipeName(readPipeKey(runtimeDir) ?? crypto.randomBytes(32).toString("hex"));
}

/** Whether the socket is a file that a stale run can leave behind (a named pipe is not). */
export function socketIsFile(socket: string): boolean {
  return !socket.startsWith("\\\\.\\pipe\\");
}

export function boardPaths(config: Pick<BoardConfig, "state" | "data" | "config">): BoardPaths {
  const runtimeDir = path.join(config.state, "myshape");
  const boardDataDir = path.join(config.data, "myshape");
  return {
    runtimeDir,
    // Read each time: on Windows the pipe key may be made after these paths are.
    get socket() {
      return socketPath(runtimeDir);
    },
    token: path.join(runtimeDir, "token"),
    port: path.join(runtimeDir, "port"),
    pid: path.join(runtimeDir, "pid"),
    log: path.join(runtimeDir, "service.log"),
    startupError: path.join(runtimeDir, "startup-error"),
    audit: path.join(runtimeDir, "audit.jsonl"),
    topics: path.join(config.data, "topics.json"),
    archive: path.join(config.data, "topics-archive.json"),
    dataDir: config.data,
    boardDataDir,
    events: path.join(boardDataDir, "events.jsonl"),
    summaries: path.join(boardDataDir, "summaries.jsonl"),
    notifyPending: path.join(boardDataDir, "notify-pending.json"),
    aggregator: path.join(boardDataDir, "aggregator.json"),
    todos: path.join(boardDataDir, "todos.json"),
    decisions: path.join(boardDataDir, "decisions.json"),
    binding: path.join(config.config, BINDING_NAME),
    remote: path.join(config.config, "myshape-remote.json"),
    confirmations: path.join(boardDataDir, "confirmations.json"),
    hashtags: path.join(boardDataDir, "hashtags.json"),
    schedules: path.join(boardDataDir, "schedules.json"),
    lifecycle: path.join(boardDataDir, "lifecycle.json"),
    summaryGaps: path.join(boardDataDir, "summary-gaps.json"),
    snoozes: path.join(boardDataDir, "snoozes.json"),
  };
}

const CONFIG_FLAGS = [
  "home",
  "root",
  "commit",
  "port",
  "state",
  "data",
  "config",
  "binding",
  "exempt",
] as const;
const SHA_OR_NONE = /^(-|[0-9a-f]{64})$/;

/** Reads leading `--flag value` pairs up to `--`; returns them and the arguments after it. */
function splitFlags(argv: string[]): { values: Map<string, string>; rest: string[] } {
  const values = new Map<string, string>();
  let index = 0;
  while (index < argv.length && argv[index] !== "--") {
    const flag = argv[index] as string;
    const value = argv[index + 1];
    const name = flag.startsWith("--") ? flag.slice(2) : "";
    if (!(CONFIG_FLAGS as readonly string[]).includes(name) || value === undefined) {
      throw new Error(`unexpected argument: ${flag}`);
    }
    values.set(name, value);
    index += 2;
  }
  return { values, rest: argv.slice(index + 1) };
}

/** The `--exempt` value: "-" for none, else binding paths joined by commas. */
function exemptList(value: string): string[] {
  return value === "-" ? [] : value.split(",").filter((entry) => entry !== "");
}

/**
 * Reads the `--home --root --commit --port --state --data --config --binding
 * --exempt` flags that myshape.sh passes to both programs, and returns the
 * remaining arguments. A start without the binding's flags is refused, so no
 * program can run without a confirmation by default.
 */
export function parseConfigArgs(argv: string[]): { config: BoardConfig; rest: string[] } {
  const { values, rest } = splitFlags(argv);
  const need = (name: string): string => {
    const value = values.get(name);
    if (value === undefined || value === "") throw new Error(`missing --${name}`);
    return value;
  };
  const port = Number(need("port"));
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("--port is not a port number");
  const binding = need("binding");
  if (!SHA_OR_NONE.test(binding)) throw new Error("--binding is not a SHA-256 or -");
  return {
    config: {
      home: need("home"),
      root: need("root"),
      commit: need("commit"),
      port,
      state: need("state"),
      data: need("data"),
      config: need("config"),
      binding,
      exempt: exemptList(need("exempt")),
    },
    rest,
  };
}
