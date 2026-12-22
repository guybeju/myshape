// The machine's reading: made-up Linux, WSL and macOS machines, and the state
// files a supervisor writes, in a scratch directory of each test's own.
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { HoldEntry, TaskEntry } from "#agg/state-files.js";

import { redactor } from "./credential.js";
import { removeTrees } from "./fixtures.test-helper.js";
import {
  machineReporter,
  machinesBlock,
  MACHINE_ID,
  MAX_WORK_ITEMS,
  thisMachine,
  type MachineSystem,
} from "./machine.js";
import { StateStore } from "./state-store.js";

const GIB = 1024 ** 3;
const NOW = 1_796_000_000;
const QUESTION = "Keep the old cache?\n選項：A | B";

const sandbox = mkdtempSync(join(tmpdir(), "claude-agg-machine-"));
afterAll(() => removeTrees([sandbox]));
let stores = 0;

/** A store on a new directory of its own; `clock.now` is the time its ledger lines get. */
function newStore() {
  stores += 1;
  const clock = { now: NOW - 1000 };
  const agg = join(sandbox, `agg-${stores}`);
  const store = new StateStore(agg, redactor("not-a-real-token"), () => clock.now);
  store.setUp();
  return { store, clock, agg };
}

const LINUX_FILES: Record<string, string> = {
  "/proc/version": "Linux version 6.8.0-31-generic (build@example) (gcc 13.2.0) #31-Ubuntu SMP\n",
  "/proc/meminfo": [
    "MemTotal:       16777216 kB",
    "MemFree:          524288 kB",
    "MemAvailable:   10485760 kB",
    "Buffers:          102400 kB",
    "",
  ].join("\n"),
};

const LINUX: MachineSystem = {
  platform: "linux",
  loadavg: () => [1.234, 5, 9],
  threads: () => 8,
  totalMemory: () => 16 * GIB,
  readText: (path) => {
    const text = LINUX_FILES[path];
    if (text === undefined) throw new Error(`ENOENT: ${path}`);
    return text;
  },
  disk: () => ({ bsize: 4096, blocks: (500 * GIB) / 4096, bavail: (120.5 * GIB) / 4096 }),
};

const WSL: MachineSystem = {
  ...LINUX,
  readText: (path) =>
    path === "/proc/version"
      ? "Linux version 5.15.167.4-microsoft-standard-WSL2 (root@example) (gcc 11.2.0) #1 SMP\n"
      : LINUX.readText(path),
};

/** macOS has no /proc: a read of it throws. */
const MACOS: MachineSystem = {
  platform: "darwin",
  loadavg: () => [2.5, 5, 9],
  threads: () => 10,
  totalMemory: () => 32 * GIB,
  readText: (path) => {
    throw new Error(`ENOENT: ${path}`);
  },
  disk: () => ({ bsize: 4096, blocks: (926 * GIB) / 4096, bavail: (400 * GIB) / 4096 }),
};

/** The one machine of the block for `system`, and what was said while reading it. */
function reading(system: MachineSystem, store = newStore().store) {
  const said: string[] = [];
  const block = machinesBlock(store, system, NOW, (problem) => said.push(problem));
  expect(block.machines).toHaveLength(1);
  const [machine] = block.machines;
  if (machine === undefined) throw new Error("no machine");
  return { block, machine, said };
}

describe("the machine", () => {
  it("on Linux: load, threads, memory and the worktrees' disk, and no wsl flag", () => {
    const { block, machine, said } = reading(LINUX);
    expect(block).toMatchObject({ v: 1, stale_after_s: 120, generated_epoch: NOW });
    expect(machine).toEqual({
      id: "this-machine",
      label: "這台電腦",
      state: "ok",
      measured_epoch: NOW,
      resources: {
        load1: 1.23,
        threads: 8,
        memory: { linux: { avail_gb: 10, total_gb: 16 } },
        disks: [{ label: "worktree", free_gb: 120.5, total_gb: 500 }],
        work: { count: 0, items: [] },
      },
    });
    expect(machine).not.toHaveProperty("wsl");
    expect(said).toEqual([]);
  });

  it("inside WSL: the same, with the wsl flag", () => {
    const { machine, said } = reading(WSL);
    expect(machine.wsl).toBe(true);
    expect(machine.resources).toEqual(reading(LINUX).machine.resources);
    expect(said).toEqual([]);
  });

  it("on macOS: available memory is null, not the free pages, and /proc is never read", () => {
    const { machine, said } = reading(MACOS);
    expect(machine).not.toHaveProperty("wsl");
    expect(machine.resources).toMatchObject({
      load1: 2.5,
      threads: 10,
      memory: { linux: { avail_gb: null, total_gb: 32 } },
      disks: [{ label: "worktree", free_gb: 400, total_gb: 926 }],
    });
    expect(said).toEqual([]);
  });

  it("gives an id in the board's grammar that comes from nothing on the machine", () => {
    expect(MACHINE_ID).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._:-]*$/);
    expect(reading(LINUX).machine.id).toBe(reading(MACOS).machine.id);
  });

  it("marks each value it cannot read as null, says which and why, and keeps the others", () => {
    const fail = (): never => {
      throw new Error("EIO: made up");
    };
    const { machine, said } = reading({
      platform: "linux",
      loadavg: fail,
      threads: fail,
      totalMemory: fail,
      readText: fail,
      disk: fail,
    });
    expect(machine).not.toHaveProperty("wsl");
    expect(machine.resources).toEqual({
      load1: null,
      threads: null,
      memory: { linux: { avail_gb: null, total_gb: null } },
      disks: [{ label: "worktree", free_gb: null, total_gb: null }],
      work: { count: 0, items: [] },
    });
    expect(said).toEqual(
      [
        "whether this is WSL",
        "the load",
        "the thread count",
        "the available memory",
        "the total memory",
        "the free disk space",
        "the disk's size",
      ].map((what) => `${what} could not be read: EIO: made up`),
    );
  });

  it("takes no number that cannot be one: no threads, no memory, no size, not a number", () => {
    const { machine, said } = reading({
      ...LINUX,
      loadavg: () => [],
      threads: () => 0,
      totalMemory: () => 0,
      readText: (path) => (path === "/proc/meminfo" ? "MemTotal: 1 kB\n" : LINUX.readText(path)),
      disk: () => ({ bsize: 4096, blocks: 0, bavail: -1 }),
    });
    expect(machine.resources).toMatchObject({
      load1: null,
      threads: null,
      memory: { linux: { avail_gb: null, total_gb: null } },
      disks: [{ free_gb: null, total_gb: null }],
    });
    expect(said).toContain("the load could not be read: it gave NaN");
    expect(said).toContain("the thread count could not be read: it gave 0");
    expect(said).toContain("the available memory could not be read: it gave NaN");
    expect(said).toHaveLength(6);
  });

  it("keeps a true zero: an idle machine, a full disk, no memory left", () => {
    const { machine, said } = reading({
      ...LINUX,
      loadavg: () => [0, 5, 9],
      readText: (path) =>
        path === "/proc/meminfo" ? "MemAvailable: 0 kB\n" : LINUX.readText(path),
      disk: () => ({ bsize: 4096, blocks: GIB / 4096, bavail: 0 }),
    });
    expect(machine.resources).toMatchObject({
      load1: 0,
      memory: { linux: { avail_gb: 0, total_gb: 16 } },
      disks: [{ free_gb: 0, total_gb: 1 }],
    });
    expect(said).toEqual([]);
  });
});

const task = (state: TaskEntry["state"], extra: Partial<TaskEntry> = {}): TaskEntry => ({
  kind: "ship",
  state,
  worktree: "/w",
  ...extra,
});

const openHold: HoldEntry = {
  state: "open",
  title: "Which cache?",
  question: QUESTION,
  on_answer: "release",
  hold_set: "2026-11-27T01:00:00Z",
};

function answer(agg: string, id: string, question: string): void {
  const question_sha256 = createHash("sha256").update(question).digest("hex");
  const landed = { v: 1, received_ms: 1, record: { id: "w-1", question_sha256 } };
  writeFileSync(join(agg, "answers", `${id}.json`), JSON.stringify(landed));
}

describe("the work on it", () => {
  const itemsOf = (store: StateStore) => reading(LINUX, store).machine.resources.work;

  it("is each task by its id, with its topic, its group and since when", () => {
    const { store, clock } = newStore();
    const states = ["working", "paused", "blocked", "failed", "done"] as const;
    store.writeTasks(new Map(states.map((state) => [`t-${state}`, task(state)])));
    store.appendTag("t-working", "billing", "2026-11-27T01:00:00Z");
    for (const state of states) {
      clock.now += 10;
      store.appendLedger({ event: "task.status", task: `t-${state}`, state, text: "x" });
    }
    const at = NOW - 1000;
    expect(itemsOf(store)).toEqual({
      count: 5,
      items: [
        { name: "t-working", topic: "billing", status: "running", since: at + 10 },
        { name: "t-paused", status: "waiting", since: at + 20 },
        { name: "t-blocked", status: "stuck", since: at + 30 },
        { name: "t-failed", status: "stuck", since: at + 40 },
        { name: "t-done", status: "finished", since: at + 50 },
      ],
    });
  });

  it("leaves out an ended task whose worktree is gone, and what is only queued", () => {
    const { store } = newStore();
    const ended: TaskEntry = { kind: "ship", state: "done" };
    store.writeTasks(
      new Map([
        ["done", ended],
        ["failed", { ...ended, state: "failed" }],
        ["paused", { ...ended, state: "paused" }],
      ]),
    );
    const next = {
      id: "next",
      kind: "ship",
      title: "Next",
      topic_hint: "a",
      repo: "r",
      prompt: "p",
    };
    store.writeQueued([next], new Map());
    expect(itemsOf(store)).toEqual({ count: 1, items: [{ name: "paused", status: "waiting" }] });
  });

  it("waits for the user while a hold is open and its question has no answer yet", () => {
    const { store, agg } = newStore();
    store.writeTasks(
      new Map([
        ["asks", task("blocked")],
        ["asks-and-runs", task("working")],
        ["answered", task("blocked")],
        ["answered-before", task("blocked")],
        ["closed", task("blocked")],
      ]),
    );
    store.writeHolds(
      new Map([
        ["asks", openHold],
        ["asks-and-runs", openHold],
        ["answered", openHold],
        ["answered-before", openHold],
        ["closed", { ...openHold, state: "closed" }],
      ]),
    );
    answer(agg, "answered", QUESTION);
    answer(agg, "answered-before", "An earlier question");
    const since = Date.parse(openHold.hold_set) / 1000;
    expect(itemsOf(store).items).toEqual([
      { name: "asks", status: "needs_you", since },
      { name: "asks-and-runs", status: "needs_you", since, also_running: true },
      { name: "answered", status: "stuck" },
      { name: "answered-before", status: "needs_you", since },
      { name: "closed", status: "stuck" },
    ]);
  });

  it("gives no time it does not know", () => {
    const { store } = newStore();
    store.writeTasks(
      new Map([
        ["moved-on", task("working")],
        ["no-line", task("paused")],
        ["bad-hold", task("blocked")],
        ["odd", task("resting" as TaskEntry["state"])],
      ]),
    );
    store.writeHolds(new Map([["bad-hold", { ...openHold, hold_set: "yesterday" }]]));
    store.appendLedger({ event: "task.status", task: "moved-on", state: "paused", text: "x" });
    expect(itemsOf(store).items).toEqual([
      { name: "moved-on", status: "running" },
      { name: "no-line", status: "waiting" },
      { name: "bad-hold", status: "needs_you" },
      { name: "odd" },
    ]);
  });

  it("reads past a ledger line that is not whole", () => {
    const { store, agg, clock } = newStore();
    store.writeTasks(new Map([["t", task("working")]]));
    writeFileSync(join(agg, "ledger.jsonl"), '{"v":1,"event":"task.status","task":"t\n');
    store.appendLedger({ event: "task.status", task: "t", state: "working", text: "x" });
    store.appendLedger({ event: "task.pr_ready", task: "t", pr: "https://example.invalid/1" });
    expect(itemsOf(store).items).toEqual([{ name: "t", status: "running", since: clock.now }]);
  });

  it("lists the newest 128, and counts them all", () => {
    const { store } = newStore();
    const ids = Array.from({ length: MAX_WORK_ITEMS + 1 }, (_, index) => `t-${index}`);
    store.writeTasks(new Map(ids.map((id) => [id, task("paused")])));
    const work = itemsOf(store);
    expect(work.count).toBe(129);
    expect(work.items.map((item) => item.name)).toEqual(ids.slice(1));
  });
});

describe("machineReporter", () => {
  const savedIn = (agg: string): unknown =>
    JSON.parse(readFileSync(join(agg, "machine.json"), "utf8"));

  it("writes agg/machine.json anew each time, and says each problem once", () => {
    const { store, agg } = newStore();
    const logs: string[] = [];
    let now = NOW;
    const broken: MachineSystem = { ...LINUX, threads: () => 0 };
    const report = machineReporter(
      store,
      broken,
      () => now,
      (line) => logs.push(line),
    );
    report();
    expect(savedIn(agg)).toMatchObject({ v: 1, machines: { v: 1, generated_epoch: NOW } });
    now += 60;
    report();
    expect(savedIn(agg)).toMatchObject({ machines: { machines: [{ measured_epoch: NOW + 60 }] } });
    expect(logs).toEqual(["the machine: the thread count could not be read: it gave 0"]);
  });

  it("does not throw when it cannot write or read the state, and says so once", () => {
    const { store, agg } = newStore();
    const logs: string[] = [];
    const report = machineReporter(
      store,
      LINUX,
      () => NOW,
      (line) => logs.push(line),
    );
    // A directory in the file's place: the rename over it fails, whoever runs the test.
    mkdirSync(join(agg, "machine.json"));
    report();
    report();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^the machine: its reading was not written: E[A-Z]+$/);
    expect(readdirSync(agg).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
    writeFileSync(join(agg, "tasks.json"), "{");
    report();
    expect(logs).toHaveLength(2);
    expect(logs[1]).toContain("tasks.json: is not valid JSON");
  });
});

describe("thisMachine", () => {
  it("reads the machine the test runs on", () => {
    const dir = join(sandbox, "disk");
    mkdirSync(dir);
    chmodSync(dir, 0o700);
    const { machine, said } = reading(thisMachine(dir));
    const { load1, threads, memory, disks } = machine.resources;
    expect(said).toEqual([]);
    expect(load1).toBeGreaterThanOrEqual(0);
    expect(threads).toBeGreaterThan(0);
    expect(memory.linux.total_gb).toBeGreaterThan(0);
    expect(disks[0]?.total_gb).toBeGreaterThan(0);
    expect(disks[0]?.free_gb).toBeLessThanOrEqual(disks[0]?.total_gb ?? 0);
  });
});
