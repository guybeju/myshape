// The one machine claude-agg runs on, as the board's 機器 tab shows it (the
// board's contract section 4.2; spec/machine.markdown): its load, threads,
// memory and disk, and the tasks claude-agg has on it. The supervisor writes
// the block to agg/machine.json and agg-board.mjs hands it to the board.
//
// Everything is read through Node's own calls and two files under /proc: no
// program is started and nothing goes over the network. The id and the labels
// are fixed words, so no host, user or folder name leaves the machine. A value
// that cannot be read is null, never a guess.

import { createHash } from "node:crypto";
import { readFileSync, statfsSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";

import type { HoldEntry, TaskEntry, TaskState } from "#agg/state-files.js";

import type { StateStore } from "./state-store.js";

/** The machine's id: fixed, so a CPU score declared for it stays with it. */
export const MACHINE_ID = "this-machine";
const MACHINE_LABEL = "這台電腦";
/** The disk that holds the workers' worktrees. */
const DISK_LABEL = "worktree";
/** The board's limit of work items on one machine. */
export const MAX_WORK_ITEMS = 128;
/** A reading is written each minute and the board reads it within seconds: older than this, none came. */
const STALE_AFTER_S = 120;
const GIB = 1024 ** 3;
const KIB = 1024;

type WorkStatus = "running" | "needs_you" | "stuck" | "waiting" | "finished";

/** One task on the machine. A field that is undefined is left out of the file. */
export interface WorkItem {
  name: string;
  topic: string | undefined;
  /** Undefined for a task state claude-agg does not have: the board takes it as unknown. */
  status: WorkStatus | undefined;
  /** When it came into that status, in epoch seconds. */
  since: number | undefined;
  also_running: true | undefined;
}

export interface Machine {
  id: string;
  label: string;
  state: "ok";
  measured_epoch: number;
  /** Only inside WSL. */
  wsl?: true;
  resources: {
    load1: number | null;
    threads: number | null;
    /** `linux` is the board's name for the memory of the system claude-agg runs in, macOS too. */
    memory: { linux: { avail_gb: number | null; total_gb: number | null } };
    disks: { label: string; free_gb: number | null; total_gb: number | null }[];
    work: { count: number; items: WorkItem[] };
  };
}

export interface MachinesBlock {
  v: 1;
  stale_after_s: number;
  generated_epoch: number;
  machines: Machine[];
}

/** What is asked of the machine; each call may throw. */
export interface MachineSystem {
  platform: string;
  /** Over 1, 5 and 15 minutes. */
  loadavg: () => number[];
  threads: () => number;
  /** In bytes. */
  totalMemory: () => number;
  readText: (path: string) => string;
  disk: () => { bsize: number; blocks: number; bavail: number };
}

/** The machine this process runs on; `diskPath` is a folder on the disk to report. */
export function thisMachine(diskPath: string): MachineSystem {
  return {
    platform: process.platform,
    loadavg,
    threads: () => cpus().length,
    totalMemory: totalmem,
    readText: (path) => readFileSync(path, "utf8"),
    disk: () => statfsSync(diskPath),
  };
}

type Say = (problem: string) => void;

/** What `read` gives, or undefined, saying why, when it throws. */
function attempt<T>(what: string, read: () => T, say: Say): T | undefined {
  try {
    return read();
  } catch (error) {
    say(`${what} could not be read: ${(error as Error).message}`);
    return undefined;
  }
}

/** The number `read` gives, or null, saying why, when there is none of at least `least`. */
function figure(what: string, least: number, read: () => number, say: Say): number | null {
  const value = attempt(what, read, say);
  if (value === undefined) return null;
  if (value >= least) return value;
  say(`${what} could not be read: it gave ${value}`);
  return null;
}

/** A figure to two decimals. */
function rounded(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

function gib(bytes: number | null): number | null {
  return bytes === null ? null : rounded(bytes / GIB);
}

/** MemAvailable of /proc/meminfo, in bytes. */
function memAvailable(meminfo: string): number {
  return Number(/^MemAvailable:\s+(\d+) kB$/m.exec(meminfo)?.[1]) * KIB;
}

/**
 * The memory a new program could use, in bytes. Null on macOS: all Node reads
 * there is the pages nothing uses at all, far less than what is available.
 */
function availableMemory(system: MachineSystem, say: Say): number | null {
  if (system.platform !== "linux") return null;
  const read = () => memAvailable(system.readText("/proc/meminfo"));
  return figure("the available memory", 0, read, say);
}

/** Whether this Linux runs inside Windows' WSL: Microsoft builds its kernel, and /proc/version says so. */
function isWsl(system: MachineSystem, say: Say): boolean {
  if (system.platform !== "linux") return false;
  const version = attempt("whether this is WSL", () => system.readText("/proc/version"), say);
  return version !== undefined && /microsoft/i.test(version);
}

const STATUS: Readonly<Record<TaskState, WorkStatus>> = {
  working: "running",
  paused: "waiting",
  blocked: "stuck",
  failed: "stuck",
  done: "finished",
};

/** Whether the task is on the machine: it has not ended, or its worktree is still there. */
function isHere(task: TaskEntry): boolean {
  return (task.state !== "done" && task.state !== "failed") || task.worktree !== undefined;
}

/** Whether the hold's question still waits for the user's answer. */
function isWaiting(store: StateStore, id: string, hold: HoldEntry | undefined): hold is HoldEntry {
  if (hold?.state !== "open") return false;
  const asked = createHash("sha256").update(hold.question).digest("hex");
  return store.readAnswer(id)?.questionSha256 !== asked;
}

/** A UTC ISO time in epoch seconds, or undefined when it is none. */
function epochOf(iso: string): number | undefined {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms / 1000;
}

function workOf(store: StateStore): Machine["resources"]["work"] {
  const holds = store.readHolds();
  const topics = store.readTags();
  const stated = store.readLastStatus();
  const items = [...store.readTasks()]
    .filter(([, task]) => isHere(task))
    .map(([id, task]): WorkItem => {
      const named = { name: id, topic: topics.get(id) };
      const hold = holds.get(id);
      if (isWaiting(store, id, hold)) {
        const also_running = task.state === "working" ? true : undefined;
        return { ...named, status: "needs_you", since: epochOf(hold.hold_set), also_running };
      }
      const last = stated.get(id);
      return {
        ...named,
        status: STATUS[task.state],
        since: last?.state === task.state ? last.ts : undefined,
        also_running: undefined,
      };
    });
  return { count: items.length, items: items.slice(-MAX_WORK_ITEMS) };
}

/**
 * The block for the board: this machine as `system` reads it and the tasks in
 * `store`, at `now` (epoch seconds). Each value that cannot be read is null,
 * and `say` is told which and why.
 */
export function machinesBlock(
  store: StateStore,
  system: MachineSystem,
  now: number,
  say: Say,
): MachinesBlock {
  const machine: Machine = {
    id: MACHINE_ID,
    label: MACHINE_LABEL,
    state: "ok",
    measured_epoch: now,
    ...(isWsl(system, say) ? { wsl: true } : {}),
    resources: {
      load1: rounded(figure("the load", 0, () => system.loadavg()[0] ?? Number.NaN, say)),
      threads: figure("the thread count", 1, system.threads, say),
      memory: {
        linux: {
          avail_gb: gib(availableMemory(system, say)),
          total_gb: gib(figure("the total memory", 1, system.totalMemory, say)),
        },
      },
      disks: [
        {
          label: DISK_LABEL,
          free_gb: gib(figure("the free disk space", 0, () => sizeOf(system, "bavail"), say)),
          total_gb: gib(figure("the disk's size", 1, () => sizeOf(system, "blocks"), say)),
        },
      ],
      work: workOf(store),
    },
  };
  return { v: 1, stale_after_s: STALE_AFTER_S, generated_epoch: now, machines: [machine] };
}

/** The disk's free (`bavail`, what a user may still write) or whole (`blocks`) size, in bytes. */
function sizeOf(system: MachineSystem, blocks: "bavail" | "blocks"): number {
  const disk = system.disk();
  return disk[blocks] * disk.bsize;
}

/**
 * A function that takes a reading and writes agg/machine.json. It never throws:
 * a reading that cannot be written leaves the last one, which the board then
 * shows as old. Each problem is logged once.
 */
export function machineReporter(
  store: StateStore,
  system: MachineSystem,
  nowSeconds: () => number,
  log: (line: string) => void,
): () => void {
  const said = new Set<string>();
  const say = (problem: string): void => {
    if (said.has(problem)) return;
    said.add(problem);
    log(`the machine: ${problem}`);
  };
  return () => {
    try {
      store.writeMachines(machinesBlock(store, system, nowSeconds(), say));
    } catch (error) {
      // A file error's message names the temporary file, another one each time; its code does not.
      const { code, message } = error as NodeJS.ErrnoException;
      say(`its reading was not written: ${code ?? message}`);
    }
  };
}
