import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JournalEvent, RetractionMark, Summary, SummaryKind } from "./journal.js";
import {
  GAP_GRACE_MINUTES,
  gapNotice,
  loadGoLive,
  summaryGaps,
  summaryRefusalLine,
} from "./summary-gaps.js";
import type { GapInput, SummaryGap } from "./summary-gaps.js";

/** Go-live, epoch seconds. */
const GO = Date.parse("2026-11-29T00:00:00Z") / 1000;
const MIN = 60;
const GRACE_S = GAP_GRACE_MINUTES * MIN;
const PR = "https://github.com/guybeju/myshape/pull/52";
const PR2 = "https://github.com/guybeju/myshape/pull/53";

function row(
  event: string,
  task: string,
  ts: number,
  extra: { home?: string; pr?: unknown } = {},
): JournalEvent {
  const pr = "pr" in extra ? extra.pr : PR;
  return {
    src: "ledger",
    home: extra.home ?? "architect",
    ts,
    event,
    task,
    fields: pr === undefined ? {} : { pr },
  };
}

function said(kind: SummaryKind, task: string, ts: number, home = "architect"): Summary {
  return { ts, home, task, kind, text: "一句話" };
}

function gaps(nowS: number, input: Partial<GapInput>): SummaryGap[] {
  return summaryGaps({
    events: [],
    summaries: [],
    retractions: [],
    goLive: GO,
    nowMs: nowS * 1000,
    ...input,
  });
}

const READY_AT = GO + 60;

describe("a missing summary", () => {
  it("is nothing before the grace has passed, and one gap once it has", () => {
    const events = [row("task.pr_ready", "foo", READY_AT)];
    expect(gaps(READY_AT + GRACE_S - 1, { events })).toEqual([]);
    expect(gaps(READY_AT + GRACE_S, { events })).toEqual([
      {
        home: "architect",
        task: "foo",
        kind: "ready",
        event: "task.pr_ready",
        rowTs: READY_AT,
        since: READY_AT,
        pr: PR,
      },
    ]);
  });

  it("closes once a summary of the matching kind comes for the same home and task", () => {
    const events = [row("task.merged", "foo", READY_AT)];
    const now = READY_AT + GRACE_S;
    expect(gaps(now, { events, summaries: [said("landed", "foo", READY_AT + 30)] })).toEqual([]);
    for (const other of [
      said("landed", "foo", READY_AT + 30, "main"),
      said("landed", "bar", READY_AT + 30),
      said("ready", "foo", READY_AT + 30),
      said("report", "foo", READY_AT + 30),
      said("failed", "foo", READY_AT + 30),
    ])
      expect(gaps(now, { events, summaries: [other] }).map((gap) => gap.kind)).toEqual(["landed"]);
  });

  it("counts a summary up to five minutes before its row, for a far home's clock", () => {
    const events = [row("task.merged", "foo", READY_AT)];
    const now = READY_AT + GRACE_S;
    expect(gaps(now, { events, summaries: [said("landed", "foo", READY_AT - 300)] })).toEqual([]);
    expect(gaps(now, { events, summaries: [said("landed", "foo", READY_AT - 301)] })).toHaveLength(
      1,
    );
  });

  it("counts a row at go-live itself", () => {
    expect(gaps(GO + GRACE_S, { events: [row("task.merged", "foo", GO)] })).toHaveLength(1);
  });

  it("is closed for a ready PR by a merge in the same second", () => {
    const events = [row("task.pr_ready", "foo", READY_AT), row("task.merged", "foo", READY_AT)];
    expect(gaps(READY_AT + GRACE_S, { events }).map((gap) => gap.kind)).toEqual(["landed"]);
  });

  it("is never one for a row older than go-live, nor for any row when go-live is unknown", () => {
    const old = [row("task.merged", "foo", GO - 1), row("task.pr_ready", "bar", GO - 3600)];
    expect(gaps(GO + 86_400, { events: old })).toEqual([]);
    const fresh = [row("task.merged", "foo", READY_AT)];
    expect(gaps(GO + 86_400, { events: fresh, goLive: null })).toEqual([]);
  });

  it("is one landed gap, marked on the merge, for a PR ready then merged with no summary", () => {
    const events = [
      row("task.pr_ready", "foo", READY_AT),
      row("task.merged", "foo", READY_AT + 5 * MIN),
    ];
    expect(gaps(READY_AT + 5 * MIN + GRACE_S, { events })).toEqual([
      {
        home: "architect",
        task: "foo",
        kind: "landed",
        event: "task.merged",
        rowTs: READY_AT + 5 * MIN,
        since: READY_AT + 5 * MIN,
        pr: PR,
      },
    ]);
  });

  it("closes a ready gap with a landed summary too, but not a landed gap with a ready one", () => {
    const ready = [row("task.pr_ready", "foo", READY_AT)];
    const later = READY_AT + GRACE_S;
    expect(
      gaps(later, { events: ready, summaries: [said("landed", "foo", READY_AT + 60)] }),
    ).toEqual([]);
    const merged = [row("task.merged", "foo", READY_AT)];
    expect(
      gaps(later, { events: merged, summaries: [said("ready", "foo", READY_AT + 60)] }),
    ).toHaveLength(1);
  });

  it("is not closed by a merge of an earlier PR", () => {
    const events = [
      row("task.merged", "foo", READY_AT, { pr: PR }),
      row("task.pr_ready", "foo", READY_AT + 10 * MIN, { pr: PR2 }),
    ];
    const found = gaps(READY_AT + 10 * MIN + GRACE_S, {
      events,
      summaries: [said("landed", "foo", READY_AT + 10)],
    });
    expect(found.map((gap) => `${gap.kind}:${gap.pr}`)).toEqual([`ready:${PR2}`]);
  });

  it("keeps the first row of the same PR: a re-registered PR is the same gap", () => {
    const again = READY_AT + 30 * MIN;
    const events = [row("task.pr_ready", "foo", READY_AT), row("task.pr_ready", "foo", again)];
    expect(gaps(again + 1, { events, summaries: [said("ready", "foo", READY_AT + 60)] })).toEqual(
      [],
    );
    const open = gaps(again + 1, { events });
    expect(open).toMatchObject([{ since: READY_AT, rowTs: again }]);
  });

  it("starts again for a new PR: a summary of the old one does not count", () => {
    const next = READY_AT + 30 * MIN;
    const events = [
      row("task.pr_ready", "foo", READY_AT, { pr: PR }),
      row("task.pr_ready", "foo", next, { pr: PR2 }),
    ];
    const found = gaps(next + GRACE_S, {
      events,
      summaries: [said("ready", "foo", READY_AT + 60)],
    });
    expect(found).toMatchObject([{ since: next, rowTs: next, pr: PR2 }]);
  });

  it("reopens after a retraction, with a new grace from the retraction", () => {
    const events = [row("task.merged", "foo", READY_AT)];
    const retractedAt = READY_AT + 60 * MIN;
    const retractions: RetractionMark[] = [
      { ts: retractedAt, home: "architect", task: "foo", kind: "landed", target: READY_AT + 30 },
    ];
    expect(gaps(retractedAt + GRACE_S - 1, { events, retractions })).toEqual([]);
    expect(gaps(retractedAt + GRACE_S, { events, retractions })).toMatchObject([
      { kind: "landed", since: retractedAt, rowTs: READY_AT },
    ]);
    const unrelated: RetractionMark[] = [
      { ts: retractedAt, home: "architect", task: "foo", kind: "report", target: READY_AT + 30 },
      { ts: retractedAt, home: "main", task: "foo", kind: "landed", target: READY_AT + 30 },
      { ts: READY_AT - 60, home: "architect", task: "foo", kind: "landed", target: READY_AT - 90 },
      { ts: retractedAt, home: "architect", task: "foo", kind: "landed", target: READY_AT - 301 },
    ];
    expect(gaps(retractedAt + 1, { events, retractions: unrelated })).toMatchObject([
      { since: READY_AT },
    ]);
  });

  it("stays closed by an earlier summary still in effect after a later one was retracted", () => {
    const events = [row("task.merged", "foo", READY_AT)];
    const retractions: RetractionMark[] = [
      {
        ts: READY_AT + 9 * MIN,
        home: "architect",
        task: "foo",
        kind: "landed",
        target: READY_AT + 2 * MIN,
      },
    ];
    const summaries = [said("landed", "foo", READY_AT + MIN)];
    expect(gaps(READY_AT + 60 * MIN, { events, retractions, summaries })).toEqual([]);
  });

  it("is not revived by a retraction when its row is older than go-live", () => {
    const events = [row("task.merged", "foo", GO - 60)];
    const retractions: RetractionMark[] = [
      { ts: GO + MIN, home: "architect", task: "foo", kind: "landed", target: GO - 30 },
    ];
    expect(gaps(GO + 86_400, { events, retractions })).toEqual([]);
  });

  it("ignores every other ledger event and board record", () => {
    const events: JournalEvent[] = [
      row("task.dispatched", "foo", READY_AT),
      row("task.status", "foo", READY_AT),
      row("task.cleaned_up", "foo", READY_AT),
      {
        src: "board",
        ts: READY_AT,
        kind: "task.merged",
        topic: null,
        home: "architect",
        task: "foo",
        text: "",
      },
    ];
    expect(gaps(READY_AT + 86_400, { events })).toEqual([]);
  });
});

describe("what a gap takes from its ledger row", () => {
  const at = READY_AT + GRACE_S;
  const one = (event: JournalEvent): SummaryGap[] => gaps(at, { events: [event] });

  it("takes no row whose task or home is not an id, or is too long", () => {
    for (const task of ["", "-x", "a b", "a\nb", "a/b", "x".repeat(129)])
      expect(one(row("task.merged", task, READY_AT))).toEqual([]);
    for (const home of ["", "a b", "../x", "h".repeat(65)])
      expect(one(row("task.merged", "foo", READY_AT, { home }))).toEqual([]);
    expect(one(row("task.merged", "x".repeat(128), READY_AT))).toHaveLength(1);
    expect(one(row("task.merged", "foo", READY_AT, { home: "h".repeat(64) }))).toHaveLength(1);
  });

  it("keeps a PR URL only when it is a plain http(s) URL of at most 300 characters", () => {
    const long = `https://github.com/${"a".repeat(300 - 19)}`;
    expect(long).toHaveLength(300);
    expect(one(row("task.merged", "foo", READY_AT, { pr: long }))[0]?.pr).toBe(long);
    expect(
      one(row("task.merged", "foo", READY_AT, { pr: "http://ci.local:8080/x?y=1#z" }))[0]?.pr,
    ).toBe("http://ci.local:8080/x?y=1#z");
    for (const pr of [
      undefined,
      7,
      "",
      `${long}a`,
      "javascript:alert(1)",
      "ftp://github.com/x",
      "https://github.com/a b",
      "https://github.com/a\u0007",
      "https://github.com/a​b",
      "https://github.com/a\nb",
      "https://github.com/`x`",
      "https://github.com/$(x)",
      "https://",
    ])
      expect(one(row("task.merged", "foo", READY_AT, { pr }))).toMatchObject([{ pr: null }]);
  });
});

describe("the notice of a gap", () => {
  const gap: SummaryGap = {
    home: "architect",
    task: "board-record-guarantee-build",
    kind: "landed",
    event: "task.merged",
    rowTs: READY_AT,
    since: READY_AT,
    pr: PR,
  };

  it("names the home, the task, what happened, the PR and the summary's kind, plainly", () => {
    const { text } = gapNotice(gap);
    expect(text).toBe(
      "看板沒有收到一則摘要：home「architect」的 task「board-record-guarantee-build」已合併" +
        `（PR ${PR}），15 分鐘後看板還沒有收到它的 landed 摘要。` +
        "這不是要使用者決定的事，不用開待決事項，也不用動任何卡：" +
        "請照規則裡寫摘要的那一條，為這個 task 寫一則一到三句的 landed 摘要。同一個缺口只通知一次。",
    );
    const ready = gapNotice({ ...gap, kind: "ready", event: "task.pr_ready", pr: null }).text;
    expect(ready).toContain(
      "task「board-record-guarantee-build」PR 已就緒（帳本裡沒有可用的 PR 網址）",
    );
    expect(ready).toContain("一到三句的 ready 摘要");
  });

  // The exact sentence above also pins that it uses only the board's own words.
  it("carries no command line and no reminder lead-in", () => {
    const { text } = gapNotice(gap);
    for (const word of ["myshape.sh", "--home", "summary ", " -", "看板提醒", "hold"])
      expect(text).not.toContain(word);
  });

  it("has a fixed id from the home, task, kind, PR and when it opened, not from the time", () => {
    const { id } = gapNotice(gap);
    expect(id).toMatch(/^w-g-[0-9a-f]{16}$/);
    expect(gapNotice({ ...gap, rowTs: READY_AT + 999 }).id).toBe(id);
    for (const other of [
      { home: "main" },
      { task: "other" },
      { kind: "ready" as const },
      { pr: PR2 },
      { pr: null },
      { since: READY_AT + 60 },
    ])
      expect(gapNotice({ ...gap, ...other }).id).not.toBe(id);
  });
});

describe("go-live", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "myshape-gaps-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const NOW = Date.parse("2026-11-29T10:00:00Z");

  it("is fixed at the first start and read back at every later one", () => {
    const file = path.join(dir, "summary-gaps.json");
    expect(loadGoLive(file, NOW)).toEqual({ since: NOW / 1000, problem: null });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      v: 1,
      since: "2026-11-29T10:00:00.000Z",
    });
    expect(loadGoLive(file, NOW + 86_400_000)).toEqual({ since: NOW / 1000, problem: null });
  });

  it("is unknown, so no gap at all, when its file cannot be read or written, left as it is", () => {
    const file = path.join(dir, "summary-gaps.json");
    for (const bad of [
      "junk",
      "[]",
      '{"v":2,"since":"2026-11-29T10:00:00Z"}',
      '{"v":1,"since":"x"}',
      '{"v":1,"since":0}',
      '{"v":1}',
    ]) {
      fs.writeFileSync(file, bad);
      const loaded = loadGoLive(file, NOW);
      expect(loaded.since).toBeNull();
      expect(loaded.problem).toContain(file);
      expect(fs.readFileSync(file, "utf8")).toBe(bad);
    }
    const missingDir = path.join(dir, "no-such-dir", "summary-gaps.json");
    const unwritable = loadGoLive(missingDir, NOW);
    expect(unwritable.since).toBeNull();
    expect(unwritable.problem).toContain(missingDir);
  });
});

describe("the service.log line of a refused summary or retract", () => {
  it("names the operation, home, task, kind and reason, and never the text", () => {
    const args = { home: "architect", task: "foo", kind: "landed", text: "SECRET 摘要 foo-text" };
    const line = summaryRefusalLine("summary", args, "text");
    expect(line).toBe("summary refused: home=architect task=foo kind=landed reason=text");
    expect(
      summaryRefusalLine("retract", { task: "foo", kind: "ready", text: "x" }, "nothing"),
    ).toBe("retract refused: home=main task=foo kind=ready reason=nothing");
  });

  it("writes a value that is not an id as invalid, and a missing one as -", () => {
    const line = summaryRefusalLine(
      "summary",
      { home: "a b\nfake line", task: 7, kind: "x", text: "t" },
      "home",
    );
    expect(line).toBe("summary refused: home=invalid task=invalid kind=invalid reason=home");
    expect(summaryRefusalLine("summary", { text: "t" }, "usage")).toBe(
      "summary refused: home=main task=- kind=- reason=usage",
    );
    expect(summaryRefusalLine("summary", { home: "x".repeat(65) }, "error")).toContain(
      "home=invalid",
    );
  });
});
