import { describe, expect, it } from "vitest";
import type { NowEntry, ScheduleCard } from "#board/schedule-view.js";
import { DEFAULT_SETTINGS } from "#board/schedules.js";
import {
  askedLabel,
  awaitingEnableCount,
  enableLabel,
  enableOwed,
  flipDay,
  formBody,
  formDays,
  formHints,
  hiddenAwaitingEnableCount,
  lastMissed,
  listedMarked,
  lockLabel,
  liveNow,
  listedSeries,
  nextLine,
  outcomeLabel,
  rtHint,
  runnerLine,
  scheduleOn,
  scheduledTopics,
  settingWords,
  silentReason,
  timedTopics,
} from "./schedules.js";

function entry(key: string, closesBy: number, rt: NowEntry["rt"] = "none"): NowEntry {
  return {
    key,
    series: key,
    topic: key,
    title: key,
    at: 0,
    local: "11-30（一）10:00",
    state: "upcoming",
    rt,
    taken_at: null,
    taken_local: null,
    note: null,
    closes_by: closesBy,
    closes_local: "11-30（一）11:00",
  };
}

function card(extra: Partial<ScheduleCard> = {}): ScheduleCard {
  return {
    id: "sync",
    topic: "sync",
    title: "週會",
    rule_text: "每週一 10:00",
    days: ["mon"],
    at: "10:00",
    tz: "Asia/Taipei",
    lead_min: null,
    duration_min: null,
    lead: 15,
    duration: 60,
    rt: "none",
    rt_locked: false,
    locked: true,
    state: "on",
    until: null,
    note: null,
    by: "captain",
    new: false,
    awaiting_enable: false,
    rings: true,
    next: [{ at: 1, local: "11-30（一）10:00" }],
    open: null,
    strip: [],
    ...extra,
  };
}

describe("the 現在 strip on the page", () => {
  it("keeps the board's order and drops what passed its closes_by by the page's clock", () => {
    const now = [entry("b", 2000, "hard-rt"), entry("a", 1000), entry("c", 3000)];
    expect(liveNow({ now }, 999).map((open) => open.key)).toEqual(["b", "a", "c"]);
    expect(liveNow({ now }, 1000).map((open) => open.key)).toEqual(["b", "c"]);
    expect(liveNow({ now }, 3000)).toEqual([]);
  });
});

describe("the schedules by topic", () => {
  it("knows which topics have a schedule", () => {
    const series = [card(), card({ id: "mail", topic: "mail-check" })];
    expect([...scheduledTopics({ series })]).toEqual(["sync", "mail-check"]);
    expect(scheduleOn({ series }, "mail-check")?.id).toBe("mail");
    expect(scheduleOn({ series }, "other")).toBeUndefined();
  });

  it("lists the schedules the filter shows, in the board's order, none of an archived topic", () => {
    const series = [
      card({ id: "a", topic: "live" }),
      card({ id: "b", topic: "old" }),
      card({ id: "c", topic: "gone" }),
      card({ id: "d", topic: "hidden" }),
    ];
    const topics = {
      live: { status: "confirmed" },
      old: { status: "archived" },
      hidden: { status: "confirmed" },
    };
    const ids = (shown: Map<string, string[]> | null): string[] =>
      listedSeries({ series }, topics, shown).map((listed) => listed.id);
    expect(ids(null)).toEqual(["a", "c", "d"]);
    expect(
      ids(
        new Map([
          ["live", []],
          ["old", []],
          ["gone", []],
        ]),
      ),
    ).toEqual(["a", "c"]);
    expect(ids(new Map())).toEqual([]);
  });

  it("counts the schedules waiting for 啟用", () => {
    expect(awaitingEnableCount({ series: [] })).toBe(0);
    expect(awaitingEnableCount({ series: [card(), card({ id: "b" })] })).toBe(0);
    const series = [
      card({ id: "a", awaiting_enable: true }),
      card({ id: "b" }),
      card({ id: "c", awaiting_enable: true }),
    ];
    expect(awaitingEnableCount({ series })).toBe(2);
  });

  it("counts the schedules waiting for 啟用 that the filter hides, none of an archived topic", () => {
    const series = [
      card({ id: "a", topic: "live", awaiting_enable: true }),
      card({ id: "b", topic: "hidden", awaiting_enable: true }),
      card({ id: "c", topic: "quiet" }),
      card({ id: "d", topic: "old", awaiting_enable: true }),
      card({ id: "e", topic: "gone", awaiting_enable: true }),
    ];
    const topics = {
      live: { status: "confirmed" },
      hidden: { status: "confirmed" },
      quiet: { status: "confirmed" },
      old: { status: "archived" },
    };
    expect(enableOwed({ series }, topics).map((owed) => owed.id)).toEqual(["a", "b", "e"]);
    expect(hiddenAwaitingEnableCount({ series }, topics, null)).toBe(0);
    expect(hiddenAwaitingEnableCount({ series }, topics, new Map([["live", []]]))).toBe(2);
    expect(hiddenAwaitingEnableCount({ series }, topics, new Map())).toBe(3);
    const all = new Map(["live", "hidden", "quiet", "old", "gone"].map((id) => [id, []]));
    expect(hiddenAwaitingEnableCount({ series }, topics, all)).toBe(0);
    for (const shown of [null, new Map([["live", []]]), new Map(), all]) {
      const onTab = awaitingEnableCount({ series: listedSeries({ series }, topics, shown) });
      expect(onTab + hiddenAwaitingEnableCount({ series }, topics, shown)).toBe(
        enableOwed({ series }, topics).length,
      );
    }
  });
});

describe("the words", () => {
  it("says how each of the last ten ended", () => {
    const cell = { by: "aggregator", advance: false, count: null };
    expect(outcomeLabel({ ...cell, outcome: "done" })).toBe("做完");
    expect(outcomeLabel({ ...cell, outcome: "untaken" })).toBe("沒有人接（時間到）");
    expect(outcomeLabel({ ...cell, outcome: "timed_out" })).toBe("逾時結束");
    expect(outcomeLabel({ ...cell, outcome: "missed" })).toBe("錯過");
    expect(outcomeLabel({ ...cell, outcome: "missed", count: 3 })).toBe("錯過 3 場");
    expect(outcomeLabel({ ...cell, outcome: "skipped" })).toBe("跳過");
    expect(outcomeLabel({ ...cell, outcome: "skipped", advance: true })).toBe("事先跳過");
    expect(outcomeLabel({ ...cell, outcome: "skipped", advance: true, by: "board" })).toBe(
      "太快，看板略過",
    );
    expect(outcomeLabel({ ...cell, outcome: "later" })).toBe("later");
  });

  it("says who asked for one to run now, and nothing for one of the rule's", () => {
    expect(askedLabel({ asked_by: "captain" }, "plain")).toBe("你要求現在跑的");
    expect(askedLabel({ asked_by: "aggregator" }, "plain")).toBe("plain 要求現在跑的");
    expect(askedLabel({ asked_by: null }, "plain")).toBeNull();
  });

  it("suggests a use for each rt but none", () => {
    expect(rtHint("hard-rt", "plain")).toBe("建議 plain：這一場的時限不能錯過");
    expect(rtHint("soft-rt", "plain")).toBe("建議 plain：盡量在合理時間內處理，晚一點可以");
    expect(rtHint("none", "plain")).toBeNull();
  });

  it("says why a schedule stays silent", () => {
    expect(silentReason(card(), true)).toBeNull();
    expect(silentReason(card({ rings: false, state: "paused" }), true)).toBe("暫停中");
    expect(silentReason(card({ rings: false }), true)).toBe("所有排程暫停中");
    expect(silentReason(card({ rings: false, awaiting_enable: true }), false)).toBe("等你按啟用");
    expect(silentReason(card({ rings: false }), false)).toBe("不會響");
    expect(silentReason(card({ rings: false, state: "ended", until: "2026-12-10" }), true)).toBe(
      "已結束（到 2026-12-10 為止）",
    );
    expect(settingWords("end_notice", "notice")).toBe("送一則通知");
    expect(settingWords("end_notice", "record")).toBe("只記錄");
    expect(settingWords("keep_runs", 30)).toBe("30 場");
    expect(settingWords("missed", "later" as never)).toBe("later");
  });

  it("names the next occurrence, and the last one when it was missed", () => {
    expect(nextLine(card())).toBe("下一場 11-30（一）10:00 · 每週一 10:00");
    expect(nextLine(card({ next: [] }))).toBe("每週一 10:00");
    expect(nextLine(card({ until: "2026-12-31" }))).toBe(
      "下一場 11-30（一）10:00 · 每週一 10:00 · 到 2026-12-31 為止",
    );
    expect(nextLine(card({ next: [], until: "2026-11-29" }))).toBe(
      "沒有下一場 · 每週一 10:00 · 到 2026-11-29 為止",
    );
    const cell = {
      key: "k",
      local: "",
      by: "board",
      asked_by: null,
      advance: false,
      note: null,
      closed_at: null,
      count: null,
      link: null,
      report: false,
      duration_s: null,
      parts: [],
    };
    expect(lastMissed(card())).toBe(false);
    expect(lastMissed(card({ strip: [{ ...cell, outcome: "missed" }] }))).toBe(true);
    expect(
      lastMissed(
        card({
          strip: [
            { ...cell, outcome: "done" },
            { ...cell, outcome: "missed" },
          ],
        }),
      ),
    ).toBe(false);
  });
});

describe("the add and edit form", () => {
  it("ticks what was typed, else the schedule's own days, and none for every day", () => {
    const drafts = new Map<string, string>();
    expect(formDays(drafts, "sync", undefined)).toEqual([]);
    expect(formDays(drafts, "sync", card({ days: ["mon", "thu"] }))).toEqual(["mon", "thu"]);
    expect(formDays(drafts, "sync", card({ days: "daily" }))).toEqual([]);
    drafts.set("schedule-days:sync", "tue,nope");
    expect(formDays(drafts, "sync", card())).toEqual(["tue"]);
    drafts.set("schedule-days:sync", "");
    expect(formDays(drafts, "sync", card())).toEqual([]);
    expect(formDays(drafts, "other", card())).toEqual(["mon"]);
  });

  it("flips one day, keeping Monday-first order", () => {
    expect(flipDay(["thu"], "mon")).toEqual(["mon", "thu"]);
    expect(flipDay(["mon", "thu"], "mon")).toEqual(["thu"]);
    expect(flipDay(["sat"], "sun")).toEqual(["sat", "sun"]);
    expect(flipDay([], "wed")).toEqual(["wed"]);
  });

  it("sends the rule always, and the rest only when typed", () => {
    const drafts = new Map<string, string>([["schedule-at:mail", " 06:00 "]]);
    expect(formBody(drafts, "mail", undefined)).toEqual({
      topic: "mail",
      at: "06:00",
      daily: true,
    });
    drafts.set("schedule-days:mail", "mon,thu");
    drafts.set("schedule-tz:mail", "Asia/Taipei");
    drafts.set("schedule-lead:mail", "20");
    drafts.set("schedule-duration:mail", "30");
    drafts.set("schedule-rt:mail", "hard-rt");
    drafts.set("schedule-until:mail", "2026-12-31");
    expect(formBody(drafts, "mail", undefined)).toEqual({
      topic: "mail",
      at: "06:00",
      weekly: "mon,thu",
      tz: "Asia/Taipei",
      lead: 20,
      duration: 30,
      until: "2026-12-31",
      rt: "hard-rt",
    });
    // Editing: the time stays unless typed, and rt has its own control.
    const editing = new Map<string, string>([
      ["schedule-rt:sync", "hard-rt"],
      ["schedule-tz:sync", "  "],
    ]);
    expect(formBody(editing, "sync", card())).toEqual({
      topic: "sync",
      at: "10:00",
      weekly: "mon",
    });
    editing.set("schedule-until:sync", "none");
    expect(formBody(editing, "sync", card())).toMatchObject({ until: "none" });
    expect(formBody(new Map(), "x", undefined)).toEqual({ topic: "x", at: "", daily: true });
  });

  it("says what each field is now, or what a new schedule takes", () => {
    expect(formHints(undefined, DEFAULT_SETTINGS)).toEqual({
      at: "時間 HH:MM，例如 10:00",
      tz: "時區（這台機器的時區）",
      lead: "提前幾分鐘（15）",
      duration: "時段長度（60 分）",
      until: "最後一天 YYYY-MM-DD（沒有）",
      save: "建立排程",
    });
    expect(
      formHints(undefined, { ...DEFAULT_SETTINGS, default_tz: "UTC", lead_min: 5 }),
    ).toMatchObject({
      tz: "時區（UTC）",
      lead: "提前幾分鐘（5）",
    });
    expect(formHints(card({ lead: 7, duration: 30 }), DEFAULT_SETTINGS)).toEqual({
      at: "時間（現在 10:00）",
      tz: "時區（Asia/Taipei）",
      lead: "提前幾分鐘（7）",
      duration: "時段長度（30 分）",
      until: "最後一天 YYYY-MM-DD（沒有）",
      save: "儲存",
    });
    expect(formHints(card({ until: "2026-12-31" }), DEFAULT_SETTINGS).until).toBe(
      "最後一天 YYYY-MM-DD（2026-12-31）",
    );
  });
});

describe("the settings panel and the buttons", () => {
  it("puts each setting in the panel's words", () => {
    expect(settingWords("lead_min", 15)).toBe("15 分");
    expect(settingWords("first_bell_min_ahead", 0)).toBe("0 分");
    expect(settingWords("max_active", 20)).toBe("20");
    expect(settingWords("aggregator_may_create", true)).toBe("可以");
    expect(settingWords("aggregator_may_set_rt", false)).toBe("不可以");
    expect(settingWords("aggregator_needs_enable", true)).toBe("要");
    expect(settingWords("aggregator_needs_enable", false)).toBe("不用");
    expect(settingWords("captain_locks_by_default", true)).toBe("上鎖");
    expect(settingWords("captain_locks_by_default", false)).toBe("不鎖");
    expect(settingWords("missed", "notice")).toBe("送一則「錯過」");
    expect(settingWords("missed", "due")).toBe("補送晚了的「到了」");
    expect(settingWords("missed", "record")).toBe("只記錄");
    expect(settingWords("default_tz", null)).toBe("這台機器的時區");
    expect(settingWords("default_tz", "UTC")).toBe("UTC");
    expect(settingWords("default_rt", "soft-rt")).toBe("soft-rt");
  });

  it("names what a lock press does", () => {
    expect(lockLabel("schedule", true, "plain")).toBe("解鎖排程（現在 plain 不能改）");
    expect(lockLabel("rt", false, "plain")).toBe("鎖上rt（plain 就不能改）");
  });

  it("says 啟用 enables every waiting schedule when there is more than one", () => {
    expect(enableLabel(1, "plain")).toBe("啟用（並把它標成看過）");
    expect(enableLabel(3, "plain")).toBe("啟用（plain 建的 3 筆新排程會一起啟用，並標成看過）");
  });
});

describe("the topics another recurring job runs", () => {
  const mark = { kind: "topic" as const, id: "daily", cadence_text: null, at: "T" };
  const topics = {
    weekly: { name: "週報", status: "confirmed" as const, recurring: mark },
    both: { name: "兩個都有", status: "confirmed" as const, recurring: mark },
    plain: { name: "一般", status: "confirmed" as const, recurring: null },
    daily: { name: "每日整理", status: "confirmed" as const, recurring: null },
    gone: { name: "封存的", status: "archived" as const, recurring: mark },
  };
  const view = {
    queues: { high: ["daily"], normal: [], later: ["plain", "both", "weekly"] },
    topics,
    schedules: { series: [card({ id: "s-both", topic: "both" })] },
  };

  it("are listed in 暫緩's order, without one that has its own schedule or the filter hides", () => {
    expect(listedMarked(view, null)).toEqual(["weekly"]);
    expect(listedMarked(view, new Map([["plain", []]]))).toEqual([]);
    expect(listedMarked(view, new Map([["weekly", []]]))).toEqual(["weekly"]);
  });

  it("skip an id in 暫緩 that the page has no topic for", () => {
    const later = { ...view, queues: { ...view.queues, later: ["ghost", "weekly"] } };
    expect(listedMarked(later, null)).toEqual(["weekly"]);
  });

  it("stay put with the scheduled ones, whether live or archived", () => {
    expect([...timedTopics(view)].toSorted()).toEqual(["both", "gone", "weekly"]);
  });

  it("name their runner, linked, and say when it is archived or gone", () => {
    expect(runnerLine(view, { kind: "topic", id: "daily" })).toEqual({
      topic: "daily",
      words: "議題「每日整理」",
      problem: null,
    });
    expect(runnerLine(view, { kind: "topic", id: "gone" })).toEqual({
      topic: "gone",
      words: "議題「封存的」",
      problem: "已封存",
    });
    expect(runnerLine(view, { kind: "topic", id: "nope" })).toEqual({
      topic: null,
      words: "議題 nope",
      problem: "議題已不在",
    });
    expect(runnerLine(view, { kind: "schedule", id: "s-both" })).toEqual({
      topic: "both",
      words: "排程「週會」",
      problem: null,
    });
    expect(runnerLine(view, { kind: "schedule", id: "s-old" })).toEqual({
      topic: null,
      words: "排程 s-old",
      problem: "排程已不在",
    });
  });
});
