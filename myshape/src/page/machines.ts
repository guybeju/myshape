// The 機器 tab: one card per machine the aggregator reads, in its order, two
// to a row on a wide screen and one on a narrow one (board.css). It only shows
// them (machines.markdown). Whether a reading is current is judged here, on
// the page's clock: the aggregator saying the machine is unreachable, or a
// reading older than its limit, is 問不到; for that long after the page opened
// an old reading is 更新中 instead, since the first fresh one is on its way.
// Times are written relative to now, so the page redraws them (board.ts).
import type {
  Bar,
  DiskView,
  MachineView,
  MachinesView,
  Phone,
  Phones,
  WorkItem,
  WorkStatus,
} from "#board/machines.js";
import { h } from "./dom.js";
import type { Child } from "./dom.js";
import { linked } from "./links.js";
import { topicLink } from "./parts.js";
import type { Actions, View } from "./state.js";

/** When this page opened, for 更新中. */
const OPENED_MS = Date.now();
const SECOND_MS = 1000;
const MINUTE_S = 60;
const HOUR_S = 60 * MINUTE_S;
const DAY_S = 24 * HOUR_S;
const PERCENT = 100;

/** How a group of work reads: its name, what its time counts (null: no time), and whether it starts folded. */
interface Group {
  label: string;
  counts: string | null;
  folded: boolean;
}

/** The groups in the order they are shown, which is the board's WORK_STATUSES. */
const GROUPS: Record<WorkStatus, Group> = {
  running: { label: "在跑", counts: "做了", folded: false },
  needs_you: { label: "等你", counts: "等了", folded: false },
  stuck: { label: "卡住", counts: "停了", folded: false },
  waiting: { label: "等背景或外部", counts: "等了", folded: false },
  idle: { label: "閒著", counts: "停了", folded: true },
  finished: { label: "做完還沒收", counts: "停了", folded: true },
  unknown: { label: "狀態不明", counts: null, folded: false },
};
/** Read from the table: the page cannot load a module from outside dist/page. */
const GROUP_ORDER = Object.keys(GROUPS) as WorkStatus[];

/** What a card's numbers are: current, on their way after the page opened, or out of reach. */
export type Reading = "ok" | "updating" | "unreachable";

/** How `machine`'s reading reads at `nowMs` on a page that opened at `openedMs`. */
export function readingOf(
  machine: MachineView,
  staleAfterS: number,
  nowMs: number,
  openedMs: number,
): Reading {
  if (machine.state === "unreachable") return "unreachable";
  if (!isOld(machine.measured_epoch, staleAfterS, nowMs)) return "ok";
  return nowMs - openedMs < staleAfterS * SECOND_MS ? "updating" : "unreachable";
}

/** True when a reading taken at `epoch` (null: never) is older than `staleAfterS` at `nowMs`. */
function isOld(epoch: number | null, staleAfterS: number, nowMs: number): boolean {
  if (epoch === null) return true;
  return nowMs - epoch * SECOND_MS > staleAfterS * SECOND_MS;
}

/** True when the tab button carries its dot: some machine is unreachable, 更新中 not counting. */
export function machinesDot(view: MachinesView, nowMs: number, openedMs: number): boolean {
  return view.machines.some(
    (machine) => readingOf(machine, view.stale_after_s, nowMs, openedMs) === "unreachable",
  );
}

/** The time since `epochSeconds` in seconds, minutes, hours or days: "12 秒", "3 分鐘". */
function spanText(epochSeconds: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor(nowMs / SECOND_MS - epochSeconds));
  if (seconds < MINUTE_S) return `${seconds} 秒`;
  if (seconds < HOUR_S) return `${Math.floor(seconds / MINUTE_S)} 分鐘`;
  if (seconds < DAY_S) return `${Math.floor(seconds / HOUR_S)} 小時`;
  return `${Math.floor(seconds / DAY_S)} 天`;
}

/** How long ago, in the largest unit: "12 秒前", "3 分鐘前". */
export function agoText(epochSeconds: number, nowMs: number): string {
  return `${spanText(epochSeconds, nowMs)}前`;
}

/** How long work has been in its group, "做了 3 分鐘"; null for a group or a time that says nothing. */
export function sinceText(status: WorkStatus, since: number | null, nowMs: number): string | null {
  const { counts } = GROUPS[status];
  return counts === null || since === null ? null : `${counts} ${spanText(since, nowMs)}`;
}

/** A figure with at most one decimal, or "?" when it is not known. */
export function figure(value: number | null): string {
  if (value === null) return "?";
  return String(Number(value.toFixed(1)));
}

/** A part of a bar `share` (0 to 1) as wide as what it is in. The page's policy blocks a `style` attribute, not this. */
function barPart(name: string, share: number, inside: Child = null): HTMLElement {
  const part = h("div", { class: name }, inside);
  part.style.width = `${(share * PERCENT).toFixed(1)}%`;
  return part;
}

function bar(value: Bar | null): Child {
  if (value === null) return null;
  const used = barPart("mbar-used", value.used);
  return h("div", { class: "mbar" }, barPart("mbar-base", value.base, used));
}

function row(label: string, text: Child, extra: Child = null): Child {
  return h(
    "div",
    { class: "mrow" },
    h("span", { class: "mlabel" }, label),
    h("span", {}, text),
    extra,
  );
}

/**
 * The power line: 算力 N（最強 = 100）· 單核 S × 可用 T 執行緒 · 空著約 M; none
 * without a score, and marked 估計 when the score is an estimate. A score older than `scoreStaleS` seconds is dimmed and says when it was measured.
 */
export function powerLine(machine: MachineView, scoreStaleS: number, nowMs: number): Child {
  if (machine.power === null || machine.score === null) return null;
  const score = machine.score;
  const measured = score.measured_epoch;
  const age =
    measured !== null && nowMs / SECOND_MS - measured > scoreStaleS
      ? `，測速是 ${agoText(measured, nowMs)}量的`
      : null;
  const parts = [
    `算力 ${machine.power}（${score.published?.estimated === true ? "估計，" : ""}最強 = 100）`,
    `單核 ${figure(score.single)} × 可用 ${figure(machine.usable_threads)} 執行緒`,
    machine.power_free === null ? null : `空著約 ${machine.power_free}`,
  ].filter((part): part is string => part !== null);
  return h("div", { class: age === null ? "mpower" : "mpower dim" }, parts.join(" · "), age);
}

/**
 * Where a declared score comes from: a published number, not a measurement of
 * this machine, and beside it the estimate when the machine has fewer threads
 * than the chip. None for a measured score or no score.
 */
export function publishedLine(machine: MachineView): Child {
  const score = machine.score;
  if (score?.published === undefined) return null;
  const { cpu, single, multi, threads, date, source, estimated } = score.published;
  const estimate = estimated
    ? `；這台 ${figure(machine.threads)} 執行緒，全部核心估計約 ${Math.round(score.multi)}`
    : "";
  return h(
    "div",
    { class: "note mscore" },
    `公布的跑分，不是這台量的：${cpu}，單核 ${figure(single)}、全部核心 ${figure(multi)}` +
      `（晶片 ${threads} 執行緒）${estimate}。${date} 查，來源 `,
    linked(source),
  );
}

/** "，每執行緒 L" when the load and a positive thread count are known; else nothing. */
function perThread(load1: number | null, threads: number | null): string {
  if (load1 === null || threads === null || threads <= 0) return "";
  return `，每執行緒 ${(load1 / threads).toFixed(2)}`;
}

function cpuPart(machine: MachineView): Child {
  if (machine.load1 === null && machine.usable_threads === null) return null;
  const per = perThread(machine.load1, machine.usable_threads);
  return [
    row(
      "CPU",
      `負載 ${figure(machine.load1)} / ${figure(machine.usable_threads)} 執行緒${per}`,
      machine.cpu_own_scale ? h("span", { class: "note" }, "還沒測速") : null,
    ),
    bar(machine.cpu_bar),
  ];
}

function memoryPart(machine: MachineView): Child {
  const memory = machine.linux;
  if (memory === null) return null;
  return [
    row(
      "記憶體",
      `可用 ${figure(memory.avail_gb)} / ${figure(memory.total_gb)} GB`,
      machine.wsl === true ? h("span", { class: "note" }, "只有 WSL 這一邊") : null,
    ),
    bar(machine.memory_bar),
  ];
}

function diskPart(disk: DiskView): Child {
  const total = disk.total_gb === null ? "" : ` / ${figure(disk.total_gb)}`;
  return [row(`磁碟 ${disk.label}`, `剩 ${figure(disk.free_gb)}${total} GB`), bar(disk.bar)];
}

/**
 * One piece of work: its name, 也在跑 when it waits for the captain in a turn,
 * a link to its topic when it has one the board holds, and how long it has been so.
 */
function workLine(item: WorkItem, view: View, actions: Actions, nowMs: number): Child {
  const since = sinceText(item.status, item.since, nowMs);
  return h(
    "li",
    {},
    h("span", { class: "mtask" }, item.name),
    item.also_running ? [" ", h("span", { class: "malso" }, "也在跑")] : null,
    item.topic === null ? null : [" · ", topicLink(view, item.topic, actions)],
    since === null ? null : h("span", { class: "note" }, ` · ${since}`),
  );
}

/** The machine's work by group, in the groups' order, without the empty ones. */
function groupsOf(work: WorkItem[]): { status: WorkStatus; items: WorkItem[] }[] {
  return GROUP_ORDER.map((status) => ({
    status,
    items: work.filter((item) => item.status === status),
  })).filter((group) => group.items.length > 0);
}

/**
 * The total line: 共 N 件 and the count of each group that has any. When the aggregator counts more than it lists,
 * the line says both; when it counts fewer or none, the list is the better
 * count and stands alone.
 */
export function workTotal(machine: MachineView): string | null {
  const listed = machine.work.length;
  const count = machine.work_count;
  if (count === null && listed === 0) return null;
  const total =
    count === null || count <= listed
      ? `共 ${listed} 件`
      : `共 ${count} 件，aggregator 列出 ${listed} 件`;
  const counts = groupsOf(machine.work).map(
    ({ status, items }) => `${GROUPS[status].label} ${items.length}`,
  );
  return counts.length === 0 ? total : `${total}：${counts.join(" · ")}`;
}

/** The work part: the total, then a fold per group; the page keeps each as the captain left it (redraw.ts). */
function workPart(machine: MachineView, view: View, actions: Actions, nowMs: number): Child {
  const total = workTotal(machine);
  if (total === null) return null;
  return h(
    "div",
    { class: "mwork" },
    row("工作", total),
    groupsOf(machine.work).map(({ status, items }) =>
      h(
        "details",
        {
          class: "mgroup",
          "data-key": `work:${machine.id}:${status}`,
          open: !GROUPS[status].folded,
        },
        h("summary", {}, `${GROUPS[status].label} ${items.length}`),
        h(
          "ul",
          {},
          items.map((item) => workLine(item, view, actions, nowMs)),
        ),
      ),
    ),
  );
}

function phoneLine(phone: Phone): Child {
  const users = phone.used_by.join("、");
  return h(
    "li",
    {},
    `${phone.serial} · ${phone.state || "?"} · ${phone.source || "?"}`,
    users === "" ? null : h("span", { class: "note" }, ` · 被 ${users} 占用`),
  );
}

/** The phones row: how many, or the fault in the aggregator's words. */
function phonesRow(phones: Phones): Child {
  if (phones.state !== "fault") return row("手機", `${phones.devices.length} 支`);
  return row("手機", h("span", { class: "mfault" }, phones.note || "手機清單讀不到"));
}

/** How old a list that could not be read again is; none for a current list. */
function phonesAge(phones: Phones, nowMs: number): Child {
  if (phones.state !== "fault" || phones.measured_epoch === null) return null;
  return h("div", { class: "note" }, `清單是 ${agoText(phones.measured_epoch, nowMs)}的`);
}

/** The phones part: the row, the list (dimmed when it could not be read again), its age; none without a phone list. */
function phonesPart(machine: MachineView, nowMs: number): Child {
  const phones = machine.phones;
  if (phones === null) return null;
  return h(
    "div",
    { class: "mphones" },
    phonesRow(phones),
    phones.devices.length === 0
      ? null
      : h("ul", { class: phones.state === "fault" ? "dim" : "" }, phones.devices.map(phoneLine)),
    phonesAge(phones, nowMs),
  );
}

function headLine(machine: MachineView, reading: Reading, nowMs: number): Child {
  const ago = machine.measured_epoch === null ? "還沒讀到" : agoText(machine.measured_epoch, nowMs);
  return h(
    "div",
    { class: "mhead" },
    h("strong", {}, machine.label),
    h("span", { class: "note" }, ` ${ago}`),
    reading === "unreachable" ? h("span", { class: "mstate mfault" }, "問不到") : null,
    reading === "updating" ? h("span", { class: "mstate" }, "更新中") : null,
  );
}

function unreachableNote(machine: MachineView, staleAfterS: number): string {
  if (machine.note !== "") return machine.note;
  return `超過 ${Math.round(staleAfterS / MINUTE_S)} 分鐘沒有新的讀數。通常會自己恢復；一直這樣請告訴 aggregator 檢查這台。`;
}

/** One machine's card. */
export function machineCard(
  machine: MachineView,
  view: View,
  actions: Actions,
  nowMs: number,
  openedMs: number,
): HTMLElement {
  const limits = view.machines;
  const reading = readingOf(machine, limits.stale_after_s, nowMs, openedMs);
  return h(
    "div",
    { class: "mcard", "data-machine": machine.id, "data-reading": reading },
    headLine(machine, reading, nowMs),
    reading === "unreachable"
      ? h("div", { class: "mfault" }, unreachableNote(machine, limits.stale_after_s))
      : null,
    h(
      "div",
      { class: reading === "ok" ? "mbody" : "mbody dim" },
      powerLine(machine, limits.score_stale_after_s, nowMs),
      publishedLine(machine),
      cpuPart(machine),
      memoryPart(machine),
      machine.disks.map(diskPart),
      workPart(machine, view, actions, nowMs),
      phonesPart(machine, nowMs),
    ),
  );
}

/** The 機器 tab. */
export function machinesPart(
  view: View,
  actions: Actions,
  nowMs = Date.now(),
  openedMs = OPENED_MS,
): Child {
  const machines = view.machines;
  return h(
    "div",
    { class: "machines" },
    machines.problem === null ? null : h("div", { class: "note" }, machines.problem),
    machines.note === "" ? null : h("div", { class: "note" }, machines.note),
    machines.dropped.length === 0
      ? null
      : h(
          "div",
          { class: "note" },
          `沒有顯示：${machines.dropped.map((drop) => `${drop.which}（${drop.why}）`).join("、")}`,
        ),
    h(
      "div",
      { class: "mgrid" },
      machines.machines.map((machine) => machineCard(machine, view, actions, nowMs, openedMs)),
    ),
  );
}

/** The dot on the 機器 tab button at `nowMs`. */
export function machinesTabDot(view: View, nowMs = Date.now(), openedMs = OPENED_MS): boolean {
  return machinesDot(view.machines, nowMs, openedMs);
}
