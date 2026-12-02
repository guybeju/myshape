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
//
// A value is kept as text for the fields the formats type as text (task:
// kind, state, detail, title, repo, session_id, worktree, branch, model;
// ledger: kind, state, text, pr); any other value is read as JSON when it
// parses, else kept as text.
//
// init makes agg/ and its directories and the three empty JSON files, and
// leaves files that exist alone; every other command needs agg/. task refuses
// an entry that bin/agg-board.mjs's feed would refuse (kind and state
// non-empty words, kind not secondmate, detail text, unstarted true or false).
// ledger sets v, ts, event and task itself. hold refuses options the board
// would not read, and a task whose earlier answer is still in answers/; it
// prints `question_sha256 <hex>`, the SHA-256 the board's answer will carry.
// close-hold marks the hold closed and moves answers/<task>.json, when there
// is one, to answers/handled/<task>.<write-id>.json. Whole files are written
// the way the supervisor's StateStore writes them: a new temporary file in
// agg/ (opened with `wx`), synced, then renamed over the old one.
//
// Exit codes: 0 done; 1 a state file could not be read or written, or is not
// the spec's format (stderr names it); 2 a bad argument, an unknown command or
// id, a step the state does not allow yet (stderr says what to run first), or
// no absolute MYSHAPE_HOME. Nothing is written on 2, nor on 1 unless a write
// itself failed.

import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

// The board's id grammar and option marker, as bin/agg-board.mjs and the
// board's view check them (that file is not imported: the board's
// confirmation binds its bytes, and it runs on load).
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const TASK_MAX = 128;
const TOPIC_MAX = 64;
const WRITE_ID_MAX = 200;
const RESERVED_KIND = "secondmate";
const OPTIONS = "選項：";
const TASK_TEXT = new Set([
  "kind",
  "state",
  "detail",
  "title",
  "repo",
  "session_id",
  "worktree",
  "branch",
  "model",
]);
const LEDGER_TEXT = new Set(["kind", "state", "text", "pr"]);
const LEDGER_OWN = ["v", "ts", "event", "task"];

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
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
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
 * Writes a whole state file as StateStore.writeFile does: a new temporary file in agg/ (opened
 * with `wx`, so it never reuses a name), synced, then renamed over the old one.
 * @param {string} agg
 * @param {string} name
 * @param {string} key
 * @param {Map<string, Fields> | unknown[]} value
 */
function writeState(agg, name, key, value) {
  const doc = { v: 1, [key]: value instanceof Map ? Object.fromEntries(value) : value };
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

/**
 * Why agg-board.mjs's feed (its readTasks) would refuse this task entry, or null when it would not.
 * @param {Fields} entry
 * @returns {string | null}
 */
function taskProblem(entry) {
  for (const name of ["kind", "state"]) {
    if (typeof entry[name] !== "string" || entry[name] === "")
      return `${name} must be a non-empty word (give ${name}=<word>)`;
  }
  if (entry["kind"] === RESERVED_KIND)
    return `kind cannot be ${RESERVED_KIND}: the board reserves it`;
  if (typeof entry["detail"] !== "string") return "detail must be text";
  if (typeof entry["unstarted"] !== "boolean") return "unstarted must be true or false";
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

/**
 * The write id of the answer in answers/<task>.json, or null when there is none.
 * @param {string} agg
 * @param {string} task
 * @returns {string | null}
 */
function answerWriteId(agg, task) {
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
  const id = isObject(file) && isObject(file["record"]) ? file["record"]["id"] : undefined;
  if (typeof id !== "string" || id.length > WRITE_ID_MAX || !NAME.test(id))
    throw broken(`${path} is not an answer file deliver wrote (no write id in record.id)`);
  return id;
}

/** @type {Record<string, (agg: string, args: string[]) => string>} */
const COMMANDS = {
  init(agg) {
    for (const dir of ["", "inbox", "inbox/handled", "answers", "answers/handled", "tags"])
      mkdirSync(join(agg, dir), { recursive: true, mode: 0o700 });
    if (!existsSync(join(agg, "tasks.json"))) writeState(agg, "tasks.json", "tasks", new Map());
    if (!existsSync(join(agg, "holds.json"))) writeState(agg, "holds.json", "holds", new Map());
    if (!existsSync(join(agg, "queued.json"))) writeState(agg, "queued.json", "queued", []);
    return "";
  },

  task(agg, [id, ...rest]) {
    const task = taskArg(id);
    const given = fields(rest, TASK_TEXT);
    const tasks = readEntries(agg, "tasks");
    const entry = { detail: "", unstarted: false, ...tasks.get(task), ...given };
    const problem = taskProblem(entry);
    if (problem !== null)
      throw usage(
        `task ${task}: ${problem}; agg-board.mjs feed would refuse it, so nothing was written`,
      );
    tasks.set(task, entry);
    writeState(agg, "tasks.json", "tasks", tasks);
    return "";
  },

  "drop-task"(agg, [id]) {
    const task = taskArg(id);
    const tasks = readEntries(agg, "tasks");
    if (!tasks.delete(task)) throw usage(`no task ${task} in tasks.json`);
    writeState(agg, "tasks.json", "tasks", tasks);
    return "";
  },

  tag(agg, [id, topic]) {
    const task = taskArg(id);
    const line = `${nameArg("topic", topic, TOPIC_MAX)} ${isoNow()}\n`;
    appendFileSync(join(agg, "tags", task), line, { mode: 0o600 });
    return "";
  },

  ledger(agg, [event, id, ...rest]) {
    if (event === undefined || event === "") throw usage("ledger needs an event");
    const task = taskArg(id);
    const extra = fields(rest, LEDGER_TEXT);
    const own = LEDGER_OWN.find((name) => Object.hasOwn(extra, name));
    if (own !== undefined) throw usage(`ledger sets ${own} itself; leave ${own}= out`);
    const record = { v: 1, ts: Math.floor(Date.now() / 1000), event, task, ...extra };
    appendFileSync(join(agg, "ledger.jsonl"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    return "";
  },

  hold(agg, [id, title, question, onAnswer = "release"]) {
    const task = taskArg(id);
    if (title === undefined || question === undefined)
      throw usage("hold <task-id> <title> <question> [release|close]");
    if (question.includes(OPTIONS) && optionsOf(question).length === 0)
      throw usage(
        `the board reads options only from the question's last line, as ${OPTIONS}A | B (two or more, split by " | ")`,
      );
    if (onAnswer !== "release" && onAnswer !== "close")
      throw usage(`on_answer must be release or close, not ${onAnswer}`);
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
    return `question_sha256 ${createHash("sha256").update(question).digest("hex")}\n`;
  },

  "close-hold"(agg, [id]) {
    const task = taskArg(id);
    const holds = readEntries(agg, "holds");
    const hold = holds.get(task);
    if (hold === undefined) throw usage(`no hold for task ${task} in holds.json`);
    const writeId = answerWriteId(agg, task);
    hold["state"] = "closed";
    writeState(agg, "holds.json", "holds", holds);
    if (writeId === null) return "";
    const handled = `${task}.${writeId}.json`;
    renameSync(join(agg, "answers", `${task}.json`), join(agg, "answers", "handled", handled));
    return `moved answers/${task}.json to answers/handled/${handled}\n`;
  },

  show(agg) {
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
};

/** @param {string[]} argv */
function main(argv) {
  const agg = aggDir();
  const [command, ...args] = argv;
  const run =
    command !== undefined && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (run === undefined)
    throw usage("usage: agg-state.mjs init|task|drop-task|tag|ledger|hold|close-hold|show …");
  if (command !== "init" && !isDir(agg)) throw usage(`no ${agg}: run agg-state.mjs init first`);
  return run(agg, args);
}

try {
  process.stdout.write(main(process.argv.slice(2)));
} catch (error) {
  const exit = error instanceof Exit ? error : broken(messageOf(error));
  process.stderr.write(`${exit.message}\n`);
  process.exitCode = exit.code;
}
