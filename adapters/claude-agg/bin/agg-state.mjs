#!/usr/bin/env node
// agg-state.mjs: the writer of $MYSHAPE_HOME/agg/ when no supervisor runs, for
// an agent session (or a person) that plays the supervisor by hand. It writes
// what the supervisor writes (spec/state-files.markdown): tasks.json,
// holds.json, queued.json and ledger.jsonl, and the first line of
// tags/<task>. Never run it while the supervisor runs: the supervisor must stay
// the only writer of those files.
//
//   agg-state.mjs init
//   agg-state.mjs task <task-id> <field>=<value>...   (a value is read as JSON when it parses)
//   agg-state.mjs drop-task <task-id>
//   agg-state.mjs tag <task-id> <topic-id>
//   agg-state.mjs ledger <event> <task-id> [<field>=<value>...]
//   agg-state.mjs hold <task-id> <title> <question> [release|close]
//   agg-state.mjs close-hold <task-id>
//   agg-state.mjs show
//
// init makes agg/ and its directories and the three empty JSON files, and
// leaves files that exist alone. hold prints `question_sha256 <hex>`, the
// SHA-256 the board's answer will carry. Whole files are written as a
// temporary file in agg/ renamed over the old one.
//
// Exit codes: 0 done; 1 a bad argument or a file that could not be read or
// written (stderr says which), with nothing written; 2 no absolute
// MYSHAPE_HOME, or an unknown command.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

// The board's id grammar, as bin/agg-board.mjs checks it (that file is not
// imported: the board's confirmation binds its bytes, and it runs on load).
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const TASK_MAX = 128;
const TOPIC_MAX = 64;
const OPTIONS = "選項：";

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

/** @param {string} message */
const bad = (message) => new Exit(1, `agg-state: ${message}`);

/**
 * @typedef {{ [field: string]: unknown }} Fields
 * @typedef {{ v: 1, tasks: Record<string, Fields> }} TasksDoc
 * @typedef {{ v: 1, holds: Record<string, Fields> }} HoldsDoc
 * @typedef {{ v: 1, queued: unknown[] }} QueuedDoc
 */

/** The agent's state directory, from MYSHAPE_HOME. */
function aggDir() {
  const home = process.env["MYSHAPE_HOME"];
  if (home === undefined || home === "" || !isAbsolute(home))
    throw new Exit(2, "MYSHAPE_HOME must be the board home's absolute path");
  return join(home, "agg");
}

/**
 * A state file's content, or `empty` when there is no file.
 * @template T
 * @param {string} agg
 * @param {string} name
 * @param {T} empty
 * @returns {T}
 */
function readJson(agg, name, empty) {
  try {
    return /** @type {T} */ (JSON.parse(readFileSync(join(agg, name), "utf8")));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return empty;
    throw error;
  }
}

/**
 * Writes a whole state file: a temporary file in the same directory, then a rename.
 * @param {string} agg
 * @param {string} name
 * @param {unknown} value
 */
function writeJson(agg, name, value) {
  const temporary = join(agg, `.tmp-${name}-${process.pid}`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 });
  renameSync(temporary, join(agg, name));
}

/**
 * `<field>=<value>` pairs as an object; a value that parses as JSON is that JSON, else the text.
 * @param {string[]} pairs
 * @returns {Fields}
 */
function fields(pairs) {
  /** @type {Fields} */
  const out = {};
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at <= 0) throw bad(`not <field>=<value>: ${pair}`);
    const raw = pair.slice(at + 1);
    /** @type {unknown} */
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    out[pair.slice(0, at)] = value;
  }
  return out;
}

/**
 * @param {string} what
 * @param {string | undefined} value
 * @param {number} max
 * @returns {string}
 */
function nameArg(what, value, max) {
  if (value === undefined || value.length > max || !NAME.test(value))
    throw bad(`bad ${what} id: ${String(value)}`);
  return value;
}

/** @param {string | undefined} value */
const taskArg = (value) => nameArg("task", value, TASK_MAX);

/** The UTC time now, to the second, as the state files write it. */
function isoNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** @type {TasksDoc} */
const NO_TASKS = { v: 1, tasks: {} };
/** @type {HoldsDoc} */
const NO_HOLDS = { v: 1, holds: {} };
/** @type {QueuedDoc} */
const NO_QUEUED = { v: 1, queued: [] };

/** @type {Record<string, (agg: string, args: string[]) => string>} */
const COMMANDS = {
  init(agg) {
    for (const dir of ["", "inbox", "inbox/handled", "answers", "answers/handled", "tags"])
      mkdirSync(join(agg, dir), { recursive: true, mode: 0o700 });
    if (!existsSync(join(agg, "tasks.json"))) writeJson(agg, "tasks.json", NO_TASKS);
    if (!existsSync(join(agg, "holds.json"))) writeJson(agg, "holds.json", NO_HOLDS);
    if (!existsSync(join(agg, "queued.json"))) writeJson(agg, "queued.json", NO_QUEUED);
    return "";
  },

  task(agg, [id, ...rest]) {
    const task = taskArg(id);
    const given = fields(rest);
    const doc = readJson(agg, "tasks.json", NO_TASKS);
    doc.tasks[task] = { detail: "", unstarted: false, ...doc.tasks[task], ...given };
    writeJson(agg, "tasks.json", doc);
    return "";
  },

  "drop-task"(agg, [id]) {
    const task = taskArg(id);
    const doc = readJson(agg, "tasks.json", NO_TASKS);
    delete doc.tasks[task];
    writeJson(agg, "tasks.json", doc);
    return "";
  },

  tag(agg, [id, topic]) {
    const task = taskArg(id);
    const line = `${nameArg("topic", topic, TOPIC_MAX)} ${isoNow()}\n`;
    appendFileSync(join(agg, "tags", task), line, { mode: 0o600 });
    return "";
  },

  ledger(agg, [event, id, ...rest]) {
    if (event === undefined || event === "") throw bad("ledger needs an event");
    const task = taskArg(id);
    const record = {
      v: 1,
      ts: Math.floor(Date.now() / 1000),
      event,
      task,
      ...fields(rest),
    };
    appendFileSync(join(agg, "ledger.jsonl"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    return "";
  },

  hold(agg, [id, title, question, onAnswer = "release"]) {
    const task = taskArg(id);
    if (title === undefined || question === undefined)
      throw bad("hold <task-id> <title> <question> [release|close]");
    // The board reads options only from a last line that starts with 選項：.
    const lastLine = question.split("\n").at(-1) ?? "";
    if (question.includes(OPTIONS) && !lastLine.startsWith(OPTIONS))
      throw bad(`the options line must be the question's last line, starting with ${OPTIONS}`);
    if (onAnswer !== "release" && onAnswer !== "close")
      throw bad(`on_answer must be release or close, not ${onAnswer}`);
    const doc = readJson(agg, "holds.json", NO_HOLDS);
    doc.holds[task] = {
      state: "open",
      title,
      question,
      on_answer: onAnswer,
      hold_set: isoNow(),
      origin: "",
      hold_bucket: "live",
      hold_until: null,
      unresolved_blocker_ids: [],
    };
    writeJson(agg, "holds.json", doc);
    return `question_sha256 ${createHash("sha256").update(question).digest("hex")}\n`;
  },

  "close-hold"(agg, [id]) {
    const task = taskArg(id);
    const doc = readJson(agg, "holds.json", NO_HOLDS);
    const hold = doc.holds[task];
    if (hold !== undefined) hold["state"] = "closed";
    writeJson(agg, "holds.json", doc);
    return "";
  },

  show(agg) {
    return ["tasks.json", "holds.json", "queued.json"]
      .map((name) => `== ${name}\n${JSON.stringify(readJson(agg, name, null), null, 1)}\n`)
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
    throw new Exit(2, "usage: agg-state.mjs init|task|drop-task|tag|ledger|hold|close-hold|show …");
  return run(agg, args);
}

try {
  process.stdout.write(main(process.argv.slice(2)));
} catch (error) {
  const exit =
    error instanceof Exit ? error : bad(error instanceof Error ? error.message : String(error));
  process.stderr.write(`${exit.message}\n`);
  process.exitCode = exit.code;
}
