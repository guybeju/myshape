#!/usr/bin/env node
// agg-state.mjs: the writer of $MYSHAPE_HOME/agg/ when no supervisor runs, for
// an agent session (or a person) that plays the supervisor by hand. It writes
// what the supervisor writes (spec/state-files.markdown): tasks.json,
// holds.json and ledger.jsonl, an empty queued.json, and lines of
// tags/<task>; close-hold also moves the hold's answer into answers/handled/,
// as the supervisor does. Never run it while the supervisor runs: the
// supervisor must stay the only writer of those files.
//
//   agg-state.mjs init
//   agg-state.mjs task <task-id> <field>=<value>...
//   agg-state.mjs drop-task <task-id>
//   agg-state.mjs tag <task-id> <topic-id>
//   agg-state.mjs ledger <event> <task-id> [<field>=<value>...]
//   agg-state.mjs hold <task-id> <title> <question> [release|close]
//   agg-state.mjs close-hold <task-id>
//   agg-state.mjs show
//   agg-state.mjs watch add <id> --title <text> --then <text>
//     --topic <topic-id> --review <YYYY-MM-DD> --repo github.com/<owner>/<repo>
//     --branch <branch> --path <path> [--path <path>...]
//   agg-state.mjs watch list
//   agg-state.mjs watch retire <id>
//
// A value is kept as text for the fields the formats type as text (task:
// kind, state, detail, title; ledger: kind, state, text, pr); any other value
// is read as JSON when it parses, else kept as text. A command given more or
// fewer arguments than its form above is refused ("..." is one or more, and
// [...] may be left out).
//
// init makes agg/ and its directories and the three empty JSON files, and
// leaves files that exist alone; every other command needs agg/. task refuses
// an entry the board could not show as given (kind non-empty text but
// secondmate, state one of the spec's five, detail text, unstarted true or
// false), and refuses the fields that record the supervisor's own runs (repo,
// session_id, worktree, branch, pr_url, model, cost_usd_estimate): on start
// the supervisor cleans up a worktree, resumes a session and looks up a repo
// by them, and a task made by hand has no worktree or session. ledger takes
// only the events the board knows, sets v, ts, event and task itself, needs a
// state for task.status and a GitHub pull request URL as pr for task.pr_ready,
// and refuses kind secondmate as task does. drop-task refuses a task whose
// hold is open or whose answer is still in answers/: close-hold first. hold
// needs the task in tasks.json, a title and a question that are not blank, and
// refuses options the board would not read and a task whose earlier answer is
// still in answers/; it prints `question_sha256 <hex>`, the SHA-256 the
// board's answer will carry. close-hold does what the supervisor does with
// answers/<task>.json: when it answers the question the hold asks now, it
// marks the hold closed and moves the answer to
// answers/handled/<task>.<write-id>.json; when it answers an earlier question,
// it moves the answer there and leaves the hold as it is, and says so. watch
// keeps the standing watches of watches.json, which stop a worker's push until
// the user has looked at it; it runs the supervisor's own check of that file
// from dist/, so it needs the package built, and it refuses what the
// supervisor would refuse. The supervisor reads a new or retired watch into
// its queue at its next start. Whole files are written the way the supervisor's StateStore writes them: a new
// temporary file in agg/ (opened with `wx`), synced, then renamed over the old
// one.
//
// init, task, drop-task, hold, close-hold and watch read and rewrite whole files, so
// each holds the lock file agg/.agg-state.lock (opened with `wx`, holding
// `<pid> <host>/<platform> <nonce>`, and on Linux the PID namespace after the
// platform) while it does, and removes it after: runs started together take
// turns instead of losing writes. A run waits for the lock at most 5 seconds
// (on a monotonic clock, plus one last pass), whatever it finds, then exits 2
// when another run holds it, or 1 when it cannot be made and nothing holds it.
// A lock is stale when it names this host, platform and PID namespace and its
// pid does not run (its run was killed), or when its time is more than 60
// seconds ago. One that names another host, platform or namespace (a sandbox
// or a container has its own), or on Linux no namespace, is stale only by its
// time: its pid cannot be looked up from here. Using one home from two WSL
// distros has not been tried: do not. A run takes a stale lock over while it
// holds agg/.agg-state.lock.break (made the same way and judged stale by the
// same rule): it checks that the lock still is the one it judged stale (same
// text and time) and removes it. Two runs can still both enter in two cases: a
// run that holds the lock (or the guard) for more than 60 seconds by the
// reader's clock (paused, or its file times more than 60 seconds behind) is
// taken over while it still runs; and when the guard is stale too, two runs
// can both hold it, and both enter if one of them also pauses between checking
// the stale lock and removing it while the other removes it and makes its own.
// tag and ledger append one line in one write and take no lock; show only
// reads.
//
// Exit codes: 0 done; 1 a state file could not be read or written, or is not
// the spec's format (stderr names it), or the lock cannot be made though
// nothing holds it (agg/'s permissions); 2 a bad argument, an unknown
// command or id, a step the state does not allow yet (stderr says what to
// run first), the lock still held by another run after 5 seconds (run the
// command again), or no absolute
// MYSHAPE_HOME. Nothing is written on 2, nor on 1 unless a write itself
// failed.

import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";

// The board's id grammar and option marker, as bin/agg-board.mjs and the
// board's view check them (that file is not imported: the board's
// confirmation binds its bytes, and it runs on load).
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const TASK_MAX = 128;
const TOPIC_MAX = 64;
const WRITE_ID_MAX = 200;
const RESERVED_KIND = "secondmate";
const OPTIONS = "選項：";
// The task states and ledger events of spec/state-files.markdown (src/state-files.ts's
// TaskState and LedgerEvent): the board shows another state as unknown and knows no other event.
const STATES = ["working", "paused", "blocked", "failed", "done"];
const EVENTS = [
  "task.dispatched",
  "task.status",
  "task.pr_ready",
  "task.merged",
  "task.cleaned_up",
];
// The task fields that record the supervisor's own runs: on start it cleans up a worktree,
// resumes a session and looks up a repo by them, so a task made by hand must not carry them.
const SUPERVISOR_ONLY = [
  "repo",
  "session_id",
  "worktree",
  "branch",
  "pr_url",
  "model",
  "cost_usd_estimate",
];
const TASK_TEXT = new Set(["kind", "state", "detail", "title"]);
const LEDGER_TEXT = new Set(["kind", "state", "text", "pr"]);
const LEDGER_OWN = ["v", "ts", "event", "task"];
// The pull request URL the supervisor accepts (src/supervisor/outputs.ts), which the board shows
// as a link.
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const LOCK = ".agg-state.lock";
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 60_000;
const LOCK_RETRY_MIN_MS = 20;
const LOCK_RETRY_JITTER_MS = 30;

/** An error that ends the run with its exit code and a one-line message on stderr. */
class Exit extends Error {
  /**
   * @param {number} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * A bad argument or a step the state does not allow yet: exit 2.
 * @param {string} message
 */
const usage = (message) => new Exit(2, `agg-state: ${message}`);
/**
 * A state file that could not be read or written, or is not the spec's format: exit 1.
 * @param {string} message
 */
const broken = (message) => new Exit(1, `agg-state: ${message}`);

/** @typedef {{ [field: string]: unknown }} Fields */

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** @param {unknown} error */
function codeOf(error) {
  return /** @type {NodeJS.ErrnoException} */ (error).code;
}

/**
 * @param {unknown} value
 * @returns {value is Fields}
 */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The agent's state directory, from MYSHAPE_HOME. */
function aggDir() {
  const home = process.env["MYSHAPE_HOME"];
  if (home === undefined || home === "" || !isAbsolute(home))
    throw usage("MYSHAPE_HOME must be the board home's absolute path");
  return join(home, "agg");
}

/** @param {string} path */
function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A state file's text, or null when there is no file.
 * @param {string} path
 * @returns {string | null}
 */
function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw broken(`cannot read ${path}: ${messageOf(error)}`);
  }
}

/**
 * A state file's value under `key`, checked as StateStore and agg-board.mjs check it: valid
 * JSON, a v 1 object, and `key` an array (queued) or an object (tasks, holds). Null when there
 * is no file.
 * @param {string} agg
 * @param {string} name
 * @param {string} key
 * @returns {unknown}
 */
function readState(agg, name, key) {
  const path = join(agg, name);
  const text = readText(path);
  if (text === null) return null;
  /** @type {unknown} */
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    throw broken(`${path} is not valid JSON (${messageOf(error)})`);
  }
  if (!isObject(doc) || doc["v"] !== 1) throw broken(`${path} is not a v 1 object`);
  const value = doc[key];
  const array = key === "queued";
  if (array ? !Array.isArray(value) : !isObject(value))
    throw broken(`${path} has no ${key} ${array ? "array" : "object"}`);
  return value;
}

/**
 * The entries of tasks.json or holds.json, each checked to be an object; none when there is no file.
 * @param {string} agg
 * @param {"tasks" | "holds"} key
 * @returns {Map<string, Fields>}
 */
function readEntries(agg, key) {
  const name = `${key}.json`;
  const value = /** @type {Fields | null} */ (readState(agg, name, key));
  /** @type {Map<string, Fields>} */
  const entries = new Map();
  for (const [id, entry] of Object.entries(value ?? {})) {
    if (!isObject(entry)) throw broken(`${join(agg, name)}: ${key} ${id} is not an object`);
    entries.set(id, entry);
  }
  return entries;
}

/**
 * Writes a whole v 1 state file that holds `value` under `key`.
 * @param {string} agg
 * @param {string} name
 * @param {string} key
 * @param {Map<string, Fields> | unknown[]} value
 */
function writeState(agg, name, key, value) {
  writeDoc(agg, name, { v: 1, [key]: value instanceof Map ? Object.fromEntries(value) : value });
}

/**
 * Writes `doc` as the whole file `name`, the way StateStore.writeFile does: a new temporary file
 * in agg/ (opened with `wx`, so it never reuses a name), synced, then renamed over the old one.
 * @param {string} agg
 * @param {string} name
 * @param {object} doc
 */
function writeDoc(agg, name, doc) {
  const temporary = join(agg, `.tmp-${name}-${process.pid}-${randomBytes(6).toString("hex")}`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(doc)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, join(agg, name));
}

/** @param {number} ms */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Whether a process with this pid runs on this host.
 * @param {number} pid
 */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) === "EPERM";
  }
}

/**
 * On Linux, `/` and the PID namespace this run is in: a pid means something only inside its own.
 * Where it cannot be read, a mark no other run has, so no run looks up the pid of another that
 * could be in another namespace. Nothing on other platforms.
 */
function pidNamespace() {
  if (process.platform !== "linux") return "";
  try {
    return `/${readlinkSync("/proc/self/ns/pid")}`;
  } catch {
    return `/unknown-${randomBytes(8).toString("hex")}`;
  }
}

// The lock and its takeover guard hold `<pid> <HOST> <nonce>`. A pid is checked only when its
// lock names this same HOST.
const HOST = `${hostname()}/${process.platform}${pidNamespace()}`;

/** The text this run writes into a lock or guard it makes; the nonce makes it unique. */
function ownText() {
  return `${process.pid} ${HOST} ${randomBytes(8).toString("hex")}\n`;
}

/**
 * The pid and host tag a lock or guard names ("" while it is still being written).
 * @param {string} text
 */
function parseHeld(text) {
  const [pid = "", host = ""] = text.trimEnd().split(" ");
  return { pid, host };
}

/**
 * Whether Windows refused a name with this code because its file is being removed: the name is
 * taken a moment longer, not missing.
 * @param {string | undefined} code
 */
const isPendingDelete = (code) => process.platform === "win32" && code === "EPERM";

/** @typedef {{ text: string, mtimeMs: number }} Held */

/**
 * The text and time of the lock or guard at `path`, or null when there is none (or, on Windows,
 * when it is being removed).
 * @param {string} path
 * @returns {Held | null}
 */
function readHeld(path) {
  try {
    return { text: readFileSync(path, "utf8"), mtimeMs: statSync(path).mtimeMs };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || isPendingDelete(code)) return null;
    throw broken(`cannot read ${path}: ${messageOf(error)}`);
  }
}

/**
 * Whether a lock or guard is stale: it names this HOST and its pid does not run (its run was
 * killed), or its time is more than LOCK_STALE_MS ago (no run holds one that long). One still
 * being written (no pid yet), or one that names another HOST, is stale only by its time; one
 * dated ahead is not stale by its time, and the deadline in withLock bounds the wait for it.
 * @param {Held} held
 */
function isStale(held) {
  if (Date.now() - held.mtimeMs > LOCK_STALE_MS) return true;
  const { pid, host } = parseHeld(held.text);
  const number = Number(pid);
  return host === HOST && Number.isInteger(number) && number > 0 && !isRunning(number);
}

/**
 * Removes a file, unless it is gone already (or, on Windows, being removed).
 * @param {string} path
 */
function unlinkIfThere(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    const code = codeOf(error);
    if (code !== "ENOENT" && !isPendingDelete(code)) throw error;
  }
}

/**
 * Removes the lock or guard at `path` when it is still `held`: the same text and, when given, the
 * same time. So one another run made meanwhile stays, even one still empty.
 * @param {string} path
 * @param {string} text
 * @param {number} [mtimeMs]
 */
function removeIfStill(path, text, mtimeMs) {
  const now = readHeld(path);
  if (now === null || now.text !== text) return;
  if (mtimeMs === undefined || now.mtimeMs === mtimeMs) unlinkIfThere(path);
}

/**
 * Tries to make the lock or guard at `path` with `wx`, holding `text`. `made` is false, with the
 * error, when the name is taken: it exists (EEXIST) or, on Windows, cannot be made now (EPERM:
 * being removed, or denied). Any other error ends the run with exit 1.
 * @param {string} path
 * @param {string} text
 * @returns {{ made: true } | { made: false, error: NodeJS.ErrnoException }}
 */
function tryMake(path, text) {
  /** @type {number} */
  let fd;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    const code = codeOf(error);
    if (code === "EEXIST" || isPendingDelete(code))
      return { made: false, error: /** @type {NodeJS.ErrnoException} */ (error) };
    throw broken(`cannot make ${path}: ${messageOf(error)}`);
  }
  try {
    writeSync(fd, text);
  } catch (error) {
    try {
      closeSync(fd);
      unlinkSync(path);
    } catch {
      // One left with no pid is stale once it is LOCK_STALE_MS old.
    }
    throw broken(`cannot write ${path}: ${messageOf(error)}`);
  }
  closeSync(fd);
  return { made: true };
}

/**
 * The name a run could not make for a reason other than another run holding it (EEXIST), while
 * nothing held it: agg/'s permissions, or a moment of a Windows removal.
 * @typedef {{ path: string, error: NodeJS.ErrnoException }} Denial
 */

/**
 * Takes the stale lock `held` over, holding the guard `<lock>.break`, and never waits. Returns
 * the Denial when the guard could not be made and no guard is there; else null (it took the lock
 * over, or another run holds the guard).
 * @param {string} path
 * @param {Held} held
 * @returns {Denial | null}
 */
function takeOver(path, held) {
  const guard = `${path}.break`;
  const mine = ownText();
  let attempt = tryMake(guard, mine);
  if (!attempt.made) {
    const other = readHeld(guard);
    if (other === null)
      return attempt.error.code === "EEXIST" ? null : { path: guard, error: attempt.error };
    if (!isStale(other)) return null;
    removeIfStill(guard, other.text, other.mtimeMs);
    attempt = tryMake(guard, mine);
    if (!attempt.made) return null;
  }
  try {
    removeIfStill(path, held.text, held.mtimeMs);
  } finally {
    removeIfStill(guard, mine);
  }
  return null;
}

/**
 * One pass at the lock: tries to make it and, when a stale one is in the way, takes that over and
 * tries again. Never waits. When it did not make the lock, says what holds it now (null: nothing
 * does) and the Denial, if a name it needed was refused while nothing held it.
 * @param {string} path
 * @param {string} mine
 * @returns {{ made: true } | { made: false, held: Held | null, denied: Denial | null }}
 */
function lockPass(path, mine) {
  let attempt = tryMake(path, mine);
  if (attempt.made) return attempt;
  const held = readHeld(path);
  if (held === null) {
    const denied = attempt.error.code === "EEXIST" ? null : { path, error: attempt.error };
    return { made: false, held, denied };
  }
  if (!isStale(held)) return { made: false, held, denied: null };
  const denied = takeOver(path, held);
  attempt = tryMake(path, mine);
  if (attempt.made) return attempt;
  const now = readHeld(path);
  return { made: false, held: now, denied: now !== null && isStale(now) ? denied : null };
}

/**
 * Runs `step` holding agg/.agg-state.lock, so runs that read and rewrite the same files take
 * turns, and always removes the lock after. Takes a stale lock over. Waits at most LOCK_WAIT_MS
 * by the monotonic clock, whatever it finds, then makes one last pass (after a short pause when a
 * name was denied, so a Windows removal can finish) and exits 2 when another run holds the lock,
 * or 1 when a name it needs was denied on both passes and nothing holds it.
 * @template T
 * @param {string} agg
 * @param {() => T} step
 * @returns {T}
 */
function withLock(agg, step) {
  const path = join(agg, LOCK);
  const mine = ownText();
  const deadline = performance.now() + LOCK_WAIT_MS;
  let pass = lockPass(path, mine);
  while (!pass.made) {
    if (performance.now() >= deadline) {
      if (pass.denied !== null) sleep(LOCK_RETRY_MIN_MS);
      const denied = pass.denied;
      pass = lockPass(path, mine);
      if (pass.made) break;
      if (denied !== null && pass.denied !== null)
        throw broken(
          `cannot make ${pass.denied.path}: ${messageOf(pass.denied.error)}, and nothing holds it (check the permissions of ${agg})`,
        );
      const pid = pass.held === null ? "" : ` (pid ${parseHeld(pass.held.text).pid || "?"})`;
      throw usage(
        `${path} is held by another agg-state run${pid}; nothing was written: run the command again (if no agg-state run is running, remove it and ${LOCK}.break)`,
      );
    }
    sleep(LOCK_RETRY_MIN_MS + Math.floor(Math.random() * LOCK_RETRY_JITTER_MS));
    pass = lockPass(path, mine);
  }
  try {
    return step();
  } finally {
    try {
      removeIfStill(path, mine);
    } catch (error) {
      process.stderr.write(
        `agg-state: could not remove ${path} (${messageOf(error)}); the next run takes it over once it is stale\n`,
      );
    }
  }
}

/**
 * `args` when there are `min` to `max` of them, else exit 2 with the command's form.
 * @param {string[]} args
 * @param {number} min
 * @param {number} max
 * @param {string} form
 * @returns {string[]}
 */
function arity(args, min, max, form) {
  if (args.length < min || args.length > max)
    throw usage(`${args.length} argument(s) given; usage: agg-state.mjs ${form}`);
  return args;
}

/**
 * `<field>=<value>` pairs as an object. A field in `text` keeps its value as text; any other
 * value that parses as JSON is that JSON, else the text.
 * @param {string[]} pairs
 * @param {Set<string>} text
 * @returns {Fields}
 */
function fields(pairs, text) {
  /** @type {[string, unknown][]} */
  const entries = [];
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at <= 0) throw usage(`not <field>=<value>: ${pair}`);
    const name = pair.slice(0, at);
    const raw = pair.slice(at + 1);
    /** @type {unknown} */
    let value = raw;
    if (!text.has(name)) {
      try {
        value = JSON.parse(raw);
      } catch {
        value = raw;
      }
    }
    entries.push([name, value]);
  }
  return Object.fromEntries(entries);
}

/**
 * @param {string} what
 * @param {string | undefined} value
 * @param {number} max
 * @returns {string}
 */
function nameArg(what, value, max) {
  if (value === undefined || value.length > max || !NAME.test(value))
    throw usage(`bad ${what} id: ${String(value)}`);
  return value;
}

/** @param {string | undefined} value */
const taskArg = (value) => nameArg("task", value, TASK_MAX);

/** The UTC time now, to the second, as the state files write it. */
function isoNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** @param {unknown} value */
const isState = (value) => typeof value === "string" && STATES.includes(value);

/**
 * Why agg-board.mjs's feed (its readTasks) would refuse this task entry, or the board would show
 * its state as unknown; null when neither.
 * @param {Fields} entry
 * @returns {string | null}
 */
function taskProblem(entry) {
  if (typeof entry["kind"] !== "string" || entry["kind"] === "")
    return "kind must be non-empty text (give kind=<kind>; feed refuses a task without one)";
  if (!isState(entry["state"]))
    return `state must be one of ${STATES.join(", ")} (feed refuses a task without one, and the board shows any other as unknown)`;
  if (entry["kind"] === RESERVED_KIND)
    return `kind cannot be ${RESERVED_KIND}: the board reserves it`;
  if (typeof entry["detail"] !== "string") return "detail must be text";
  if (typeof entry["unstarted"] !== "boolean") return "unstarted must be true or false";
  return null;
}

/**
 * The field a ledger event must have and these fields lack, as its form; null when none is lacking.
 * @param {string} event
 * @param {Fields} extra
 * @returns {string | null}
 */
function neededField(event, extra) {
  if (event === "task.status" && !Object.hasOwn(extra, "state"))
    return `state=<one of ${STATES.join(", ")}>`;
  if (event === "task.pr_ready" && !PR_URL.test(String(extra["pr"])))
    return "pr=https://github.com/<owner>/<repo>/pull/<number>";
  return null;
}

/**
 * The options the board reads from a question, as the board's parseOptions (myshape/src/view.ts)
 * reads them: the last line's text after its last 選項：, two or more, split by " | ".
 * @param {string} question
 * @returns {string[]}
 */
function optionsOf(question) {
  const lastLine = question.trimEnd().split("\n").at(-1) ?? "";
  const at = lastLine.lastIndexOf(OPTIONS);
  if (at === -1) return [];
  const options = lastLine
    .slice(at + OPTIONS.length)
    .split(" | ")
    .map((option) => option.trim());
  return options.length >= 2 && options.every((option) => option !== "") ? options : [];
}

/** @param {string} text */
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The write id and question SHA-256 of the answer in answers/<task>.json, or null when there is
 * none. The SHA-256 is read as the supervisor's StateStore.readAnswer reads it ("" when missing).
 * @param {string} agg
 * @param {string} task
 * @returns {{ id: string, questionSha256: string } | null}
 */
function answerOf(agg, task) {
  const path = join(agg, "answers", `${task}.json`);
  const text = readText(path);
  if (text === null) return null;
  /** @type {unknown} */
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    file = null;
  }
  const record = isObject(file) && isObject(file["record"]) ? file["record"] : {};
  const id = record["id"];
  if (typeof id !== "string" || id.length > WRITE_ID_MAX || !NAME.test(id))
    throw broken(`${path} is not an answer file deliver wrote (no write id in record.id)`);
  return { id, questionSha256: String(record["question_sha256"] ?? "") };
}

/** The watch command, from the build: the supervisor's own check of watches.json is part of it. */
async function watchModule() {
  try {
    return await import("#agg-built/supervisor/watch-command.js");
  } catch (error) {
    if (codeOf(error) !== "ERR_MODULE_NOT_FOUND") throw error;
    throw usage("watch needs the build: run pnpm --dir adapters/claude-agg run build first");
  }
}

/** @type {Record<string, (agg: string, args: string[]) => string | Promise<string>>} */
const COMMANDS = {
  init(agg, args) {
    arity(args, 0, 0, "init");
    for (const dir of ["", "inbox", "inbox/handled", "answers", "answers/handled", "tags"])
      mkdirSync(join(agg, dir), { recursive: true, mode: 0o700 });
    return withLock(agg, () => {
      if (!existsSync(join(agg, "tasks.json"))) writeState(agg, "tasks.json", "tasks", new Map());
      if (!existsSync(join(agg, "holds.json"))) writeState(agg, "holds.json", "holds", new Map());
      if (!existsSync(join(agg, "queued.json"))) writeState(agg, "queued.json", "queued", []);
      return "";
    });
  },

  task(agg, args) {
    const [id, ...rest] = /** @type {[string, ...string[]]} */ (
      arity(args, 2, Infinity, "task <task-id> <field>=<value>...")
    );
    const task = taskArg(id);
    const given = fields(rest, TASK_TEXT);
    const own = SUPERVISOR_ONLY.find((name) => Object.hasOwn(given, name));
    if (own !== undefined)
      throw usage(
        `task ${task}: ${own} is the supervisor's record of its own runs; a task made by hand cannot set it, so nothing was written`,
      );
    return withLock(agg, () => {
      const tasks = readEntries(agg, "tasks");
      const entry = { detail: "", unstarted: false, ...tasks.get(task), ...given };
      const problem = taskProblem(entry);
      if (problem !== null)
        throw usage(
          `task ${task}: ${problem}; the board could not show it as given, so nothing was written`,
        );
      tasks.set(task, entry);
      writeState(agg, "tasks.json", "tasks", tasks);
      return "";
    });
  },

  "drop-task"(agg, args) {
    const [id] = arity(args, 1, 1, "drop-task <task-id>");
    const task = taskArg(id);
    return withLock(agg, () => {
      const tasks = readEntries(agg, "tasks");
      if (!tasks.has(task)) throw usage(`no task ${task} in tasks.json`);
      if (readEntries(agg, "holds").get(task)?.["state"] === "open")
        throw usage(`task ${task} has an open hold: run close-hold ${task} first`);
      if (existsSync(join(agg, "answers", `${task}.json`)))
        throw usage(`answers/${task}.json is still there: run close-hold ${task} first`);
      tasks.delete(task);
      writeState(agg, "tasks.json", "tasks", tasks);
      return "";
    });
  },

  tag(agg, args) {
    const [id, topic] = arity(args, 2, 2, "tag <task-id> <topic-id>");
    const task = taskArg(id);
    const line = `${nameArg("topic", topic, TOPIC_MAX)} ${isoNow()}\n`;
    appendFileSync(join(agg, "tags", task), line, { mode: 0o600 });
    return "";
  },

  ledger(agg, args) {
    const [event, id, ...rest] = /** @type {[string, string, ...string[]]} */ (
      arity(args, 2, Infinity, "ledger <event> <task-id> [<field>=<value>...]")
    );
    if (!EVENTS.includes(event))
      throw usage(`the board knows no ledger event ${event}: give one of ${EVENTS.join(", ")}`);
    const task = taskArg(id);
    const extra = fields(rest, LEDGER_TEXT);
    const own = LEDGER_OWN.find((name) => Object.hasOwn(extra, name));
    if (own !== undefined) throw usage(`ledger sets ${own} itself; leave ${own}= out`);
    const needed = neededField(event, extra);
    if (needed !== null) throw usage(`${event} needs ${needed}`);
    if (extra["kind"] === RESERVED_KIND)
      throw usage(`kind cannot be ${RESERVED_KIND}: the board reserves it`);
    if (Object.hasOwn(extra, "state") && !isState(extra["state"]))
      throw usage(`state must be one of ${STATES.join(", ")}, not ${String(extra["state"])}`);
    const record = { v: 1, ts: Math.floor(Date.now() / 1000), event, task, ...extra };
    appendFileSync(join(agg, "ledger.jsonl"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    return "";
  },

  hold(agg, args) {
    const form = "hold <task-id> <title> <question> [release|close]";
    const [id, title, question, onAnswer = "release"] =
      /** @type {[string, string, string, string?]} */ (arity(args, 3, 4, form));
    const task = taskArg(id);
    if (title.trim() === "") throw usage("hold needs a title that is not blank");
    if (question.trim() === "") throw usage("hold needs a question that is not blank");
    if (question.includes(OPTIONS) && optionsOf(question).length === 0)
      throw usage(
        `the board reads options only from the question's last line, as ${OPTIONS}A | B (two or more, split by " | ")`,
      );
    if (onAnswer !== "release" && onAnswer !== "close")
      throw usage(`on_answer must be release or close, not ${onAnswer}`);
    return withLock(agg, () => {
      if (!readEntries(agg, "tasks").has(task))
        throw usage(
          `no task ${task} in tasks.json: run task ${task} kind=<kind> state=<state> first`,
        );
      const holds = readEntries(agg, "holds");
      if (existsSync(join(agg, "answers", `${task}.json`)))
        throw usage(`answers/${task}.json is still there: run close-hold ${task} first`);
      holds.set(task, {
        state: "open",
        title,
        question,
        on_answer: onAnswer,
        hold_set: isoNow(),
        origin: "",
        hold_bucket: "live",
        hold_until: null,
        unresolved_blocker_ids: [],
      });
      writeState(agg, "holds.json", "holds", holds);
      return `question_sha256 ${sha256(question)}\n`;
    });
  },

  "close-hold"(agg, args) {
    const [id] = arity(args, 1, 1, "close-hold <task-id>");
    const task = taskArg(id);
    return withLock(agg, () => {
      const holds = readEntries(agg, "holds");
      const hold = holds.get(task);
      if (hold === undefined) throw usage(`no hold for task ${task} in holds.json`);
      const answer = answerOf(agg, task);
      const current = answer === null || answer.questionSha256 === sha256(String(hold["question"]));
      if (current) {
        hold["state"] = "closed";
        writeState(agg, "holds.json", "holds", holds);
      }
      if (answer === null) return "";
      const handled = `${task}.${answer.id}.json`;
      renameSync(join(agg, "answers", `${task}.json`), join(agg, "answers", "handled", handled));
      const moved = `moved answers/${task}.json to answers/handled/${handled}`;
      if (current) return `${moved}\n`;
      return `${moved}: it answers an earlier question, not the one the hold asks now; the hold stays ${String(hold["state"])}\n`;
    });
  },

  show(agg, args) {
    arity(args, 0, 0, "show");
    return /** @type {const} */ ([
      ["tasks.json", "tasks"],
      ["holds.json", "holds"],
      ["queued.json", "queued"],
    ])
      .map(([name, key]) => {
        const value = readState(agg, name, key);
        const text = value === null ? "(no file)" : JSON.stringify({ v: 1, [key]: value }, null, 1);
        return `== ${name}\n${text}\n`;
      })
      .join("");
  },

  async watch(agg, args) {
    const { readWatches, WATCHES_FILE, watchCommand } = await watchModule();
    return withLock(agg, () => {
      const path = join(agg, WATCHES_FILE);
      const read = readWatches(path);
      if (!read.ok) throw broken(`${path}: ${read.why}`);
      const done = watchCommand(args, read.file);
      if ("refused" in done) throw usage(done.refused);
      if (done.save !== undefined) writeDoc(agg, WATCHES_FILE, done.save);
      return done.out;
    });
  },
};

/**
 * @param {string[]} argv
 * @returns {string | Promise<string>}
 */
function main(argv) {
  const agg = aggDir();
  const [command, ...args] = argv;
  const run =
    command !== undefined && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (run === undefined)
    throw usage("usage: agg-state.mjs init|task|drop-task|tag|ledger|hold|close-hold|show|watch …");
  if (command !== "init" && !isDir(agg)) throw usage(`no ${agg}: run agg-state.mjs init first`);
  return run(agg, args);
}

try {
  process.stdout.write(await main(process.argv.slice(2)));
} catch (error) {
  const exit = error instanceof Exit ? error : broken(messageOf(error));
  process.stderr.write(`${exit.message}\n`);
  process.exitCode = exit.code;
}
