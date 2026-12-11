import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ID_MAX,
  MAX_DISKS,
  MAX_HOMES,
  MAX_MACHINES,
  NO_MACHINES,
  STALE_AFTER_S,
  VALUE_MAX,
  machinesView,
  parseMachines,
} from "./machines.js";
import type { Machines } from "./machines.js";

const FIXTURE = new URL("../test/contract/report-main.json", import.meta.url);

/** One machine as the aggregator sends it, with `change` merged over it. */
function machine(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "PC-1",
    label: "本 PC",
    measured_epoch: 1000,
    wsl: true,
    homes: ["main", "sm1"],
    resources: {
      load1: 4,
      threads: 8,
      fleet_threads: 8,
      memory: { linux: { avail_gb: 4, total_gb: 16 } },
      disks: [{ label: "home", free_gb: 100, total_gb: 400 }],
      work: {
        count: 2,
        items: [
          { home: "main", task: "run-a" },
          { home: "far", task: "run-b" },
        ],
      },
    },
    ...change,
  };
}

function block(machines: unknown[], change: Record<string, unknown> = {}): Record<string, unknown> {
  return { v: 1, stale_after_s: 120, generated_epoch: 1000, machines, ...change };
}

function ok(parsed: Machines): Extract<Machines, { kind: "ok" }> {
  if (parsed.kind !== "ok") throw new Error(`expected ok, got ${parsed.kind}`);
  return parsed;
}

describe("parseMachines", () => {
  it("reads the contract fixture's block with nothing dropped", () => {
    const report = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
    const parsed = ok(parseMachines(report["machines"]));
    expect(parsed.dropped).toEqual([]);
    expect(parsed.machines.map((entry) => [entry.id, entry.label, entry.homes])).toEqual([
      ["MACHINE-A", "本 PC", ["main", "sm1"]],
    ]);
    expect(parsed.machines[0]?.phones?.devices[0]?.claimed_by).toEqual([
      { home: "main", task: "run-a" },
    ]);
  });

  it("is none when the report has no block or a null one", () => {
    expect(parseMachines(undefined)).toEqual(NO_MACHINES);
    expect(parseMachines(null)).toEqual(NO_MACHINES);
  });

  it("is unreadable as a whole when the block is not an object or names another version", () => {
    expect(parseMachines([])).toEqual({ kind: "unreadable", reason: "machines 不是物件" });
    expect(parseMachines(block([], { v: 2 }))).toEqual({
      kind: "unreadable",
      reason: "格式版本是 2，看板只認得 1",
    });
    expect(parseMachines(block([], { v: "1" }))).toMatchObject({
      reason: "格式版本是 不是數字，看板只認得 1",
    });
  });

  it("keeps a good machine's fields and fills the ones it leaves out", () => {
    const parsed = ok(parseMachines(block([machine(), { id: "BARE", label: "空" }])));
    expect(parsed.machines[0]).toMatchObject({
      state: "ok",
      note: "",
      wsl: true,
      load1: 4,
      threads: 8,
      linux: { avail_gb: 4, total_gb: 16 },
      windows: null,
      work_count: 2,
      score: null,
      phones: null,
    });
    expect(parsed.machines[1]).toMatchObject({
      state: "ok",
      measured_epoch: null,
      wsl: null,
      homes: [],
      load1: null,
      linux: null,
      disks: [],
      work_count: null,
      work: [],
    });
  });

  it("drops only the machine with a bad field and says which and why", () => {
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "bad id" }),
          machine({ id: "NEG", resources: { load1: -1 } }),
          machine({ id: "STATE", state: "gone" }),
          machine({ id: "WSL", wsl: "yes" }),
          "text",
          machine({ id: "GOOD" }),
          machine({ id: "GOOD" }),
        ]),
      ),
    );
    expect(parsed.machines.map((entry) => entry.id)).toEqual(["GOOD"]);
    expect(parsed.dropped).toEqual([
      { which: "bad id", why: "id 不是合格的 id" },
      { which: "NEG", why: "resources.load1 不是 0 以上的數字" },
      { which: "STATE", why: "state 不是 ok、unreachable 其中之一" },
      { which: "WSL", why: "wsl 不是是非" },
      { which: "第 5 台", why: "不是物件" },
      { which: "GOOD", why: "id 重複" },
    ]);
  });

  it("holds each field to its exact limits", () => {
    const disks = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        label: `d${at}`,
        free_gb: 0,
        total_gb: VALUE_MAX,
      }));
    const homes = (count: number) => Array.from({ length: count }, (_, at) => `h${at}`);
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "A".repeat(ID_MAX) }),
          machine({ id: "A".repeat(ID_MAX + 1) }),
          machine({
            id: "EDGE",
            measured_epoch: 0,
            homes: homes(MAX_HOMES),
            resources: { disks: disks(MAX_DISKS) },
          }),
          machine({ id: "BIG", resources: { load1: VALUE_MAX + 1 } }),
          machine({ id: "DISKS", resources: { disks: disks(MAX_DISKS + 1) } }),
          machine({ id: "HOMES", homes: homes(MAX_HOMES + 1) }),
          machine({ id: "EPOCH", measured_epoch: -1 }),
          machine({ id: "WORD", measured_epoch: "x" }),
          machine({ id: "LABEL", resources: { disks: [{ label: "", free_gb: 1 }] } }),
          { label: "沒有 id" },
        ]),
      ),
    );
    expect(parsed.machines.map((entry) => entry.id)).toEqual(["A".repeat(ID_MAX), "EDGE"]);
    expect(parsed.machines[1]).toMatchObject({ measured_epoch: 0, load1: null });
    expect(parsed.machines[1]?.disks).toHaveLength(MAX_DISKS);
    expect(parsed.dropped).toEqual([
      { which: "A".repeat(ID_MAX), why: "id 不是合格的 id" },
      { which: "BIG", why: "resources.load1 不是 0 以上的數字" },
      { which: "DISKS", why: `resources.disks 超過 ${MAX_DISKS} 筆` },
      { which: "HOMES", why: `homes 超過 ${MAX_HOMES} 筆` },
      { which: "EPOCH", why: "measured_epoch 不是 epoch 秒" },
      { which: "WORD", why: "measured_epoch 不是 epoch 秒" },
      { which: "LABEL", why: "disks[0].label 不是 1 到 80 字的一行字" },
      { which: "第 10 台", why: "id 不是合格的 id" },
    ]);
  });

  it("accepts a block written at epoch 0", () => {
    expect(ok(parseMachines(block([], { generated_epoch: 0 }))).generated_epoch).toBe(0);
  });

  it("drops the machines past the limit", () => {
    const many = Array.from({ length: MAX_MACHINES + 1 }, (_, at) => machine({ id: `M${at}` }));
    const parsed = ok(parseMachines(block(many)));
    expect(parsed.machines).toHaveLength(MAX_MACHINES);
    expect(parsed.dropped).toEqual([{ which: `M${MAX_MACHINES}`, why: `超過 ${MAX_MACHINES} 台` }]);
  });

  it("says when machines is not a list", () => {
    expect(ok(parseMachines(block([], { machines: "x" }))).dropped).toEqual([
      { which: "machines", why: "不是清單" },
    ]);
  });

  it("bounds the stale limit and falls back when it is not a number", () => {
    expect(ok(parseMachines(block([], { stale_after_s: 5 }))).stale_after_s).toBe(
      STALE_AFTER_S.min,
    );
    expect(ok(parseMachines(block([], { stale_after_s: 99_999 }))).stale_after_s).toBe(
      STALE_AFTER_S.max,
    );
    expect(ok(parseMachines(block([], { stale_after_s: "x" }))).stale_after_s).toBe(
      STALE_AFTER_S.fallback,
    );
    expect(ok(parseMachines(block([], { generated_epoch: -1 }))).generated_epoch).toBeNull();
  });

  it("treats a score of 0 or null as no score yet, not a bad machine", () => {
    const parsed = ok(
      parseMachines(
        block([
          machine({
            id: "ZERO",
            cpu: { score: { single: 0, multi: 0, threads: 8, measured_epoch: 0 } },
          }),
          machine({ id: "NULL", cpu: { score: { single: null, multi: null } } }),
          machine({
            id: "REAL",
            cpu: { score: { single: 500, multi: 3000, threads: 8, measured_epoch: 900 } },
          }),
        ]),
      ),
    );
    expect(parsed.dropped).toEqual([]);
    expect(parsed.machines.map((entry) => entry.score)).toEqual([
      null,
      null,
      { single: 500, multi: 3000, threads: 8, measured_epoch: 900 },
    ]);
  });

  it("counts a missing single-core score as 0 when the machine has a total", () => {
    const parsed = ok(parseMachines(block([machine({ cpu: { score: { multi: 2000 } } })])));
    expect(parsed.machines[0]?.score).toEqual({
      single: 0,
      multi: 2000,
      threads: null,
      measured_epoch: null,
    });
  });

  it("reads a phone that gives only its serial", () => {
    const parsed = ok(
      parseMachines(block([machine({ phones: { devices: [{ serial: "SER-9" }] } })])),
    );
    expect(parsed.machines[0]?.phones).toEqual({
      state: "ok",
      note: "",
      measured_epoch: null,
      devices: [{ serial: "SER-9", state: "", source: "", claimed_by: [] }],
    });
  });

  it("reads a phone list, and a fault keeps its devices", () => {
    const phones = {
      state: "fault",
      note: "手機清單 6 分鐘沒更新",
      measured_epoch: 600,
      devices: [
        {
          serial: "SER-1",
          state: "device",
          source: "usb",
          claimed_by: [{ home: "main", task: "run-a" }],
        },
      ],
    };
    const parsed = ok(parseMachines(block([machine({ phones })])));
    expect(parsed.machines[0]?.phones).toEqual(phones);
  });
});

describe("machinesView", () => {
  const view = (
    machines: unknown[],
    readHomes = ["main", "sm1"],
    work = [{ home: "main", task: "run-a", topic: "t1" }],
  ) => machinesView(parseMachines(block(machines)), readHomes, work);

  it("says why there are no machines", () => {
    expect(machinesView(NO_MACHINES, [], []).problem).toBe("aggregator 沒有交機器的資料。");
    expect(machinesView(parseMachines({ v: 3 }), [], []).problem).toBe(
      "機器的資料不能用：格式版本是 3，看板只認得 1",
    );
  });

  it("draws every kind of bar on one scale across the machines", () => {
    const big = machine({
      id: "BIG",
      resources: {
        load1: 16,
        threads: 32,
        memory: { linux: { avail_gb: 32, total_gb: 64 } },
        disks: [{ label: "home", free_gb: 800, total_gb: 1600 }],
      },
      cpu: { score: { single: 500, multi: 4000 } },
    });
    const small = machine({ id: "SMALL", cpu: { score: { single: 500, multi: 1000 } } });
    const [first, second] = view([big, small]).machines;
    expect(first).toMatchObject({
      power: 100,
      power_free: 50,
      cpu_bar: { base: 1, used: 0.5 },
      cpu_own_scale: false,
      memory_bar: { base: 1, used: 0.5 },
    });
    expect(first?.disks[0]?.bar).toEqual({ base: 1, used: 0.5 });
    expect(second).toMatchObject({
      power: 25,
      power_free: 13,
      cpu_bar: { base: 0.25, used: 0.5 },
      memory_bar: { base: 0.25, used: 0.75 },
    });
    expect(second?.disks[0]?.bar).toEqual({ base: 0.25, used: 0.75 });
  });

  it("shows a machine without a score on its own CPU scale", () => {
    const [only] = view([machine({ resources: { load1: 12, threads: 8 } })]).machines;
    expect(only).toMatchObject({
      power: null,
      power_free: null,
      cpu_own_scale: true,
      cpu_bar: { base: 1, used: 1 },
    });
  });

  it("uses the threads the work may use when the machine names them", () => {
    const [only] = view([
      machine({ resources: { load1: 2, threads: 16, fleet_threads: 4 } }),
    ]).machines;
    expect(only?.usable_threads).toBe(4);
    expect(only?.cpu_bar).toEqual({ base: 1, used: 0.5 });
  });

  it("measures one machine against itself", () => {
    const [only] = view([machine({ cpu: { score: { single: 1, multi: 2000 } } })]).machines;
    expect(only).toMatchObject({
      power: 100,
      cpu_bar: { base: 1, used: 0.5 },
      memory_bar: { base: 1, used: 0.75 },
    });
  });

  it("measures a scored machine against the strongest, and an unscored one on its own scale beside it", () => {
    const scored = machine({ id: "S", cpu: { score: { single: 1, multi: 2000 } } });
    const [, plain] = view([scored, machine({ id: "P" })]).machines;
    expect(plain).toMatchObject({
      power: null,
      cpu_own_scale: true,
      cpu_bar: { base: 1, used: 0.5 },
    });
  });

  it("has no CPU bar without a load or with no threads", () => {
    const [noLoad, noThreads, noFleet] = view([
      machine({ id: "L", resources: { threads: 8 } }),
      machine({ id: "T", resources: { load1: 1, threads: 0 } }),
      machine({ id: "F", resources: { load1: 1, threads: 8, fleet_threads: 0 } }),
    ]).machines;
    expect([noLoad?.cpu_bar, noThreads?.cpu_bar, noFleet?.cpu_bar]).toEqual([null, null, null]);
    expect(noFleet?.usable_threads).toBe(0);
  });

  it("draws an empty bar for a disk of size 0, and none when every total is 0", () => {
    const [empty] = view([
      machine({
        resources: {
          memory: { linux: { avail_gb: 0, total_gb: 0 } },
          disks: [{ label: "z", free_gb: 0, total_gb: 0 }],
        },
      }),
    ]).machines;
    expect(empty?.disks[0]?.bar).toEqual({ base: 0, used: 0 });
    expect(empty?.memory_bar).toEqual({ base: 0, used: 0 });
  });

  it("handles figures below one: a single thread and a disk under 1 GB", () => {
    const [small] = view([
      machine({
        resources: {
          load1: 0.5,
          threads: 1,
          disks: [{ label: "s", free_gb: 0.25, total_gb: 0.5 }],
        },
      }),
    ]).machines;
    expect(small?.cpu_bar).toEqual({ base: 1, used: 0.5 });
    expect(small?.disks[0]?.bar).toEqual({ base: 1, used: 0.5 });
  });

  it("has no bar for a figure it does not know", () => {
    const [only] = view([
      machine({ resources: { disks: [{ label: "d", free_gb: null, total_gb: 10 }] } }),
    ]).machines;
    expect(only).toMatchObject({ cpu_bar: null, memory_bar: null, usable_threads: null });
    expect(only?.disks[0]?.bar).toBeNull();
  });

  it("puts the board's own work on the card of its home's machine and names the rest", () => {
    const other = machine({
      id: "PC-2",
      homes: ["far2"],
      resources: { work: { count: 0, items: [] } },
    });
    const [first, second] = view([machine(), other]).machines;
    expect(first?.work_lines).toEqual([
      { home: "main", task: "run-a", topic: "t1", read: true },
      { home: "far", task: "run-b", topic: null, read: false },
    ]);
    expect(second?.work_lines).toEqual([]);
  });

  it("keeps the dropped machines, the note and the stale limit", () => {
    const shaped = machinesView(
      parseMachines(block([{ id: "x" }], { note: "第一次讀取", stale_after_s: 300 })),
      [],
      [],
    );
    expect(shaped).toMatchObject({ problem: null, note: "第一次讀取", stale_after_s: 300 });
    expect(shaped.dropped).toEqual([{ which: "x", why: "label 不是 1 到 80 字的一行字" }]);
  });
});
