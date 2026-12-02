// Where the board keeps its files. One place, so the service and the client
// can never disagree about a path.
import crypto from "node:crypto";
import path from "node:path";
import { BINDING_NAME } from "./binding.js";
export const DEFAULT_PORT = 47819;
/**
 * Where the service listens for myshape.sh. A Unix socket in the runtime
 * directory, except on Windows, where Node cannot bind a socket at a file path
 * (listen fails with EACCES) and listens on a named pipe instead. Pipe names
 * share one machine-wide namespace, so the name carries a hash of the runtime
 * directory: each home still gets a pipe of its own.
 */
export function socketPath(runtimeDir, platform = process.platform) {
    if (platform !== "win32")
        return path.posix.join(runtimeDir, "board.sock");
    const key = crypto
        .createHash("sha256")
        .update(path.win32.resolve(runtimeDir).toLowerCase())
        .digest("hex")
        .slice(0, 32);
    return `\\\\.\\pipe\\myshape-board-${key}`;
}
/** Whether the socket is a file that a stale run can leave behind (a named pipe is not). */
export function socketIsFile(socket) {
    return !socket.startsWith("\\\\.\\pipe\\");
}
export function boardPaths(config) {
    const runtimeDir = path.join(config.state, "myshape");
    const boardDataDir = path.join(config.data, "myshape");
    return {
        runtimeDir,
        socket: socketPath(runtimeDir),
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
];
const SHA_OR_NONE = /^(-|[0-9a-f]{64})$/;
/** Reads leading `--flag value` pairs up to `--`; returns them and the arguments after it. */
function splitFlags(argv) {
    const values = new Map();
    let index = 0;
    while (index < argv.length && argv[index] !== "--") {
        const flag = argv[index];
        const value = argv[index + 1];
        const name = flag.startsWith("--") ? flag.slice(2) : "";
        if (!CONFIG_FLAGS.includes(name) || value === undefined) {
            throw new Error(`unexpected argument: ${flag}`);
        }
        values.set(name, value);
        index += 2;
    }
    return { values, rest: argv.slice(index + 1) };
}
/** The `--exempt` value: "-" for none, else binding paths joined by commas. */
function exemptList(value) {
    return value === "-" ? [] : value.split(",").filter((entry) => entry !== "");
}
/**
 * Reads the `--home --root --commit --port --state --data --config --binding
 * --exempt` flags that myshape.sh passes to both programs, and returns the
 * remaining arguments. A start without the binding's flags is refused, so no
 * program can run without a confirmation by default.
 */
export function parseConfigArgs(argv) {
    const { values, rest } = splitFlags(argv);
    const need = (name) => {
        const value = values.get(name);
        if (value === undefined || value === "")
            throw new Error(`missing --${name}`);
        return value;
    };
    const port = Number(need("port"));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("--port is not a port number");
    const binding = need("binding");
    if (!SHA_OR_NONE.test(binding))
        throw new Error("--binding is not a SHA-256 or -");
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
