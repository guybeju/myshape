#!/usr/bin/env node
// agg-watch-inbox.mjs: prints one line per action record in claude-agg's inbox,
// for an agent session (or a person) that plays the supervisor by hand with
// agg-state.mjs, so a file-watching tool can wake it when the board delivers.
//
//   agg-watch-inbox.mjs [--for <ms>] [--every <ms>] [<inbox-dir>]
//
// <inbox-dir> defaults to $MYSHAPE_HOME/agg/inbox, and then MYSHAPE_HOME must
// be an absolute path. It prints the files already there first, then each new
// one as it lands, one line each, as
//   inbox <file> -> <one-line summary>
// in the order to handle them: by `received_ms` (spec/state-files.markdown),
// then by name. It checks again every 2 seconds (--every <ms> changes that).
// Only `*.json` files directly in the directory count: inbox/handled/ and
// names that start with `.` are skipped. Each file is printed once per run.
// Whoever handles a file moves it to inbox/handled/, so what is still in the
// inbox is unhandled and a restart misses nothing. While the directory is
// missing or cannot be read it says so once on stderr, and again once it can
// be read.
//
// It runs until it is stopped, or for <ms> milliseconds with --for (then it
// checks once more and exits 0), which is how the tests stop it. It only
// reads. Exit codes: 0 done (with --for); 2 a bad argument, or no directory
// and no absolute MYSHAPE_HOME, as in agg-state.mjs (agg-board.mjs exits 1
// for that).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const EVERY_MS = 2000;
/** The longest delay setTimeout keeps; a longer one fires at once. */
const MS_MAX = 2 ** 31 - 1;
const SUMMARY_MAX = 200;

/**
 * @typedef {{ [field: string]: unknown }} Fields
 * @typedef {{ dir: string, forMs: number | null, everyMs: number }} Options
 */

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
const usage = (message) => new Exit(2, `agg-watch-inbox: ${message}`);

/**
 * @param {string} flag
 * @param {string | undefined} value
 * @returns {number}
 */
function msArg(flag, value) {
  if (value === undefined || !/^[1-9][0-9]{0,9}$/.test(value) || Number(value) > MS_MAX)
    throw usage(
      `${flag} takes a whole number of milliseconds up to ${MS_MAX}, not ${String(value)}`,
    );
  return Number(value);
}

/**
 * @param {string[]} argv
 * @returns {Options}
 */
function parseArgs(argv) {
  /** @type {number | null} */
  let forMs = null;
  let everyMs = EVERY_MS;
  /** @type {string | undefined} */
  let dir;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--for" || arg === "--every") {
      i += 1;
      const ms = msArg(arg, argv[i]);
      if (arg === "--for") forMs = ms;
      else everyMs = ms;
    } else if (arg !== undefined && dir === undefined && !arg.startsWith("--")) {
      dir = arg;
    } else {
      throw usage("usage: agg-watch-inbox.mjs [--for <ms>] [--every <ms>] [<inbox-dir>]");
    }
  }
  if (dir === undefined) {
    const home = process.env["MYSHAPE_HOME"];
    if (home === undefined || home === "" || !isAbsolute(home))
      throw usage(
        "MYSHAPE_HOME must be the board home's absolute path, or give the inbox directory",
      );
    dir = join(home, "agg", "inbox");
  }
  return { dir, forMs, everyMs };
}

/**
 * @param {unknown} value
 * @returns {value is Fields}
 */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One summary per record kind, keyed by kind as bin/agg-board.mjs's tables are.
 * @type {Record<string, (r: Fields) => string>}
 */
const SUMMARY = {
  answer: (r) => `answer ${String(r["task"])}: ${String(r["answer"])}`,
  notice: (r) => `notice ${String(r["event"])}: ${String(r["text"])}`,
  direct: (r) => `direct ${String(r["task"])}: ${String(r["text"])}`,
  message: (r) =>
    `message ${String(isObject(r["topic"]) ? r["topic"]["id"] : undefined)}: ${String(r["text"])}`,
  tag: (r) => `tag ${String(r["task"])}: ${String(r["topic"])}`,
};

/**
 * An inbox file: when deliver landed it (Infinity when that cannot be read) and one line
 * saying what it holds.
 * @param {string} path
 * @returns {{ receivedMs: number, summary: string }}
 */
function readRecord(path) {
  /** @type {unknown} */
  let file;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    file = null;
  }
  if (!isObject(file)) return { receivedMs: Infinity, summary: "unreadable" };
  const received = file["received_ms"];
  const r = isObject(file["record"]) ? file["record"] : {};
  const kind = String(r["kind"]);
  const say = Object.hasOwn(SUMMARY, kind) ? SUMMARY[kind] : undefined;
  const what = say === undefined ? kind : say(r);
  return {
    receivedMs: typeof received === "number" ? received : Infinity,
    summary: what.replaceAll(/\s+/g, " ").slice(0, SUMMARY_MAX),
  };
}

/**
 * The record file names in the directory now, or the error code when it cannot be read.
 * @param {string} dir
 * @returns {string[] | string}
 */
function recordFiles(dir) {
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code ?? String(error);
  }
  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .filter((name) => {
      try {
        return statSync(join(dir, name)).isFile();
      } catch {
        return false;
      }
    });
}

/** @param {Options} options */
function watch({ dir, forMs, everyMs }) {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string | null} */
  let unreadable = null;
  const deadline = forMs === null ? Infinity : Date.now() + forMs;
  const pass = () => {
    const names = recordFiles(dir);
    if (typeof names === "string") {
      if (unreadable !== names)
        process.stderr.write(`agg-watch-inbox: cannot read ${dir} (${names}); waiting for it\n`);
      unreadable = names;
    } else {
      if (unreadable !== null) process.stderr.write(`agg-watch-inbox: ${dir} can be read now\n`);
      unreadable = null;
      const fresh = names
        .filter((name) => !seen.has(name))
        .map((name) => ({ name, ...readRecord(join(dir, name)) }))
        .toSorted((a, b) => a.receivedMs - b.receivedMs || (a.name < b.name ? -1 : 1));
      for (const { name, summary } of fresh) {
        seen.add(name);
        process.stdout.write(`inbox ${name} -> ${summary}\n`);
      }
    }
    const left = deadline - Date.now();
    if (left > 0) setTimeout(pass, Math.min(everyMs, left));
  };
  pass();
}

try {
  watch(parseArgs(process.argv.slice(2)));
} catch (error) {
  const exit = error instanceof Exit ? error : new Exit(1, `agg-watch-inbox: ${String(error)}`);
  process.stderr.write(`${exit.message}\n`);
  process.exitCode = exit.code;
}
