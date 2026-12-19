// What an ended occurrence shows beyond how it ended (schedule-results.ts,
// drawn by schedule-parts.ts topicSchedule): its duration, its result's link
// and its parts; untaken and timed-out ones marked; and, on a topic's page,
// the parts other schedules reported on that topic.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { NO_FILTER } from "./filter.js";
import { liveSizeView } from "./live-size.test-helper.js";
import { topicSchedule } from "./schedule-parts.js";
import { durationWords, topicReportedParts } from "./schedule-results.js";
import type { Actions, Page, View } from "./state.js";
import type { ScheduleCard, StripCell, StripPart, TopicPart } from "#board/schedule-view.js";

describe("a duration in words", () => {
  it("says seconds, minutes, or hours and minutes", () => {
    expect(durationWords(0)).toBe("0 秒");
    expect(durationWords(59)).toBe("59 秒");
    expect(durationWords(60)).toBe("1 分");
    expect(durationWords(3599)).toBe("59 分");
    expect(durationWords(3600)).toBe("1 小時");
    expect(durationWords(3600 + 5 * 60 + 59)).toBe("1 小時 5 分");
    expect(durationWords(26 * 3600)).toBe("26 小時");
  });
});

describe("an ended occurrence's result on its topic page", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const base = liveSizeView();
  const ids = Object.keys(base.topics);
  const id = ids[0] ?? "";
  const other = ids[1] ?? "";

  function cell(extra: Partial<StripCell>): StripCell {
    return {
      key: `${id}:20261130T0200Z`,
      local: "11-30（一）10:00",
      outcome: "done",
      by: "aggregator",
      asked_by: null,
      advance: false,
      note: null,
      closed_at: null,
      count: null,
      link: null,
      duration_s: null,
      parts: [],
      ...extra,
    };
  }

  function card(strip: StripCell[]): ScheduleCard {
    return {
      id,
      topic: id,
      title: "每天",
      rule_text: "每天 10:00",
      days: "daily",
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
      next: [],
      open: null,
      strip,
    };
  }

  function section(strip: StripCell[], open = vi.fn()): FakeElement {
    const view: View = structuredClone(base);
    view.schedules.series = [card(strip)];
    const page = {
      view,
      drafts: new Map(),
      pending: new Map(),
      open: new Set(),
      filter: NO_FILTER,
    } as unknown as Page;
    const actions = { open, send: vi.fn(), toggle: vi.fn() } as unknown as Actions;
    return topicSchedule(page, view, actions, id) as unknown as FakeElement;
  }

  const cells = (root: FakeElement): FakeElement[] => byClass(root, "cell");
  const anchors = (root: FakeElement): FakeElement[] =>
    elements(root).filter((element) => element.tagName === "a");

  it("shows only how it ended when the close carried nothing", () => {
    const [shown] = cells(section([cell({})]));
    expect(textOf(shown as FakeElement)).toBe("11-30（一）10:00做完");
  });

  it("shows the duration, the link as a link, and each part with its outcome", () => {
    const parts: StripPart[] = [
      { name: "整理", outcome: "done", note: null, link: null, topic: null },
      {
        name: "週報",
        outcome: "failed",
        note: "沒資料",
        link: "https://example.test/r",
        topic: null,
      },
      { name: "備份", outcome: "skipped", note: null, link: "logs/b.txt", topic: null },
    ];
    const root = section([cell({ duration_s: 2700, link: "https://example.test/pr/1", parts })]);
    const shown = cells(root)[0] as FakeElement;
    const text = textOf(shown);
    expect(text).toContain("時長 45 分");
    expect(text).toContain("結果：https://example.test/pr/1");
    expect(anchors(shown).map((a) => a.attributes.get("href"))).toEqual([
      "https://example.test/pr/1",
      "https://example.test/r",
    ]);
    expect(byClass(shown, "part").map(textOf)).toEqual([
      "做完 整理",
      "失敗 週報：沒資料 https://example.test/r",
      "跳過 備份 logs/b.txt",
    ]);
    expect(byClass(shown, "part", "failed")).toHaveLength(1);
    expect(shown.className).toContain("has-result");
  });

  it("keeps a path link as text, never an address", () => {
    const shown = cells(section([cell({ link: "javascript:alert(1)" })]))[0] as FakeElement;
    expect(anchors(shown)).toEqual([]);
    expect(textOf(shown)).toContain("結果：javascript:alert(1)");
  });

  it("marks an untaken or timed-out occurrence, and no other", () => {
    const root = section([
      cell({ outcome: "untaken", by: "board", duration_s: 4500 }),
      cell({ outcome: "timed_out", by: "board" }),
      cell({ outcome: "missed", by: "board" }),
      cell({ outcome: "skipped" }),
    ]);
    const shown = cells(root);
    expect(shown.map((element) => element.className.includes("alert"))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(textOf(shown[0] as FakeElement)).toContain("⚠ 沒有人接（時間到）");
    expect(textOf(shown[0] as FakeElement)).toContain("時長 1 小時 15 分");
    expect(textOf(shown[1] as FakeElement)).toContain("⚠ 逾時結束");
    expect(textOf(shown[2] as FakeElement)).not.toContain("⚠");
  });

  it("shows the note the close gave, and no empty one when it gave none", () => {
    const root = section([cell({ note: "寄出了" }), cell({})]);
    expect(cells(root).map((element) => byClass(element, "note").map(textOf))).toEqual([
      ["寄出了"],
      [],
    ]);
  });

  it("gives a full row to an occurrence with a link or any part, and to no other", () => {
    const part: StripPart = { name: "整理", outcome: "done", note: null, link: null, topic: null };
    const root = section([
      cell({}),
      cell({ duration_s: 2700 }),
      cell({ link: "out.md" }),
      cell({ parts: [part] }),
    ]);
    expect(cells(root).map((element) => element.className.includes("has-result"))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it("names a part's topic by its id when the board no longer lists that topic", () => {
    const part: StripPart = {
      name: "週報",
      outcome: "done",
      note: null,
      link: null,
      topic: "gone",
    };
    const [shown] = cells(section([cell({ parts: [part] })]));
    expect(textOf(shown as FakeElement)).toContain("做完 週報 → gone");
  });

  it("opens the topic a part reports on", () => {
    const open = vi.fn();
    const part: StripPart = { name: "週報", outcome: "done", note: null, link: null, topic: other };
    const root = section([cell({ parts: [part] })], open);
    const button = elements(root).find(
      (element) => element.tagName === "button" && element.className === "link",
    );
    expect(textOf(button as FakeElement)).toBe(`→ ${base.topics[other]?.name ?? ""}`);
    (button as FakeElement).click();
    expect(open).toHaveBeenCalledWith(other);
  });
});

describe("the parts other schedules reported on a topic", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const base = liveSizeView();
  const [id = "", runner = ""] = Object.keys(base.topics);

  function shown(entries: TopicPart[], open = vi.fn()): FakeElement | null {
    const view: View = structuredClone(base);
    view.schedules.parts_by_topic = entries.length === 0 ? {} : { [id]: entries };
    const actions = { open } as unknown as Actions;
    return topicReportedParts(view, actions, id) as unknown as FakeElement | null;
  }

  it("shows nothing when no other schedule reported on it", () => {
    expect(shown([])).toBeNull();
  });

  it("lists each with the schedule that ran it, when, and its result", () => {
    const open = vi.fn();
    const part: StripPart = {
      name: "週報",
      outcome: "done",
      note: "寄出了",
      link: "https://example.test/w",
      topic: id,
    };
    const root = shown(
      [
        {
          series: "daily",
          title: "每天的整理",
          topic: runner,
          key: "daily:20261130T0200Z",
          local: "11-30（一）10:00",
          outcome: "done",
          part,
        },
      ],
      open,
    ) as FakeElement;
    expect(textOf(root)).toContain("別的排程回報的子項目");
    expect(byClass(root, "part").map(textOf)).toEqual([
      "每天的整理 11-30（一）10:00：做完 週報：寄出了 https://example.test/w",
    ]);
    const button = elements(root).find((element) => element.tagName === "button");
    (button as FakeElement).click();
    expect(open).toHaveBeenCalledWith(runner);
  });
});
