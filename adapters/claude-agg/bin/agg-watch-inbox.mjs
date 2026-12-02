#!/usr/bin/env node
// agg-watch-inbox.mjs: prints one line per action record in claude-agg's inbox,
// for an agent session (or a person) that plays the supervisor by hand with
// agg-state.mjs, so a file-watching tool can wake it when the board delivers.
//
//   agg-watch-inbox.mjs [--for <ms>] [--every <ms>] [<inbox-dir>]
//
// <inbox-dir> defaults to $MYSHAPE_HOME/agg/inbox. It prints the files already
// there first, then each new one as it lands, one line each, as
//   inbox <file> -> <one-line summary>
// and checks again every 2 seconds (--every <ms> changes that). Only `*.json`
// files directly in the directory count: inbox/handled/ and names that start
// with `.` are skipped. Each file is printed once per run. Whoever handles a
// file moves it to inbox/handled/, so what is still in the inbox is unhandled
// and a restart misses nothing. A missing directory reads as empty.
//
// It runs until it is stopped, or for <ms> milliseconds with --for (then it
// checks once more and exits 0), which is how the tests stop it. It only
// reads. Exit code 2: a bad argument, or no directory and no MYSHAPE_HOME.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const EVERY_MS = 2000;
const SUMMARY_MAX = 200;

/**
 * @typedef {{ [field: string]: unknown }} Fields
 * @typedef {{ dir: string, forMs: number | null, everyMs: number }} Options
 */

/** @param {string} message */
function fail(message) {
  process.stderr.write(`agg-watch-inbox: ${message}\n`);
  process.exitCode = 2;
}

/**
 * @param {string} flag
 * @param {string | undefined} value
 * @returns {number | null}
 */
function msArg(flag, value) {
  if (value === undefined || !/^[1-9][0-9]{0,9}$/.test(value)) {
    fail(`${flag} takes a whole number of milliseconds, not ${String(value)}`);
    return null;
  }
  return Number(value);
}

/**
 * @param {string[]} argv
 * @returns {Options | null}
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
      if (ms === null) return null;
      if (arg === "--for") forMs = ms;
      else everyMs = ms;
    } else if (arg !== undefined && dir === undefined && !arg.startsWith("--")) {
      dir = arg;
    } else {
      fail(`usage: agg-watch-inbox.mjs [--for <ms>] [--every <ms>] [<inbox-dir>]`);
      return null;
    }
  }
  if (dir === undefined) {
    const home = process.env["MYSHAPE_HOME"];
    if (home === undefined || home === "") {
      fail("MYSHAPE_HOME is not set and no inbox directory was given");
      return null;
    }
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
 * One line saying what an inbox file holds.
 * @param {string} path
 */
function summarize(path) {
  /** @type {unknown} */
  let file;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return "unreadable";
  }
  if (!isObject(file)) return "unreadable";
  const r = isObject(file["record"]) ? file["record"] : {};
  const topic = r["topic"];
  const kind = r["kind"];
  const what =
    kind === "answer"
      ? `answer ${String(r["task"])}: ${String(r["answer"])}`
      : kind === "notice"
        ? `notice ${String(r["event"])}: ${String(r["text"])}`
        : kind === "direct"
          ? `direct ${String(r["task"])}: ${String(r["text"])}`
          : kind === "message"
            ? `message ${String(isObject(topic) ? topic["id"] : undefined)}: ${String(r["text"])}`
            : String(kind);
  return what.replaceAll(/\s+/g, " ").slice(0, SUMMARY_MAX);
}

/**
 * The record files in the directory now, by name; none when it is missing.
 * @param {string} dir
 */
function recordFiles(dir) {
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .toSorted()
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
  const deadline = forMs === null ? Infinity : Date.now() + forMs;
  const pass = () => {
    for (const name of recordFiles(dir)) {
      if (seen.has(name)) continue;
      seen.add(name);
      process.stdout.write(`inbox ${name} -> ${summarize(join(dir, name))}\n`);
    }
    const left = deadline - Date.now();
    if (left > 0) setTimeout(pass, Math.min(everyMs, left));
  };
  pass();
}

const options = parseArgs(process.argv.slice(2));
if (options !== null) watch(options);
