import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withDeclared } from "#board/machine-scores.js";
import { WORK_STATUSES, machinesView, parseMachines } from "#board/machines.js";
import type { MachineView, MachinesView, WorkStatus } from "#board/machines.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import {
  agoText,
  figure,
  machineCard,
  machinesDot,
  machinesPart,
  powerLine,
  publishedLine,
  readingOf,
  sinceText,
  workTotal,
} from "./machines.js";
import type { Actions, View } from "./state.js";

const NOW_S = 1_800_000_000;
const NOW = NOW_S * 1000;
const LIMIT_S = 180;
const DAY_S = 24 * 3600;
const SCORE_LIMIT_S = 8 * DAY_S;

/** The board holds every topic a work item names. */
const held = (topic: string): string | null => topic;

/** The machines view of `machines`, read as the aggregator would send them. */
function shaped(machines: Record<string, unknown>[]): MachinesView {
  return machinesView(parseMachines({ v: 1, stale_after_s: LIMIT_S, machines }), held);
}

function machine(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "PC-1",
    label: "本 PC",
    measured_epoch: NOW_S - 10,
    wsl: true,
    resources: {
      load1: 4,
      threads: 8,
      memory: { linux: { avail_gb: 4, total_gb: 16 } },
      disks: [{ label: "home", free_gb: 100, total_gb: 400 }],
      work: { count: 1, items: [{ name: "run-a", topic: "t1" }] },
    },
    ...change,
  };
}

function one(change: Record<string, unknown> = {}): MachineView {
  return shaped([machine(change)]).machines[0] as MachineView;
}

function board(machines: MachinesView): View {
  return { topics: { t1: { name: "議題一" } }, machines } as unknown as View;
}

const actions = { open: vi.fn() } as unknown as Actions;

function card(change: Record<string, unknown> = {}, openedMs = NOW - 600_000): FakeElement {
  const machines = shaped([machine(change)]);
  return cardOf(machines, openedMs);
}

function cardOf(machines: MachinesView, openedMs = NOW - 600_000): FakeElement {
  const first = machines.machines[0] as MachineView;
  return machineCard(first, board(machines), actions, NOW, openedMs) as unknown as FakeElement;
}

describe("a machine's reading", () => {
  const opened = NOW - 600_000;

  it("is current until it is older than the limit", () => {
    expect(readingOf(one(), LIMIT_S, NOW, opened)).toBe("ok");
    expect(readingOf(one({ measured_epoch: NOW_S - LIMIT_S }), LIMIT_S, NOW, opened)).toBe("ok");
    expect(readingOf(one({ measured_epoch: NOW_S - LIMIT_S - 1 }), LIMIT_S, NOW, opened)).toBe(
      "unreachable",
    );
    expect(readingOf(one({ measured_epoch: null }), LIMIT_S, NOW, opened)).toBe("unreachable");
  });

  it("is 更新中, not 問不到, for the limit's length after the page opened", () => {
    const old = one({ measured_epoch: NOW_S - 3600 });
    expect(readingOf(old, LIMIT_S, NOW, NOW - (LIMIT_S - 1) * 1000)).toBe("updating");
    expect(readingOf(old, LIMIT_S, NOW, NOW - LIMIT_S * 1000)).toBe("unreachable");
  });

  it("is 問不到 at once when the aggregator says so, however fresh", () => {
    expect(readingOf(one({ state: "unreachable" }), LIMIT_S, NOW, NOW)).toBe("unreachable");
  });

  it("goes old a millisecond past the limit, and a reading ahead of the page's clock is current", () => {
    const exact = one({ measured_epoch: NOW_S - LIMIT_S });
    expect(readingOf(exact, LIMIT_S, NOW + 1, opened)).toBe("unreachable");
    expect(readingOf(one({ measured_epoch: NOW_S + 60 }), LIMIT_S, NOW, opened)).toBe("ok");
  });

  it("measures 更新中 from when the page opened, against the limit it is given", () => {
    const old = one({ measured_epoch: NOW_S - 3600 });
    expect(readingOf(old, 60, NOW, NOW - 59_999)).toBe("updating");
    expect(readingOf(old, 60, NOW, NOW - 60_000)).toBe("unreachable");
    expect(readingOf(one({ measured_epoch: NOW_S - 61 }), 60, NOW, opened)).toBe("unreachable");
    expect(readingOf(one({ measured_epoch: NOW_S - 60 }), 60, NOW, opened)).toBe("ok");
  });

  it("puts the dot on the tab only for an unreachable machine", () => {
    expect(machinesDot(shaped([machine()]), NOW, opened)).toBe(false);
    expect(
      machinesDot(shaped([machine(), machine({ id: "B", state: "unreachable" })]), NOW, opened),
    ).toBe(true);
    expect(machinesDot(shaped([machine({ measured_epoch: null })]), NOW, NOW)).toBe(false);
  });
});

describe("the words on a card", () => {
  it("say how long ago in the largest unit", () => {
    expect(agoText(NOW_S - 12, NOW)).toBe("12 秒前");
    expect(agoText(NOW_S - 180, NOW)).toBe("3 分鐘前");
    expect(agoText(NOW_S - 7200, NOW)).toBe("2 小時前");
    expect(agoText(NOW_S - 3 * DAY_S, NOW)).toBe("3 天前");
    expect(agoText(NOW_S + 50, NOW)).toBe("0 秒前");
  });

  it("say how long a piece of work has been in its group, by the kind of group", () => {
    const since = NOW_S - 180;
    const text = (status: WorkStatus, at: number | null = since) => sinceText(status, at, NOW);
    expect(text("running")).toBe("做了 3 分鐘");
    for (const status of ["needs_you", "waiting"] as const)
      expect(text(status)).toBe("等了 3 分鐘");
    for (const status of ["stuck", "idle", "finished"] as const)
      expect(text(status)).toBe("停了 3 分鐘");
    expect(text("unknown")).toBeNull();
    expect(text("running", null)).toBeNull();
    expect(text("running", NOW_S - 59)).toBe("做了 59 秒");
    expect(text("idle", NOW_S - 7200)).toBe("停了 2 小時");
    expect(text("finished", NOW_S - 3 * DAY_S)).toBe("停了 3 天");
    expect(text("stuck", NOW_S + 50)).toBe("停了 0 秒");
  });

  it("change unit exactly at a minute, an hour and a day", () => {
    expect(agoText(NOW_S - 59, NOW)).toBe("59 秒前");
    expect(agoText(NOW_S - 60, NOW)).toBe("1 分鐘前");
    expect(agoText(NOW_S - 3599, NOW)).toBe("59 分鐘前");
    expect(agoText(NOW_S - 3600, NOW)).toBe("1 小時前");
    expect(agoText(NOW_S - DAY_S + 1, NOW)).toBe("23 小時前");
    expect(agoText(NOW_S - DAY_S, NOW)).toBe("1 天前");
  });

  it("write a figure with at most one decimal, and ? for an unknown one", () => {
    expect(figure(13.65)).toBe("13.7");
    expect(figure(8)).toBe("8");
    expect(figure(null)).toBe("?");
  });

  it("count the work: the list when the aggregator counts no more, else both", () => {
    const items = [{ name: "run-a", status: "running" }];
    const total = (work: Record<string, unknown>) => workTotal(one({ resources: { work } }));
    expect(workTotal(one())).toBe("共 1 件：狀態不明 1");
    expect(total({ count: 0, items })).toBe("共 1 件：在跑 1");
    expect(total({ count: 1, items })).toBe("共 1 件：在跑 1");
    expect(total({ count: 2, items })).toBe("共 2 件，aggregator 列出 1 件：在跑 1");
    expect(workTotal(one({ resources: {} }))).toBeNull();
    expect(total({ count: 0 })).toBe("共 0 件");
    expect(total({ count: 3 })).toBe("共 3 件，aggregator 列出 0 件");
  });

  it("count each group that has any, in the groups' order", () => {
    const items = ["finished", "odd", "idle", "running", "finished", "needs_you"].map((status) => ({
      name: "a",
      status,
    }));
    expect(workTotal(one({ resources: { work: { count: 6, items } } }))).toBe(
      "共 6 件：在跑 1 · 等你 1 · 閒著 1 · 做完還沒收 2 · 狀態不明 1",
    );
  });
});

describe("the power line", () => {
  beforeEach(stubDocument);
  afterEach(() => vi.unstubAllGlobals());

  it("is absent without a speed score", () => {
    expect(powerLine(one(), SCORE_LIMIT_S, NOW)).toBeNull();
  });

  it("gives power, the single-core score times the usable threads, and what is idle", () => {
    const line = powerLine(
      one({ cpu: { score: { single: 512, multi: 4000, measured_epoch: NOW_S - DAY_S } } }),
      SCORE_LIMIT_S,
      NOW,
    );
    expect(textOf(line as unknown as FakeElement)).toBe(
      "算力 100（最強 = 100） · 單核 512 × 可用 8 執行緒 · 空著約 50",
    );
    expect((line as unknown as FakeElement).className).toBe("mpower");
  });

  it("writes ? for a single-core score the aggregator does not give", () => {
    const line = powerLine(one({ cpu: { score: { multi: 4000 } } }), SCORE_LIMIT_S, NOW);
    expect(textOf(line as unknown as FakeElement)).toBe(
      "算力 100（最強 = 100） · 單核 ? × 可用 8 執行緒 · 空著約 50",
    );
  });

  it("is absent when either the power or the score is missing", () => {
    const scored = one({ cpu: { score: { single: 512, multi: 4000 } } });
    expect(powerLine({ ...scored, power: null }, SCORE_LIMIT_S, NOW)).toBeNull();
    expect(powerLine({ ...scored, score: null }, SCORE_LIMIT_S, NOW)).toBeNull();
  });

  it("is not stale at exactly the limit", () => {
    const line = powerLine(
      one({ cpu: { score: { single: 512, multi: 4000, measured_epoch: NOW_S - 8 * DAY_S } } }),
      SCORE_LIMIT_S,
      NOW,
    );
    expect((line as unknown as FakeElement).className).toBe("mpower");
  });

  it("is dimmed and dated when the score is older than the limit", () => {
    const line = powerLine(
      one({ cpu: { score: { single: 512, multi: 4000, measured_epoch: NOW_S - 9 * DAY_S } } }),
      SCORE_LIMIT_S,
      NOW,
    );
    expect((line as unknown as FakeElement).className).toBe("mpower dim");
    expect(textOf(line as unknown as FakeElement)).toContain("，測速是 9 天前量的");
  });

  it("on a card, takes the score's limit from the view", () => {
    const scored = {
      cpu: { score: { single: 1, multi: 4000, measured_epoch: NOW_S - 2 * DAY_S } },
    };
    const view = shaped([machine(scored)]);
    const power = (machines: MachinesView) => byClass(cardOf(machines), "mpower")[0] as FakeElement;
    expect(power(view).className).toBe("mpower");
    expect(power({ ...view, score_stale_after_s: DAY_S }).className).toBe("mpower dim");
  });
});

describe("a declared score's words", () => {
  beforeEach(stubDocument);
  afterEach(() => vi.unstubAllGlobals());

  const SCORE = {
    single: 2140,
    multi: 10600,
    threads: 20,
    cpu: "Intel Core i7-13700H",
    source: "https://browser.geekbench.com/processors/intel-core-i7-13700h",
    date: "2026-12-16",
  };
  const NUMBERS =
    "公布的跑分，不是這台量的：Intel Core i7-13700H，單核 2140、全部核心 10600（晶片 20 執行緒）";
  /** The card of a machine with `threads` threads and SCORE declared for it. */
  const declaredView = (change: Record<string, unknown> = {}): MachinesView => {
    const parsed = parseMachines({ v: 1, stale_after_s: LIMIT_S, machines: [machine(change)] });
    return machinesView(withDeclared(parsed, { "PC-1": SCORE }), held);
  };
  const shownCard = (change?: Record<string, unknown>): FakeElement => cardOf(declaredView(change));
  const words = (shown: FakeElement, name: string): string[] => byClass(shown, name).map(textOf);

  it("say that it is published, for which CPU, when it was looked up and where", () => {
    const shown = shownCard({ resources: { load1: 10, threads: 20 } });
    expect(words(shown, "mpower")).toEqual([
      "算力 100（最強 = 100） · 單核 2140 × 可用 20 執行緒 · 空著約 50",
    ]);
    expect(words(shown, "mscore")).toEqual([`${NUMBERS}。2026-12-16 查，來源 ${SCORE.source}`]);
    expect(textOf(shown)).not.toContain("估計");
    expect(textOf(shown)).not.toContain("還沒測速");
  });

  it("mark an estimate and give it beside the published numbers", () => {
    const shown = shownCard();
    expect(words(shown, "mpower")).toEqual([
      "算力 100（估計，最強 = 100） · 單核 2140 × 可用 8 執行緒 · 空著約 50",
    ]);
    expect(words(shown, "mscore")).toEqual([
      `${NUMBERS}；這台 8 執行緒，全部核心估計約 6498。2026-12-16 查，來源 ${SCORE.source}`,
    ]);
  });

  it("link the source in a new tab, without telling it where the reader came from", () => {
    const [link] = elements(shownCard()).filter((element) => element.tagName === "a");
    expect(link?.getAttribute("href")).toBe(SCORE.source);
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.getAttribute("target")).toBe("_blank");
  });

  it("never age: the line is neither dimmed nor dated by the 8-day rule", () => {
    const line = powerLine(declaredView().machines[0] as MachineView, SCORE_LIMIT_S, NOW * 2);
    expect((line as unknown as FakeElement).className).toBe("mpower");
    expect(textOf(line as unknown as FakeElement)).not.toContain("測速是");
  });

  it("give way to a measured score, which keeps the 8-day rule", () => {
    const old = { single: 512, multi: 4000, measured_epoch: NOW_S - 9 * DAY_S };
    const shown = shownCard({ cpu: { score: old } });
    expect(words(shown, "mpower")).toEqual([
      "算力 100（最強 = 100） · 單核 512 × 可用 8 執行緒 · 空著約 50，測速是 9 天前量的",
    ]);
    expect(byClass(shown, "mscore")).toEqual([]);
  });

  it("are absent for a machine without a declared score, measured or not", () => {
    expect(publishedLine(one())).toBeNull();
    expect(publishedLine(one({ cpu: { score: { single: 1, multi: 2 } } }))).toBeNull();
  });
});

describe("a machine's card", () => {
  beforeEach(stubDocument);
  afterEach(() => vi.unstubAllGlobals());

  it("shows the name, CPU, memory, disks and work of a current machine", () => {
    const shown = card();
    expect(shown.getAttribute("data-reading")).toBe("ok");
    expect(byClass(shown, "mrow").map(textOf)).toEqual([
      "CPU負載 4 / 8 執行緒，每執行緒 0.50還沒測速",
      "記憶體可用 4 / 16 GB只有 WSL 這一邊",
      "磁碟 home剩 100 / 400 GB",
      "工作共 1 件：狀態不明 1",
    ]);
    expect(textOf(byClass(shown, "mhead")[0] as FakeElement)).toBe("本 PC 10 秒前");
    expect(byClass(shown, "mbody")).toHaveLength(1);
  });

  it("sizes each bar's base and used part from the fleet scale", () => {
    const widths = (shown: FakeElement, name: string) =>
      byClass(shown, name).map((element) => element.getAttribute("style"));
    const shown = card();
    expect(widths(shown, "mbar-base")).toEqual(["width:100.0%", "width:100.0%", "width:100.0%"]);
    expect(widths(shown, "mbar-used")).toEqual(["width:50.0%", "width:75.0%", "width:75.0%"]);
  });

  it("leaves out the CPU part and every bar when nothing is known, and writes ? for a missing load", () => {
    const bare = card({ resources: {} });
    expect(byClass(bare, "mbar")).toEqual([]);
    expect(byClass(bare, "mrow").map(textOf)).toEqual([]);
    const noLoad = card({ resources: { threads: 8 } });
    expect(byClass(noLoad, "mrow").map(textOf)).toEqual(["CPU負載 ? / 8 執行緒還沒測速"]);
    const single = card({ resources: { load1: 2, threads: 1 } });
    expect(byClass(single, "mrow").map(textOf)[0]).toBe(
      "CPU負載 2 / 1 執行緒，每執行緒 2.00還沒測速",
    );
    const noThreadCount = card({ resources: { load1: 2 } });
    expect(byClass(noThreadCount, "mrow").map(textOf)[0]).toBe("CPU負載 2 / ? 執行緒還沒測速");
    const noThreads = card({ resources: { load1: 2, threads: 0 } });
    expect(byClass(noThreads, "mrow").map(textOf)).toEqual(["CPU負載 2 / 0 執行緒還沒測速"]);
  });

  it("lists the work by name, linking only an item with a topic", () => {
    const items = [{ name: "run-a", topic: "t1" }, { name: "nightly" }];
    const shown = card({ resources: { work: { count: 2, items } } });
    const lines = elements(shown).filter((element) => element.tagName === "li");
    expect(lines.map(textOf)).toEqual(["run-a · 議題一", "nightly"]);
    expect(byClass(shown, "mgroup")).toHaveLength(1);
    const links = elements(shown).filter((element) => element.tagName === "button");
    expect(links.map(textOf)).toEqual(["議題一"]);
    links[0]?.click();
    expect(actions.open).toHaveBeenCalledWith("t1");
  });

  it("lists a single piece of work, and has no list when the aggregator lists none", () => {
    const lists = (shown: FakeElement) =>
      elements(shown).filter((element) => element.tagName === "ul");
    const single = card({ resources: { work: { count: 1, items: [{ name: "only" }] } } });
    expect(lists(single).map(textOf)).toEqual(["only"]);
    expect(lists(card({ resources: { work: { count: 3 } } }))).toEqual([]);
  });

  it("groups the work by status in one order, each group a fold with its count", () => {
    const words = ["finished", "unknown", "idle", "waiting", "stuck", "needs_you", "running"];
    const items = [...words, "running"].map((status, index) => ({ name: `n${index}`, status }));
    const groups = byClass(card({ resources: { work: { items } } }), "mgroup");
    const summaries = groups.map((group) => textOf(group.querySelector("summary") as FakeElement));
    expect(summaries).toEqual([
      "在跑 2",
      "等你 1",
      "卡住 1",
      "等背景或外部 1",
      "閒著 1",
      "做完還沒收 1",
      "狀態不明 1",
    ]);
    const names = (group: FakeElement) => byClass(group, "mtask").map(textOf);
    expect(groups.map(names)).toEqual([
      ["n6", "n7"],
      ["n5"],
      ["n4"],
      ["n3"],
      ["n2"],
      ["n0"],
      ["n1"],
    ]);
    expect(groups.map((group) => group.tagName)).toEqual(groups.map(() => "details"));
    expect(groups.map((group) => group.hasAttribute("open"))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      true,
    ]);
    expect(groups.map((group) => group.getAttribute("data-key"))).toEqual([
      "work:PC-1:running",
      "work:PC-1:needs_you",
      "work:PC-1:stuck",
      "work:PC-1:waiting",
      "work:PC-1:idle",
      "work:PC-1:finished",
      "work:PC-1:unknown",
    ]);
  });

  it("says on each row how long, and marks work waiting for the captain that is also running", () => {
    const since = NOW_S - 300;
    const items = [
      { name: "asks", topic: "t1", status: "needs_you", since, also_running: true },
      { name: "waits", status: "needs_you", since },
      { name: "undated", status: "needs_you" },
      { name: "runs", status: "running", since, also_running: true },
      { name: "lost", status: "unknown", since },
    ];
    const shown = card({ resources: { work: { items } } });
    const lines = elements(shown).filter((element) => element.tagName === "li");
    expect(lines.map(textOf)).toEqual([
      "runs · 做了 5 分鐘",
      "asks 也在跑 · 議題一 · 等了 5 分鐘",
      "waits · 等了 5 分鐘",
      "undated",
      "lost",
    ]);
    expect(byClass(shown, "malso").map(textOf)).toEqual(["也在跑"]);
  });

  it("has the board's groups in the board's order, and no button but the topic links", () => {
    const items = WORK_STATUSES.map((status) => ({ name: status, status, topic: "t1" }));
    const shown = card({ resources: { work: { items } } });
    expect(byClass(shown, "mtask").map(textOf)).toEqual([...WORK_STATUSES]);
    const buttons = elements(shown).filter((element) => element.tagName === "button");
    expect(buttons.map(textOf)).toEqual(WORK_STATUSES.map(() => "議題一"));
  });

  it("shows no 未分類 mark for work without a topic", () => {
    const shown = card({ resources: { work: { items: [{ name: "nightly" }] } } });
    expect(byClass(shown, "pill")).toEqual([]);
  });

  it("says 問不到 with the aggregator's words and dims the old numbers", () => {
    const shown = card({ state: "unreachable", note: "連不上 PC-1（逾時）。" });
    expect(shown.getAttribute("data-reading")).toBe("unreachable");
    expect(byClass(shown, "mstate").map(textOf)).toEqual(["問不到"]);
    expect(textOf(byClass(shown, "mfault").at(-1) as FakeElement)).toBe("連不上 PC-1（逾時）。");
    expect(byClass(shown, "mbody", "dim")).toHaveLength(1);
  });

  it("gives its own reason for a reading gone old", () => {
    const shown = card({ measured_epoch: NOW_S - 3600 });
    expect(textOf(byClass(shown, "mfault").at(-1) as FakeElement)).toBe(
      "超過 3 分鐘沒有新的讀數。通常會自己恢復；一直這樣請告訴 aggregator 檢查這台。",
    );
  });

  it("says 更新中 for an old reading just after the page opened", () => {
    const shown = card({ measured_epoch: NOW_S - 3600 }, NOW);
    expect(byClass(shown, "mstate").map(textOf)).toEqual(["更新中"]);
    expect(byClass(shown, "mfault")).toEqual([]);
  });

  it("shows phones with who holds them, and a fault keeps the last list dimmed", () => {
    const devices = [
      {
        serial: "SER-1",
        state: "device",
        source: "usb",
        used_by: ["run-a", "run-b"],
      },
    ];
    const good = card({ phones: { state: "ok", measured_epoch: NOW_S, devices } });
    expect(textOf(byClass(good, "mphones")[0] as FakeElement)).toBe(
      "手機1 支SER-1 · device · usb · 被 run-a、run-b 占用",
    );
    const listClass = (shown: FakeElement) =>
      elements(byClass(shown, "mphones")[0] as FakeElement).find(
        (element) => element.tagName === "ul",
      )?.className;
    expect(listClass(good)).toBe("");
    const stale = card({
      phones: {
        state: "fault",
        note: "手機清單 6 分鐘沒更新",
        measured_epoch: NOW_S - 360,
        devices,
      },
    });
    expect(textOf(byClass(stale, "mphones")[0] as FakeElement)).toBe(
      "手機手機清單 6 分鐘沒更新SER-1 · device · usb · 被 run-a、run-b 占用清單是 6 分鐘前的",
    );
    expect(listClass(stale)).toBe("dim");
  });

  it("says the list is unreadable when a fault gives no words, and lists a phone missing its fields", () => {
    const devices = [{ serial: "SER-2", used_by: [] }];
    const shown = card({ phones: { state: "fault", devices } });
    expect(textOf(byClass(shown, "mphones")[0] as FakeElement)).toBe(
      "手機手機清單讀不到SER-2 · ? · ?",
    );
    expect(
      textOf(byClass(card({ phones: { state: "ok", devices: [] } }), "mphones")[0] as FakeElement),
    ).toBe("手機0 支");
  });

  it("does not date a list that is current, nor a fault with no time", () => {
    const devices = [{ serial: "SER-3" }];
    const current = card({ phones: { state: "ok", measured_epoch: NOW_S - 360, devices } });
    expect(textOf(byClass(current, "mphones")[0] as FakeElement)).toBe("手機1 支SER-3 · ? · ?");
    expect(byClass(current, "mphones", "dim")).toEqual([]);
    const undated = card({ phones: { state: "fault", note: "讀不到", devices } });
    expect(textOf(byClass(undated, "mphones")[0] as FakeElement)).toBe("手機讀不到SER-3 · ? · ?");
  });

  it("has no phone part for a machine with no phone list", () => {
    expect(byClass(card(), "mphones")).toEqual([]);
  });
});

describe("the 機器 tab", () => {
  beforeEach(stubDocument);
  afterEach(() => vi.unstubAllGlobals());

  it("draws one card per machine in the aggregator's order", () => {
    const tab = machinesPart(
      board(shaped([machine({ id: "B" }), machine({ id: "A" })])),
      actions,
      NOW,
      NOW,
    );
    expect(byClass(tab, "mcard").map((element) => element.getAttribute("data-machine"))).toEqual([
      "B",
      "A",
    ]);
  });

  it("says why there are no cards, and which machines it left out", () => {
    const none = machinesView(parseMachines(undefined), held);
    expect(byClass(machinesPart(board(none), actions, NOW, NOW), "note").map(textOf)).toEqual([
      "aggregator 沒有交機器的資料。",
    ]);
    const some = machinesView(
      parseMachines({ v: 1, note: "第一次讀取已經開始", machines: [{ id: "x" }] }),
      held,
    );
    expect(byClass(machinesPart(board(some), actions, NOW, NOW), "note").map(textOf)).toEqual([
      "第一次讀取已經開始",
      "沒有顯示：x（label 不是 1 到 80 字的一行字）",
    ]);
  });

  it("shows nothing but the empty grid for a good block with no machines and no note", () => {
    const empty = machinesView(parseMachines({ v: 1, machines: [] }), held);
    const tab = machinesPart(board(empty), actions, NOW, NOW);
    expect(byClass(tab, "note")).toEqual([]);
    expect(byClass(tab, "mgrid")).toHaveLength(1);
    expect(byClass(tab, "mcard")).toEqual([]);
  });
});
