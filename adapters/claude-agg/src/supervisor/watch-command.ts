// `agg-state.mjs watch`: adds, lists and retires standing watches (watches.ts)
// while no supervisor runs. What the supervisor's reader refuses is refused
// here before anything is written, by that reader itself.

import { parseArgs } from "node:util";

import type { WatchAnswer, WatchesFile, WatchRecord } from "#agg/state-files.js";

import { checkedWatches } from "./watches.js";

export { readWatches, WATCHES_FILE } from "./watches.js";

export const WATCH_FORMS =
  "add <id> --title <text> --then <text> --topic <topic-id> --review <YYYY-MM-DD> " +
  "--repo github.com/<owner>/<repo> --branch <branch> --path <path> [--path <path>...] " +
  "| list | retire <id>";

/** Why the command was refused, or what it prints and the file to write, when it changes one. */
export type Commanded = { refused: string } | { out: string; save?: WatchesFile };

const FORM: Commanded = { refused: `watch takes ${WATCH_FORMS}` };
const NONE: WatchesFile = { v: 1, next_k: 1, watches: [] };
const FLAG = { type: "string", multiple: true } as const;
const OPTIONS = {
  title: FLAG,
  // oxlint-disable-next-line unicorn/no-thenable -- the flag's name; nothing awaits this.
  then: FLAG,
  topic: FLAG,
  review: FLAG,
  repo: FLAG,
  branch: FLAG,
  path: FLAG,
};

/** What `add`'s arguments give each flag, or undefined when they are not its form. */
function parsed(args: readonly string[]) {
  try {
    return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true });
  } catch {
    return undefined;
  }
}

/** The watch that `add`'s arguments describe, unchecked; undefined when they are not its form. */
function described(args: readonly string[], k: number): WatchRecord | undefined {
  const given = parsed(args);
  if (given === undefined) return undefined;
  const { path: paths = [], ...single } = given.values;
  const { title = [], then = [], topic = [], review = [], repo = [], branch = [] } = single;
  const each = [given.positionals, title, then, topic, review, repo, branch];
  if (paths.length === 0 || each.some((values) => values.length !== 1)) return undefined;
  const [id, name, todo, on, until, where, target] = each.flat() as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  return {
    id,
    title: name,
    // oxlint-disable-next-line unicorn/no-thenable -- the record's field name; nothing awaits this.
    then: todo,
    topic: on,
    hold_until: until,
    triggers: [{ k, kind: "paths", repo: where, branch: target, paths }],
    clears: [],
    refusals: [],
  };
}

function add(args: readonly string[], file: WatchesFile): Commanded {
  const watch = described(args, file.next_k);
  if (watch === undefined) return FORM;
  const save = { ...file, next_k: file.next_k + 1, watches: [...file.watches, watch] };
  const checked = checkedWatches(save);
  return checked.ok
    ? { out: `added the watch ${watch.id}\n`, save }
    : { refused: `the watch was not added: ${checked.why}` };
}

function retire([id, ...rest]: readonly string[], file: WatchesFile): Commanded {
  if (id === undefined || rest.length > 0) return FORM;
  const watches = file.watches.filter((watch) => watch.id !== id);
  return watches.length === file.watches.length
    ? { refused: `there is no watch ${id}: watch list shows them` }
    : { out: `retired the watch ${id}\n`, save: { ...file, watches } };
}

function answerLines(what: string, answers: readonly WatchAnswer[]): string[] {
  return answers.map(({ head, at }) => `  ${what}: ${head} (${at})`);
}

function listed(watch: WatchRecord): string {
  return [
    `${watch.id}  ${watch.title}`,
    `  then: ${watch.then}`,
    `  topic: ${watch.topic}`,
    `  review: ${watch.hold_until}`,
    ...watch.triggers.map(
      ({ repo, branch, paths }) => `  watches: ${repo} ${branch}: ${paths.join(", ")}`,
    ),
    ...answerLines("let through", watch.clears),
    ...answerLines("not to push", watch.refusals),
    "",
  ].join("\n");
}

function list(args: readonly string[], file: WatchesFile): Commanded {
  if (args.length > 0) return FORM;
  return { out: file.watches.map(listed).join("\n") || "no watches\n" };
}

const COMMANDS = new Map([
  ["add", add],
  ["list", list],
  ["retire", retire],
]);

/** What `watch <args>` does to `file`, the watches now; undefined when there is no file yet. */
export function watchCommand(args: readonly string[], file: WatchesFile | undefined): Commanded {
  const [name = "", ...rest] = args;
  return COMMANDS.get(name)?.(rest, file ?? NONE) ?? FORM;
}
