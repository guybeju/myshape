// The supervisor's side of the agent's state files (spec/state-files.markdown):
// it is the only writer of tasks.json, holds.json, queued.json, machine.json and
// ledger.jsonl, and it writes the first line of each tags/<task-id>. Whole
// files are written to a new temporary file in the same directory (opened
// with `wx`, so it never follows or reuses a name) and renamed over the old
// one; the temporary file of a write that fails is removed. Every byte
// written passes through `redact`, so the subscription token cannot reach a
// state file.

import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import type {
  HoldEntry,
  HoldsFile,
  LedgerEvent,
  QueuedEntry,
  QueuedFile,
  TaskEntry,
  TasksFile,
  TaskState,
  UnplannedEntry,
  WatchesFile,
} from "#agg/state-files.js";

import type { MachinesBlock } from "./machine.js";
import type { Question } from "./outputs.js";

/** A queued entry with the supervisor's own fields; the board reads only QueuedEntry's. */
export interface PlannedTask extends QueuedEntry {
  /** The topic the task was planned for. */
  topic_hint: string;
  /** The name of the target repository in the supervisor's settings. */
  repo: string;
  /** What the planner asked the worker to do. */
  prompt: string;
  /** The planner's question the worker asks the user first (ask-first.ts), when there is one. */
  ask?: Question;
}

/** A ledger event as written, without `v` and `ts`, which the store adds. */
export type LedgerLine = LedgerEvent extends infer E
  ? E extends LedgerEvent
    ? Omit<E, "v" | "ts">
    : never
  : never;

/** A state file that exists but is not the format the spec describes. */
export class StateFileError extends Error {
  constructor(path: string, problem: string) {
    super(`${path}: ${problem}`);
    this.name = "StateFileError";
  }
}

const DIRS = ["inbox/handled", "answers/handled", "tags"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The ledger line as a `task.status` event, or undefined when it is another one or not whole. */
function statusEvent(line: string): Extract<LedgerEvent, { event: "task.status" }> | undefined {
  if (!line.includes('"task.status"')) return undefined;
  try {
    const event = JSON.parse(line) as LedgerEvent;
    return event.event === "task.status" ? event : undefined;
  } catch {
    return undefined;
  }
}

export class StateStore {
  readonly agg: string;
  private readonly redact: (text: string) => string;
  private readonly nowSeconds: () => number;

  constructor(agg: string, redact: (text: string) => string, nowSeconds: () => number) {
    this.agg = agg;
    this.redact = redact;
    this.nowSeconds = nowSeconds;
  }

  /** Makes `agg/` and its directories, mode 0700, when they are missing. */
  setUp(): void {
    mkdirSync(this.agg, { recursive: true, mode: 0o700 });
    for (const dir of DIRS) mkdirSync(join(this.agg, dir), { recursive: true, mode: 0o700 });
  }

  private readFile(name: string, key: string): unknown {
    const path = join(this.agg, name);
    if (!existsSync(path)) return undefined;
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new StateFileError(path, `is not valid JSON (${(error as Error).message})`);
    }
    if (!isRecord(doc) || doc["v"] !== 1) throw new StateFileError(path, "is not a v 1 object");
    return doc[key];
  }

  /** The object under `key` as a map; a missing file or key is an empty one. */
  private readEntries<Entry>(name: string, key: string): Map<string, Entry> {
    const entries = this.readFile(name, key) ?? {};
    if (!isRecord(entries)) throw new StateFileError(join(this.agg, name), `bad ${key}`);
    return new Map(Object.entries(entries as Record<string, Entry>));
  }

  private writeFile(name: string, doc: object): void {
    const path = join(this.agg, name);
    const temp = join(this.agg, `.tmp-${name}-${process.pid}-${randomBytes(6).toString("hex")}`);
    const fd = openSync(temp, "wx", 0o600);
    try {
      try {
        writeSync(fd, this.redact(`${JSON.stringify(doc)}\n`));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, path);
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
  }

  readTasks(): Map<string, TaskEntry> {
    return this.readEntries<TaskEntry>("tasks.json", "tasks");
  }

  writeTasks(tasks: ReadonlyMap<string, TaskEntry>): void {
    const file: TasksFile = { v: 1, tasks: Object.fromEntries(tasks) };
    this.writeFile("tasks.json", file);
  }

  readHolds(): Map<string, HoldEntry> {
    return this.readEntries<HoldEntry>("holds.json", "holds");
  }

  writeHolds(holds: ReadonlyMap<string, HoldEntry>): void {
    const file: HoldsFile = { v: 1, holds: Object.fromEntries(holds) };
    this.writeFile("holds.json", file);
  }

  readQueued(): PlannedTask[] {
    const queued = this.readFile("queued.json", "queued") ?? [];
    if (!Array.isArray(queued)) {
      throw new StateFileError(join(this.agg, "queued.json"), "bad queued");
    }
    return queued as PlannedTask[];
  }

  /** What queued.json remembers of the inbox files a planner was given, by file name. */
  readUnplanned(): Map<string, UnplannedEntry> {
    return this.readEntries<UnplannedEntry>("queued.json", "unplanned");
  }

  /** Writes the queue and what is remembered of the inbox files, in one rename. */
  writeQueued(
    queued: readonly QueuedEntry[],
    unplanned: ReadonlyMap<string, UnplannedEntry>,
  ): void {
    const file: QueuedFile = {
      v: 1,
      queued: [...queued],
      unplanned: Object.fromEntries(unplanned),
    };
    this.writeFile("queued.json", file);
  }

  /** Writes the watches with the answers recorded in them (watches.ts). */
  writeWatches(file: WatchesFile): void {
    this.writeFile("watches.json", file);
  }

  /** Writes the block about the machine the supervisor runs on (machine.ts). */
  writeMachines(machines: MachinesBlock): void {
    this.writeFile("machine.json", { v: 1, machines });
  }

  /**
   * Each task's last `task.status` line: the state it told and when, in epoch
   * seconds. A line that cannot be read is passed over; the board, which gets
   * every line, is the one that reports it.
   */
  readLastStatus(): Map<string, { state: TaskState; ts: number }> {
    const path = join(this.agg, "ledger.jsonl");
    const last = new Map<string, { state: TaskState; ts: number }>();
    if (!existsSync(path)) return last;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const event = statusEvent(line);
      if (event !== undefined) last.set(event.task, { state: event.state, ts: event.ts });
    }
    return last;
  }

  /** Appends one ledger line, in one write. */
  appendLedger(line: LedgerLine): void {
    const event = { v: 1, ts: this.nowSeconds(), ...line };
    const text = this.redact(`${JSON.stringify(event)}\n`);
    appendFileSync(join(this.agg, "ledger.jsonl"), text, { mode: 0o600 });
  }

  /** Appends `<topic> <time>` to tags/<task>, in one write. */
  appendTag(task: string, topic: string, iso: string): void {
    appendFileSync(join(this.agg, "tags", task), `${topic} ${iso}\n`, { mode: 0o600 });
  }

  /** Each task's topic now: the first word of the last line of its tag file. */
  readTags(): Map<string, string> {
    const dir = join(this.agg, "tags");
    const tags = new Map<string, string>();
    if (!existsSync(dir)) return tags;
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const lines = readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean);
      const topic = lines.at(-1)?.split(" ")[0];
      if (topic !== undefined && topic !== "") tags.set(name, topic);
    }
    return tags;
  }

  /** The answer the captain gave to `task`'s hold, as deliver landed it, or undefined. */
  readAnswer(
    task: string,
  ): { id: string; answer: string; label: string; questionSha256: string } | undefined {
    const path = join(this.agg, "answers", `${task}.json`);
    if (!existsSync(path)) return undefined;
    const landed = JSON.parse(readFileSync(path, "utf8")) as {
      record?: { id?: unknown; answer?: unknown; label?: unknown; question_sha256?: unknown };
    };
    const record = landed.record ?? {};
    return {
      id: String(record.id),
      answer: String(record.answer ?? ""),
      label: String(record.label ?? ""),
      questionSha256: String(record.question_sha256 ?? ""),
    };
  }

  /** Each file deliver landed in inbox/ and the supervisor has not handled yet, with its text. */
  readInbox(): { file: string; text: string }[] {
    const dir = join(this.agg, "inbox");
    const files: { file: string; text: string }[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || !entry.isFile() || !entry.name.endsWith(".json")) continue;
      files.push({ file: entry.name, text: readFileSync(join(dir, entry.name), "utf8") });
    }
    return files;
  }

  /** Moves inbox/<file> to inbox/handled/<file>; a file already moved is left as it is. */
  retireInbox(file: string): void {
    const from = join(this.agg, "inbox", file);
    if (existsSync(from)) renameSync(from, join(this.agg, "inbox", "handled", file));
  }

  /** Moves answers/<task>.json to answers/handled/<task>.<write-id>.json. */
  retireAnswer(task: string, writeId: string): void {
    renameSync(
      join(this.agg, "answers", `${task}.json`),
      join(this.agg, "answers", "handled", `${task}.${writeId}.json`),
    );
  }
}
