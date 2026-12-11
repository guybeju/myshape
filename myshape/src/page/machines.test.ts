import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { machinesView, parseMachines } from "#board/machines.js";
import type { MachineView, MachinesView } from "#board/machines.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import {
  agoText,
  figure,
  machineCard,
  machinesDot,
  machinesPart,
  powerLine,
  readingOf,
  workTotal,
} from "./machines.js";
import type { Actions, View } from "./state.js";

const NOW_S = 1_800_000_000;
const NOW = NOW_S * 1000;
const LIMIT_S = 180;
const DAY_S = 24 * 3600;

/** The machines view of `machines`, read as the aggregator would send them, with the board reading main and sm1. */
function shaped(
  machines: Record<string, unknown>[],
  work = [{ home: "main", task: "run-a", topic: "t1" }],
): MachinesView {
  return machinesView(
    parseMachines({ v: 1, stale_after_s: LIMIT_S, machines }),
    ["main", "sm1"],
    work,
  );
}

function machine(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "PC-1",
    label: "本 PC",
    measured_epoch: NOW_S - 10,
    wsl: true,
    homes: ["main"],
    resources: {
      load1: 4,
      threads: 8,
      memory: { linux: { avail_gb: 4, total_gb: 16 } },
      disks: [{ label: "home", free_gb: 100, total_gb: 400 }],
      work: { count: 1, items: [] },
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
  return machineCard(
    machines.machines[0] as MachineView,
    LIMIT_S,
    board(machines),
    actions,
    NOW,
    openedMs,
  ) as unknown as FakeElement;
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
    expect(workTotal(one())).toBe("這台共 1 件");
    expect(workTotal(one({ resources: { work: { count: 0 } } }))).toBe("這台共 1 件");
    expect(workTotal(one({ resources: { work: { count: 5 } } }))).toBe(
      "這台共 5 件，看板列出 1 件，其餘在看板沒有讀的 home",
    );
    expect(
      workTotal(shaped([machine({ resources: {} })], []).machines[0] as MachineView),
    ).toBeNull();
    expect(
      workTotal(
        shaped([machine({ resources: { work: { count: 0 } } })], []).machines[0] as MachineView,
      ),
    ).toBe("這台共 0 件");
  });
});

describe("the power line", () => {
  beforeEach(stubDocument);
  afterEach(() => vi.unstubAllGlobals());

  it("is absent without a speed score", () => {
    expect(powerLine(one(), NOW)).toBeNull();
  });

  it("gives power, the single-core score times threads, and what is idle", () => {
    const line = powerLine(
      one({ cpu: { score: { single: 512, multi: 4000, measured_epoch: NOW_S - DAY_S } } }),
      NOW,
    );
    expect(textOf(line as unknown as FakeElement)).toBe(
      "算力 100（最強 = 100） · 單核 512 × 8 執行緒 · 空著約 50（fleet 用得到的）",
    );
    expect((line as unknown as FakeElement).className).toBe("mpower");
  });

  it("is absent when either the power or the score is missing", () => {
    const scored = one({ cpu: { score: { single: 512, multi: 4000 } } });
    expect(powerLine({ ...scored, power: null }, NOW)).toBeNull();
    expect(powerLine({ ...scored, score: null }, NOW)).toBeNull();
  });

  it("is not stale at exactly eight days", () => {
    const line = powerLine(
      one({ cpu: { score: { single: 512, multi: 4000, measured_epoch: NOW_S - 8 * DAY_S } } }),
      NOW,
    );
    expect((line as unknown as FakeElement).className).toBe("mpower");
  });

  it("is dimmed and dated when the score is more than eight days old", () => {
    const line = powerLine(
      one({ cpu: { score: { single: 512, multi: 4000, measured_epoch: NOW_S - 9 * DAY_S } } }),
      NOW,
    );
    expect((line as unknown as FakeElement).className).toBe("mpower dim");
    expect(textOf(line as unknown as FakeElement)).toContain("，測速是 9 天前量的");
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
      "正在跑的工作這台共 1 件",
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
    expect(byClass(bare, "mrow").map(textOf)).toEqual(["正在跑的工作這台共 1 件"]);
    const noLoad = card({ resources: { threads: 8 } });
    expect(byClass(noLoad, "mrow").map(textOf)).toEqual([
      "CPU負載 ? / 8 執行緒還沒測速",
      "正在跑的工作這台共 1 件",
    ]);
    const one = card({ resources: { load1: 2, threads: 1 } });
    expect(byClass(one, "mrow").map(textOf)[0]).toBe("CPU負載 2 / 1 執行緒，每執行緒 2.00還沒測速");
    const noThreads = card({ resources: { load1: 2, threads: 0 } });
    expect(byClass(noThreads, "mrow").map(textOf)).toEqual([
      "CPU負載 2 / 0 執行緒還沒測速",
      "正在跑的工作這台共 1 件",
    ]);
  });

  it("links the board's own work to its topic", () => {
    const link = elements(card()).find((element) => element.tagName === "button");
    expect(link === undefined ? null : textOf(link)).toBe("議題一");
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
        claimed_by: [{ home: "main", task: "run-a" }],
      },
    ];
    const good = card({ phones: { state: "ok", measured_epoch: NOW_S, devices } });
    expect(textOf(byClass(good, "mphones")[0] as FakeElement)).toBe(
      "手機1 支SER-1 · device · usb · 被 run-a 占用",
    );
    const stale = card({
      phones: {
        state: "fault",
        note: "手機清單 6 分鐘沒更新",
        measured_epoch: NOW_S - 360,
        devices,
      },
    });
    expect(textOf(byClass(stale, "mphones")[0] as FakeElement)).toBe(
      "手機手機清單 6 分鐘沒更新SER-1 · device · usb · 被 run-a 占用清單是 6 分鐘前的",
    );
  });

  it("says the list is unreadable when a fault gives no words, and lists a phone missing its fields", () => {
    const devices = [{ serial: "SER-2", claimed_by: [] }];
    const shown = card({ phones: { state: "fault", devices } });
    expect(textOf(byClass(shown, "mphones")[0] as FakeElement)).toBe(
      "手機手機清單讀不到SER-2 · ? · ?",
    );
    expect(
      textOf(byClass(card({ phones: { state: "ok", devices: [] } }), "mphones")[0] as FakeElement),
    ).toBe("手機0 支");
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
    const none = machinesView(parseMachines(undefined), [], []);
    expect(byClass(machinesPart(board(none), actions, NOW, NOW), "note").map(textOf)).toEqual([
      "aggregator 沒有交機器的資料。",
    ]);
    const some = machinesView(
      parseMachines({ v: 1, note: "第一次讀取已經開始", machines: [{ id: "x" }] }),
      [],
      [],
    );
    expect(byClass(machinesPart(board(some), actions, NOW, NOW), "note").map(textOf)).toEqual([
      "第一次讀取已經開始",
      "沒有顯示：x（label 不是 1 到 80 字的一行字）",
    ]);
  });
});
