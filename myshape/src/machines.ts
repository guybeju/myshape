// The machines the aggregator reads (machines.markdown, contracts section
// 4.2): each machine's load, memory, disks, work and phones, from the main
// home's report. They are parsed and checked once, where the report enters
// the service, and shaped here for the 機器 tab: one scale for the whole
// fleet, the power figure, and the work the board itself reads placed on the
// card of the machine its home is on. The board only shows them: nothing it
// decides, orders or sends reads them. Whether a reading is current depends on
// the page's clock and when the page opened, so the page judges that
// (page/machines.ts).
import { isRecord } from "./files.js";
import { oneLine } from "./topics.js";

export const MACHINES_VERSION = 1;
export const MAX_MACHINES = 16;
export const MAX_DISKS = 16;
export const MAX_WORK_ITEMS = 128;
export const MAX_PHONES = 32;
export const MAX_CLAIMS = 8;
export const MAX_HOMES = 64;
export const ID_MAX = 128;
export const LABEL_MAX = 80;
export const NOTE_MAX = 300;
export const FIELD_MAX = 80;
/** The largest number a resource figure may be. */
export const VALUE_MAX = 1e9;
/** How old a machine's reading may be before it reads as unreachable, in seconds. */
export const STALE_AFTER_S = { min: 30, max: 3600, fallback: 180 } as const;
/** How old a speed score may be before it reads as stale: a week, plus a day. */
export const SCORE_STALE_S = 8 * 24 * 3600;
/** The power figure of the strongest machine. */
export const POWER_TOP = 100;
const ID = /^[A-Za-z0-9_][A-Za-z0-9._:-]*$/;

export const MACHINE_STATES = ["ok", "unreachable"] as const;
export type MachineState = (typeof MACHINE_STATES)[number];
export const PHONE_STATES = ["ok", "fault"] as const;
export type PhonesState = (typeof PHONE_STATES)[number];

export interface Memory {
  avail_gb: number | null;
  total_gb: number | null;
}

export interface Disk {
  label: string;
  free_gb: number | null;
  total_gb: number | null;
}

export interface WorkItem {
  home: string;
  task: string;
}

export interface Score {
  single: number;
  multi: number;
  threads: number | null;
  measured_epoch: number | null;
}

export interface Phone {
  serial: string;
  state: string;
  source: string;
  claimed_by: WorkItem[];
}

export interface Phones {
  state: PhonesState;
  note: string;
  measured_epoch: number | null;
  devices: Phone[];
}

export interface Machine {
  id: string;
  label: string;
  state: MachineState;
  /** The aggregator's plain words on why it is unreachable and what to do; "" for none. */
  note: string;
  measured_epoch: number | null;
  wsl: boolean | null;
  homes: string[];
  load1: number | null;
  threads: number | null;
  fleet_threads: number | null;
  linux: Memory | null;
  windows: Memory | null;
  disks: Disk[];
  /** How many pieces of work run on the machine in all, or null when not known. */
  work_count: number | null;
  work: WorkItem[];
  score: Score | null;
  /** Null when the machine has no phone list at all. */
  phones: Phones | null;
}

export interface Dropped {
  /** The machine's id, or its place in the list when it has no usable id. */
  which: string;
  why: string;
}

/** The main report's machines block: none, unusable as a whole, or the machines that passed. */
export type Machines =
  | { kind: "none" }
  | { kind: "unreadable"; reason: string }
  | {
      kind: "ok";
      stale_after_s: number;
      generated_epoch: number | null;
      note: string;
      machines: Machine[];
      dropped: Dropped[];
    };

export const NO_MACHINES: Machines = { kind: "none" };

/** Why one machine is left out; thrown inside its parse and caught by the list. */
class Bad extends Error {}

function need(ok: boolean, why: string): void {
  if (!ok) throw new Bad(why);
}

function isNumber(value: unknown): value is number {
  return Number.isFinite(value);
}

function idOf(value: unknown, name: string): string {
  need(
    typeof value === "string" && value.length <= ID_MAX && ID.test(value),
    `${name} 不是合格的 id`,
  );
  return value as string;
}

function textOf(value: unknown, name: string, max: number, mayBeEmpty: boolean): string {
  if (mayBeEmpty && (value === undefined || value === "")) return "";
  const line = typeof value === "string" ? oneLine(value, max) : null;
  need(line !== null, `${name} 不是 1 到 ${max} 字的一行字`);
  return line as string;
}

/** A figure that may be missing or null; otherwise a number from 0 to VALUE_MAX. */
function figureOf(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null;
  need(isNumber(value) && value >= 0 && value <= VALUE_MAX, `${name} 不是 0 以上的數字`);
  return value as number;
}

function epochOf(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null;
  need(isNumber(value) && value >= 0, `${name} 不是 epoch 秒`);
  return value as number;
}

function objectOf(value: unknown, name: string): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  need(isRecord(value), `${name} 不是物件`);
  return value as Record<string, unknown>;
}

function listOf(value: unknown, name: string, max: number): unknown[] {
  if (value === undefined || value === null) return [];
  need(Array.isArray(value), `${name} 不是清單`);
  const list = value as unknown[];
  need(list.length <= max, `${name} 超過 ${max} 筆`);
  return list;
}

function wordOf<T extends string>(
  value: unknown,
  name: string,
  words: readonly T[],
  fallback: T,
): T {
  if (value === undefined) return fallback;
  const found = words.find((word) => word === value);
  need(found !== undefined, `${name} 不是 ${words.join("、")} 其中之一`);
  return found as T;
}

function memoryOf(value: unknown, name: string): Memory | null {
  const raw = objectOf(value, name);
  if (raw === null) return null;
  return {
    avail_gb: figureOf(raw["avail_gb"], `${name}.avail_gb`),
    total_gb: figureOf(raw["total_gb"], `${name}.total_gb`),
  };
}

function diskOf(value: unknown, index: number): Disk {
  const raw = objectOf(value, `disks[${index}]`);
  need(raw !== null, `disks[${index}] 不是物件`);
  const disk = raw as Record<string, unknown>;
  return {
    label: textOf(disk["label"], `disks[${index}].label`, FIELD_MAX, false),
    free_gb: figureOf(disk["free_gb"], `disks[${index}].free_gb`),
    total_gb: figureOf(disk["total_gb"], `disks[${index}].total_gb`),
  };
}

function workItemOf(value: unknown, name: string): WorkItem {
  const raw = objectOf(value, name);
  need(raw !== null, `${name} 不是物件`);
  const item = raw as Record<string, unknown>;
  return { home: idOf(item["home"], `${name}.home`), task: idOf(item["task"], `${name}.task`) };
}

/** A speed score, or null when there is none yet: missing, or a multi of null or 0. */
function scoreOf(value: unknown): Score | null {
  const raw = objectOf(value, "cpu.score");
  if (raw === null) return null;
  const single = figureOf(raw["single"], "cpu.score.single");
  const multi = figureOf(raw["multi"], "cpu.score.multi");
  if (multi === null || multi === 0) return null;
  return {
    single: single ?? 0,
    multi,
    threads: figureOf(raw["threads"], "cpu.score.threads"),
    measured_epoch: epochOf(raw["measured_epoch"], "cpu.score.measured_epoch"),
  };
}

function phoneOf(value: unknown, index: number): Phone {
  const name = `phones.devices[${index}]`;
  const raw = objectOf(value, name);
  need(raw !== null, `${name} 不是物件`);
  const phone = raw as Record<string, unknown>;
  return {
    serial: idOf(phone["serial"], `${name}.serial`),
    state: textOf(phone["state"], `${name}.state`, FIELD_MAX, true),
    source: textOf(phone["source"], `${name}.source`, FIELD_MAX, true),
    claimed_by: listOf(phone["claimed_by"], `${name}.claimed_by`, MAX_CLAIMS).map((claim, at) =>
      workItemOf(claim, `${name}.claimed_by[${at}]`),
    ),
  };
}

function phonesOf(value: unknown): Phones | null {
  const raw = objectOf(value, "phones");
  if (raw === null) return null;
  return {
    state: wordOf(raw["state"], "phones.state", PHONE_STATES, "ok"),
    note: textOf(raw["note"], "phones.note", NOTE_MAX, true),
    measured_epoch: epochOf(raw["measured_epoch"], "phones.measured_epoch"),
    devices: listOf(raw["devices"], "phones.devices", MAX_PHONES).map(phoneOf),
  };
}

function parseMachine(raw: Record<string, unknown>): Machine {
  const resources = objectOf(raw["resources"], "resources") ?? {};
  const memory = objectOf(resources["memory"], "resources.memory") ?? {};
  const work = objectOf(resources["work"], "resources.work") ?? {};
  const cpu = objectOf(raw["cpu"], "cpu") ?? {};
  const wsl = raw["wsl"];
  need(wsl === undefined || wsl === null || typeof wsl === "boolean", "wsl 不是是非");
  return {
    id: idOf(raw["id"], "id"),
    label: textOf(raw["label"], "label", LABEL_MAX, false),
    state: wordOf(raw["state"], "state", MACHINE_STATES, "ok"),
    note: textOf(raw["note"], "note", NOTE_MAX, true),
    measured_epoch: epochOf(raw["measured_epoch"], "measured_epoch"),
    wsl: typeof wsl === "boolean" ? wsl : null,
    homes: listOf(raw["homes"], "homes", MAX_HOMES).map((home, at) => idOf(home, `homes[${at}]`)),
    load1: figureOf(resources["load1"], "resources.load1"),
    threads: figureOf(resources["threads"], "resources.threads"),
    fleet_threads: figureOf(resources["fleet_threads"], "resources.fleet_threads"),
    linux: memoryOf(memory["linux"], "resources.memory.linux"),
    windows: memoryOf(memory["windows"], "resources.memory.windows"),
    disks: listOf(resources["disks"], "resources.disks", MAX_DISKS).map(diskOf),
    work_count: figureOf(work["count"], "resources.work.count"),
    work: listOf(work["items"], "resources.work.items", MAX_WORK_ITEMS).map((item, at) =>
      workItemOf(item, `resources.work.items[${at}]`),
    ),
    score: scoreOf(cpu["score"]),
    phones: phonesOf(raw["phones"]),
  };
}

function clampSeconds(value: number): number {
  return Math.min(STALE_AFTER_S.max, Math.max(STALE_AFTER_S.min, value));
}

/**
 * A report's `machines` value, checked. A missing block (or null) is none; one
 * that is not an object or names another version is unreadable as a whole.
 * A machine with any bad field is left out alone, as are one past
 * MAX_MACHINES and a repeated id; fields the board does not know are ignored.
 */
export function parseMachines(raw: unknown): Machines {
  if (raw === undefined || raw === null) return NO_MACHINES;
  if (!isRecord(raw)) return { kind: "unreadable", reason: "machines 不是物件" };
  const version = raw["v"];
  if (version !== MACHINES_VERSION) {
    const word = isNumber(version) ? String(version) : "不是數字";
    return { kind: "unreadable", reason: `格式版本是 ${word}，看板只認得 ${MACHINES_VERSION}` };
  }
  return { kind: "ok", ...blockFields(raw), ...machineList(raw["machines"]) };
}

/** The block's own fields, each falling back on its own when unusable. */
function blockFields(raw: Record<string, unknown>): {
  stale_after_s: number;
  generated_epoch: number | null;
  note: string;
} {
  const limit = raw["stale_after_s"];
  const generated = raw["generated_epoch"];
  const note = raw["note"];
  return {
    stale_after_s: isNumber(limit) ? clampSeconds(limit) : STALE_AFTER_S.fallback,
    generated_epoch: isNumber(generated) && generated >= 0 ? generated : null,
    note: typeof note === "string" ? (oneLine(note, NOTE_MAX) ?? "") : "",
  };
}

/** How a list entry is named when it is left out: its id, else its place. */
function entryName(entry: unknown, index: number): string {
  return isRecord(entry) && typeof entry["id"] === "string"
    ? entry["id"].slice(0, ID_MAX)
    : `第 ${index + 1} 台`;
}

/** One list entry: the machine, or why it is left out. */
function parseEntry(entry: unknown, index: number, kept: Machine[]): Machine | string {
  if (index >= MAX_MACHINES) return `超過 ${MAX_MACHINES} 台`;
  if (!isRecord(entry)) return "不是物件";
  try {
    const machine = parseMachine(entry);
    return kept.some((other) => other.id === machine.id) ? "id 重複" : machine;
  } catch (error) {
    if (!(error instanceof Bad)) throw error;
    return error.message;
  }
}

function machineList(raw: unknown): { machines: Machine[]; dropped: Dropped[] } {
  const machines: Machine[] = [];
  const dropped: Dropped[] = [];
  if (raw !== undefined && !Array.isArray(raw))
    dropped.push({ which: "machines", why: "不是清單" });
  const list = Array.isArray(raw) ? (raw as unknown[]) : [];
  list.forEach((entry, index) => {
    const parsed = parseEntry(entry, index, machines);
    if (typeof parsed === "string") dropped.push({ which: entryName(entry, index), why: parsed });
    else machines.push(parsed);
  });
  return { machines, dropped };
}

/** A bar on the fleet's one scale: the grey base, and the used part of it, both 0 to 1. */
export interface Bar {
  base: number;
  used: number;
}

/** One piece of running work on a card: the board's own, with its topic, or only a name. */
export interface WorkLine {
  home: string;
  task: string;
  /** The topic it is filed under; null for one the board does not read or has not placed. */
  topic: string | null;
  /** True when the board reads that home, so the line comes from the board's own records. */
  read: boolean;
}

export interface DiskView extends Disk {
  bar: Bar | null;
}

export interface MachineView extends Omit<Machine, "disks"> {
  /** The threads the fleet may use: fleet_threads, else threads. */
  usable_threads: number | null;
  /** Power against the strongest scored machine (POWER_TOP), or null without a score. */
  power: number | null;
  /** About how much of that power is idle now, or null. */
  power_free: number | null;
  cpu_bar: Bar | null;
  /** True when the CPU bar shows this machine's own percentage, not the fleet scale. */
  cpu_own_scale: boolean;
  memory_bar: Bar | null;
  disks: DiskView[];
  work_lines: WorkLine[];
}

export interface MachinesView {
  /** Why the block could not be used, or why there is none; null when it could. */
  problem: string | null;
  note: string;
  stale_after_s: number;
  dropped: Dropped[];
  machines: MachineView[];
}

/** The board's own work for a card: the home, the task and its topic. */
export interface BoardWork {
  home: string;
  task: string;
  topic: string | null;
}

function fraction(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(1, Math.max(0, part / whole));
}

/** The largest known figure, or 0 when none is known. */
function largest(values: (number | null)[]): number {
  return Math.max(0, ...values.filter((value): value is number => value !== null));
}

function loadShare(machine: Machine, threads: number | null): number | null {
  if (machine.load1 === null || threads === null || threads <= 0) return null;
  return Math.min(1, machine.load1 / threads);
}

function workLines(machine: Machine, readHomes: Set<string>, boardWork: BoardWork[]): WorkLine[] {
  const own = boardWork
    .filter((work) => machine.homes.includes(work.home))
    .map((work) => ({ ...work, read: true }));
  const others = machine.work
    .filter((item) => !readHomes.has(item.home))
    .map((item) => ({ ...item, topic: null, read: false }));
  return [...own, ...others];
}

/**
 * The 機器 tab's machines in the aggregator's order. The CPU, memory and disk
 * bars share one scale per kind across the fleet: the base is this machine's
 * total over the largest, and the used part is its share in use. Without a
 * speed score on this machine the CPU bar is its own percentage. The work the
 * board reads is placed on the card whose homes list its home; work of a home
 * the board does not read is listed by name.
 */
export function machinesView(
  machines: Machines,
  readHomes: string[],
  boardWork: BoardWork[],
): MachinesView {
  if (machines.kind !== "ok") {
    const problem =
      machines.kind === "none"
        ? "aggregator 沒有交機器的資料。"
        : `機器的資料不能用：${machines.reason}`;
    return { problem, note: "", stale_after_s: STALE_AFTER_S.fallback, dropped: [], machines: [] };
  }
  const list = machines.machines;
  const scale: Scale = {
    score: largest(list.map((machine) => machine.score?.multi ?? null)),
    memory: largest(list.map((machine) => machine.linux?.total_gb ?? null)),
    disk: largest(list.flatMap((machine) => machine.disks.map((disk) => disk.total_gb))),
  };
  const read = new Set(readHomes);
  return {
    problem: null,
    note: machines.note,
    stale_after_s: machines.stale_after_s,
    dropped: machines.dropped,
    machines: list.map((machine) =>
      machineView(machine, scale, workLines(machine, read, boardWork)),
    ),
  };
}

/** The largest figure of each kind across the machines, which the bars and power are measured against. */
interface Scale {
  score: number;
  memory: number;
  disk: number;
}

/**
 * A bar for `total` against the largest of its kind, `top`, with `free` of it
 * unused; null when a figure is unknown. A known total is never above the top.
 */
function barOf(free: number | null, total: number | null, top: number): Bar | null {
  if (free === null || total === null) return null;
  return { base: fraction(total, top), used: fraction(total - free, total) };
}

/** The machine's score over the strongest one's, 0 to 1, or null without a score. */
function strengthOf(machine: Machine, scale: Scale): number | null {
  if (machine.score === null) return null;
  return fraction(machine.score.multi, scale.score);
}

/** About how much of `power` is idle at `share` of the threads in use. */
function idlePower(power: number | null, share: number | null): number | null {
  return power === null || share === null ? null : Math.round(power * (1 - share));
}

function machineView(machine: Machine, scale: Scale, lines: WorkLine[]): MachineView {
  const threads = machine.fleet_threads ?? machine.threads;
  const share = loadShare(machine, threads);
  const strength = strengthOf(machine, scale);
  const power = strength === null ? null : Math.round(strength * POWER_TOP);
  const memory = machine.linux ?? { avail_gb: null, total_gb: null };
  return {
    ...machine,
    usable_threads: threads,
    power,
    power_free: idlePower(power, share),
    cpu_bar: share === null ? null : { base: strength ?? 1, used: share },
    cpu_own_scale: strength === null,
    memory_bar: barOf(memory.avail_gb, memory.total_gb, scale.memory),
    disks: machine.disks.map((disk) => ({
      ...disk,
      bar: barOf(disk.free_gb, disk.total_gb, scale.disk),
    })),
    work_lines: lines,
  };
}
