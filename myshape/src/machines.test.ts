import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ID_MAX,
  MAX_DISKS,
  MAX_MACHINES,
  MAX_USED_BY,
  MAX_WORK_ITEMS,
  NAME_MAX,
  NO_MACHINES,
  STALE_AFTER_S,
  VALUE_MAX,
  WORK_STATUSES,
  machinesView,
  parseMachines,
} from "./machines.js";
import type { Machines, WorkItem } from "./machines.js";
import { withDeclared } from "./machine-scores.js";

const NOW_S = 1_795_400_420;
const FIXTURE = new URL("../test/contract/machines.json", import.meta.url);

/** One machine as the aggregator sends it, with `change` merged over it. */
function machine(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "PC-1",
    label: "本 PC",
    measured_epoch: 1000,
    wsl: true,
    resources: {
      load1: 4,
      threads: 8,
      usable_threads: 8,
      memory: { linux: { avail_gb: 4, total_gb: 16 } },
      disks: [{ label: "home", free_gb: 100, total_gb: 400 }],
      work: {
        count: 2,
        items: [{ name: "run-a", topic: "t1" }, { name: "run-b" }],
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

/** A parsed piece of work that says nothing but its name, changed by `change`. */
function item(name: string, change: Partial<WorkItem> = {}): WorkItem {
  return { name, topic: null, status: "unknown", since: null, also_running: false, ...change };
}

describe("parseMachines", () => {
  it("reads the contract fixture's block with nothing dropped", () => {
    const parsed = ok(parseMachines(JSON.parse(fs.readFileSync(FIXTURE, "utf8"))));
    expect(parsed.dropped).toEqual([]);
    expect(parsed.machines.map((entry) => [entry.id, entry.label])).toEqual([
      ["MACHINE-A", "本 PC"],
    ]);
    expect(parsed.machines[0]?.work).toEqual([
      item("run-a", { topic: "build", status: "running", since: 1795400420 }),
      item("review-b", { status: "needs_you", since: 1795397000, also_running: true }),
      item("nightly-check"),
    ]);
    expect(parsed.machines[0]?.phones?.devices[0]?.used_by).toEqual(["run-a"]);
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
      { which: "第 1 台", why: "id 不是合格的 id" },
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
    const items = (count: number, name = "w") => Array.from({ length: count }, () => ({ name }));
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "A".repeat(ID_MAX) }),
          machine({ id: "A".repeat(ID_MAX + 1) }),
          machine({
            id: "EDGE",
            measured_epoch: 0,
            resources: {
              disks: disks(MAX_DISKS),
              work: { items: items(MAX_WORK_ITEMS, "n".repeat(NAME_MAX)) },
            },
          }),
          machine({ id: "BIG", resources: { load1: VALUE_MAX + 1 } }),
          machine({ id: "DISKS", resources: { disks: disks(MAX_DISKS + 1) } }),
          machine({ id: "WORK", resources: { work: { items: items(MAX_WORK_ITEMS + 1) } } }),
          machine({
            id: "NAME",
            resources: { work: { items: items(1, "n".repeat(NAME_MAX + 1)) } },
          }),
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
    expect(parsed.machines[1]?.work).toHaveLength(MAX_WORK_ITEMS);
    expect(parsed.dropped).toEqual([
      { which: "第 2 台", why: "id 不是合格的 id" },
      { which: "BIG", why: "resources.load1 不是 0 以上的數字" },
      { which: "DISKS", why: `resources.disks 超過 ${MAX_DISKS} 筆` },
      { which: "WORK", why: `resources.work.items 超過 ${MAX_WORK_ITEMS} 筆` },
      { which: "NAME", why: `resources.work.items[0].name 不是 1 到 ${NAME_MAX} 字的一行字` },
      { which: "EPOCH", why: "measured_epoch 不是 epoch 秒" },
      { which: "WORD", why: "measured_epoch 不是 epoch 秒" },
      { which: "LABEL", why: "disks[0].label 不是 1 到 80 字的一行字" },
      { which: "第 11 台", why: "id 不是合格的 id" },
    ]);
  });

  it("names a dropped machine by its id only when the id is usable, else by its place", () => {
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "PC-1\n第二行", label: "" }),
          machine({ id: "PC-\u202e2", label: "" }),
          machine({ id: "A".repeat(ID_MAX + 1), label: "" }),
          machine({ id: "PC-4", label: "" }),
          machine({ id: 7, label: "" }),
        ]),
      ),
    );
    expect(parsed.machines).toEqual([]);
    expect(parsed.dropped.map((drop) => drop.which)).toEqual([
      "第 1 台",
      "第 2 台",
      "第 3 台",
      "PC-4",
      "第 5 台",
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
    expect(ok(parseMachines(block([], { stale_after_s: "x" }))).stale_after_s).toBe(120);
    expect(ok(parseMachines(block([], { stale_after_s: 30 }))).stale_after_s).toBe(30);
    expect(ok(parseMachines(block([], { stale_after_s: 3600 }))).stale_after_s).toBe(3600);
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

  it("keeps a missing single-core score unknown when the machine has a total", () => {
    const parsed = ok(parseMachines(block([machine({ cpu: { score: { multi: 2000 } } })])));
    expect(parsed.machines[0]?.score).toEqual({
      single: null,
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
      devices: [{ serial: "SER-9", state: "", source: "", used_by: [] }],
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
          used_by: ["run-a"],
        },
      ],
    };
    const parsed = ok(parseMachines(block([machine({ phones })])));
    expect(parsed.machines[0]?.phones).toEqual(phones);
  });

  it("drops a machine whose phone is used by a bad name or too many", () => {
    const phone = (used_by: unknown) => ({ devices: [{ serial: "S", used_by }] });
    const names = (count: number) => Array.from({ length: count }, (_, at) => `w${at}`);
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "MOST", phones: phone(names(MAX_USED_BY)) }),
          machine({ id: "MANY", phones: phone(names(MAX_USED_BY + 1)) }),
          machine({ id: "EMPTY", phones: phone([""]) }),
          machine({ id: "OBJECT", phones: phone([{ name: "w" }]) }),
        ]),
      ),
    );
    expect(parsed.machines.map((entry) => entry.id)).toEqual(["MOST"]);
    expect(parsed.dropped).toEqual([
      { which: "MANY", why: `phones.devices[0].used_by 超過 ${MAX_USED_BY} 筆` },
      { which: "EMPTY", why: `phones.devices[0].used_by[0] 不是 1 到 ${NAME_MAX} 字的一行字` },
      { which: "OBJECT", why: `phones.devices[0].used_by[0] 不是 1 到 ${NAME_MAX} 字的一行字` },
    ]);
  });

  it("keeps a work item's topic only when it is a usable topic id", () => {
    const items = [
      { name: "a", topic: "build" },
      { name: "b" },
      { name: "c", topic: null },
      { name: "d", topic: "not an id" },
      { name: "e", topic: 7 },
      { name: "f", topic: "constructor" },
    ];
    const parsed = ok(parseMachines(block([machine({ resources: { work: { items } } })])));
    expect(parsed.dropped).toEqual([]);
    expect(parsed.machines[0]?.work).toEqual([
      item("a", { topic: "build" }),
      item("b"),
      item("c"),
      item("d"),
      item("e"),
      item("f"),
    ]);
  });

  /** The work of a machine whose items are `items`, with nothing dropped. */
  const workOf = (items: unknown[]): WorkItem[] | undefined => {
    const parsed = ok(parseMachines(block([machine({ resources: { work: { items } } })])));
    expect(parsed.dropped).toEqual([]);
    return parsed.machines[0]?.work;
  };

  it("reads each of the seven status words, and any other as unknown, keeping the item", () => {
    const words = ["running", "needs_you", "stuck", "waiting", "idle", "finished", "unknown"];
    expect(WORK_STATUSES).toEqual(words);
    expect(workOf(words.map((status) => ({ name: "a", status })))?.map((x) => x.status)).toEqual(
      words,
    );
    const others = ["Running", "", "在跑", "constructor", 1, null, ["running"], undefined];
    expect(workOf(others.map((status) => ({ name: "a", status })))).toEqual(
      others.map(() => item("a")),
    );
  });

  it("reads the time of the last change, and none from anything but an epoch second", () => {
    const times = [NOW_S, 0, 12.5, -1, "1795400420", null, undefined, {}, Number.POSITIVE_INFINITY];
    expect(workOf(times.map((since) => ({ name: "a", since })))?.map((x) => x.since)).toEqual([
      NOW_S,
      0,
      12.5,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("reads 也在跑 only as true, and only on work that waits for the captain", () => {
    const marks = [true, false, "true", 1, null, undefined];
    const marked = (status: string) =>
      workOf(marks.map((also_running) => ({ name: "a", status, also_running })))?.map(
        (x) => x.also_running,
      );
    expect(marked("needs_you")).toEqual([true, false, false, false, false, false]);
    for (const status of WORK_STATUSES.filter((word) => word !== "needs_you"))
      expect(marked(status)).toEqual(marks.map(() => false));
  });

  it("drops a machine with a work item that is not an object or has no name", () => {
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "TEXT", resources: { work: { items: ["run-a"] } } }),
          machine({ id: "NONAME", resources: { work: { items: [{ topic: "build" }] } } }),
        ]),
      ),
    );
    expect(parsed.machines).toEqual([]);
    expect(parsed.dropped).toEqual([
      { which: "TEXT", why: "resources.work.items[0] 不是物件" },
      { which: "NONAME", why: `resources.work.items[0].name 不是 1 到 ${NAME_MAX} 字的一行字` },
    ]);
  });

  it("reads a section that is null as empty, and drops a machine whose section is not an object", () => {
    const parsed = ok(
      parseMachines(
        block([
          machine({ id: "NULLS", resources: null, cpu: null, phones: null }),
          machine({ id: "INNER", resources: { memory: null, work: null } }),
          machine({ id: "RES", resources: [] }),
          machine({ id: "CPU", cpu: 1 }),
          machine({ id: "MEM", resources: { memory: "x" } }),
          machine({ id: "WORK", resources: { work: [] } }),
          machine({ id: "DISK", resources: { disks: [null] } }),
        ]),
      ),
    );
    expect(parsed.machines.map((entry) => entry.id)).toEqual(["NULLS", "INNER"]);
    expect(parsed.machines[0]).toMatchObject({ load1: null, score: null, phones: null, work: [] });
    expect(parsed.dropped).toEqual([
      { which: "RES", why: "resources 不是物件" },
      { which: "CPU", why: "cpu 不是物件" },
      { which: "MEM", why: "resources.memory 不是物件" },
      { which: "WORK", why: "resources.work 不是物件" },
      { which: "DISK", why: "disks[0] 不是物件" },
    ]);
  });

  it("keeps the block's note as one line, and an empty one when it is not usable", () => {
    const note = (value: unknown) => ok(parseMachines(block([], { note: value }))).note;
    expect(note("  第一次讀取  ")).toBe("第一次讀取");
    expect(note("")).toBe("");
    expect(note(7)).toBe("");
    expect(note(undefined)).toBe("");
  });
});

describe("machinesView", () => {
  const same = (topic: string): string | null => topic;
  const view = (machines: unknown[], link = same) =>
    machinesView(parseMachines(block(machines)), link);
  const EIGHT_DAYS_S = 8 * 24 * 3600;

  it("says why there are no machines, with the default limits", () => {
    expect(machinesView(NO_MACHINES, same)).toEqual({
      problem: "aggregator 沒有交機器的資料。",
      note: "",
      stale_after_s: 120,
      score_stale_after_s: EIGHT_DAYS_S,
      dropped: [],
      machines: [],
    });
    expect(machinesView(parseMachines({ v: 3 }), same).problem).toBe(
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
      machine({ resources: { load1: 2, threads: 16, usable_threads: 4 } }),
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

  it("puts measured and declared scores on one scale, an estimate by what it comes to", () => {
    const declared = { cpu: "c", source: "https://a.example/", date: "2026-12-16", threads: 16 };
    const parsed = parseMachines(
      block([
        machine({ id: "OWN", cpu: { score: { single: 1000, multi: 4000 } } }),
        machine({ id: "PART" }),
        machine({ id: "WHOLE", resources: { load1: 8, threads: 16 } }),
      ]),
    );
    // 8 of 16 threads: 1000 x 8^0.75, with 1000 at one thread and 8000 at all.
    const score = { ...declared, single: 1000, multi: 8000 };
    const [own, part, whole] = machinesView(
      withDeclared(parsed, { PART: score, WHOLE: score }),
      same,
    ).machines;
    expect([own?.power, part?.power, whole?.power]).toEqual([50, 59, 100]);
    expect(part).toMatchObject({ power_free: 30, cpu_own_scale: false, cpu_bar: { used: 0.5 } });
    expect(part?.cpu_bar?.base).toBeCloseTo(8 ** 0.75 / 8, 10);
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
      machine({ id: "F", resources: { load1: 1, threads: 8, usable_threads: 0 } }),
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

  it("lists each card's work as the aggregator gives it, linking only the topics the board holds", () => {
    const held = (topic: string) => (topic === "t1" ? "t1-now" : null);
    const work = (items: unknown[]) => ({ work: { items } });
    const [first, second] = view(
      [
        machine({
          resources: work([
            { name: "run-a", topic: "t1", status: "needs_you", since: 5, also_running: true },
            { name: "run-b", topic: "gone" },
          ]),
        }),
        machine({ id: "PC-2", resources: work([]) }),
      ],
      held,
    ).machines;
    expect(first?.work).toEqual([
      item("run-a", { topic: "t1-now", status: "needs_you", since: 5, also_running: true }),
      item("run-b"),
    ]);
    expect(second?.work).toEqual([]);
  });

  it("shows the same work on every card the aggregator puts it on, and twice when it is listed twice", () => {
    const items = [item("run-a", { topic: "t1" }), item("run-a", { topic: "t1" })];
    const [first, second] = view([
      machine({ resources: { work: { items } } }),
      machine({ id: "PC-2", resources: { work: { items: [{ name: "run-a" }] } } }),
    ]).machines;
    expect(first?.work).toEqual(items);
    expect(second?.work).toEqual([item("run-a")]);
  });

  it("keeps the dropped machines, the note and the stale limits", () => {
    const shaped = machinesView(
      parseMachines(block([{ id: "x" }], { note: "第一次讀取", stale_after_s: 300 })),
      same,
    );
    expect(shaped).toMatchObject({
      problem: null,
      note: "第一次讀取",
      stale_after_s: 300,
      score_stale_after_s: EIGHT_DAYS_S,
    });
    expect(shaped.dropped).toEqual([{ which: "x", why: "label 不是 1 到 80 字的一行字" }]);
  });
});
