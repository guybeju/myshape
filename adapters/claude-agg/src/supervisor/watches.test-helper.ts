// Watches for the tests: one valid record to change, and the one table of
// values both the supervisor's reader and `agg-state.mjs watch add` refuse.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { WatchesFile, WatchRecord, WatchTrigger } from "#agg/state-files.js";

import { Watches, WATCHES_FILE } from "./watches.js";

/** The watches of a home that has none. */
export const NO_WATCHES = new Watches({
  agg: "/nonexistent",
  save: () => {
    throw new Error("nothing to save");
  },
  log: () => {},
  now: () => "",
});

export const HEAD = "a".repeat(40);
export const OTHER_HEAD = "b".repeat(40);

export function trigger(changes: Partial<WatchTrigger> = {}): WatchTrigger {
  return {
    k: 1,
    kind: "paths",
    repo: "github.com/owner/app",
    branch: "main",
    paths: ["src/forge.ts"],
    ...changes,
  };
}

export function watch(changes: Partial<WatchRecord> = {}): WatchRecord {
  return {
    id: "forge-look",
    title: "推送前的檢查",
    // oxlint-disable-next-line unicorn/no-thenable -- the record\'s field name, a string.
    then: "把 forge.ts 的改動讀完",
    topic: "build",
    hold_until: "2027-01-31",
    triggers: [trigger()],
    clears: [],
    refusals: [],
    ...changes,
  };
}

export function watchesFile(...watches: WatchRecord[]): WatchesFile {
  return { v: 1, next_k: 100, watches };
}

/** Writes agg/watches.json as the tool does; `text` is written as it is. */
export function writeWatches(agg: string, content: WatchesFile | string): string {
  const path = join(agg, WATCHES_FILE);
  const text = typeof content === "string" ? content : `${JSON.stringify(content)}\n`;
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

/** The fields a person gives a watch, one value each. */
export interface Given {
  id: string;
  title: string;
  then: string;
  topic: string;
  hold_until: string;
  repo: string;
  branch: string;
  path: string;
}

export const GIVEN: Given = {
  id: "forge-look",
  title: "推送前的檢查",
  // oxlint-disable-next-line unicorn/no-thenable -- the record\'s field name, a string.
  then: "把 forge.ts 的改動讀完",
  topic: "build",
  hold_until: "2027-01-31",
  repo: "github.com/owner/app",
  branch: "main",
  path: "src/forge.ts",
};

/** The record made of these fields. */
export function given({ repo, branch, path, ...fields }: Given): WatchRecord {
  return watch({ ...fields, triggers: [trigger({ repo, branch, paths: [path] })] });
}

/** Values no watch may have, as `[what is wrong, the field, the value]`. */
export const REFUSED: readonly (readonly [string, keyof Given, string])[] = [
  ["an id with a capital", "id", "Forge"],
  ["an id that starts with a dash", "id", "-forge"],
  ["an id of 61 characters", "id", "a".repeat(61)],
  ["an id that is a path", "id", "../forge"],
  ["a title of two lines", "title", "one\ntwo"],
  ["a title that turns the text direction", "title", "a\u202Eb"],
  ["a title with a line separator", "title", "a\u2028b"],
  ["a title with a paragraph separator", "title", "a\u2029b"],
  ["a title with an escape code", "title", "\u001b[2Jx"],
  ["a title of 201 characters", "title", "字".repeat(201)],
  ["a then of two lines", "then", "one\ntwo"],
  ["a topic with a space", "topic", "a b"],
  ["a topic that starts with a dot", "topic", ".build"],
  ["a topic of 65 characters", "topic", "a".repeat(65)],
  ["a date without its day", "hold_until", "2027-01"],
  ["a date that does not exist", "hold_until", "2027-02-30"],
  ["a date with a time", "hold_until", "2027-01-31T00:00:00Z"],
  ["a repository on another host", "repo", "gitlab.com/owner/app"],
  ["a repository without its host", "repo", "owner/app"],
  ["a repository given as a URL", "repo", "https://github.com/owner/app"],
  ["a repository named with .git", "repo", "github.com/owner/app.git"],
  ["a repository named ..", "repo", "github.com/owner/.."],
  ["a repository with a path below it", "repo", "github.com/owner/app/x"],
  ["a branch with ..", "branch", "a..b"],
  ["a branch that starts with a dash", "branch", "-main"],
  ["a branch with a question mark", "branch", "main?x"],
  ["a branch with an empty part", "branch", "a//b"],
  ["a branch with a hidden part", "branch", "a/.b"],
  ["a branch that ends in a slash", "branch", "main/"],
  ["an absolute path", "path", "/src/forge.ts"],
  ["a path with ..", "path", "src/../forge.ts"],
  ["a path with .", "path", "./src"],
  ["a folder with ..", "path", "src/../"],
  ["a folder with an empty part", "path", "src//"],
  ["a path with an empty part", "path", "src//forge.ts"],
  ["a path that is only a slash", "path", "/"],
  ["a path with two stars", "path", "src/*/*.ts"],
  ["a folder with a star", "path", "src/*/"],
  ["a path of two lines", "path", "src\nforge.ts"],
  ["a path of 201 characters", "path", "a".repeat(201)],
];
