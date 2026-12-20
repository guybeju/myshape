import { describe, expect, it } from "vitest";
import { parseAggregator, parseReport } from "./report.js";

const FULL = {
  schema: 1,
  code_commit: "abc",
  ledger_enabled: true,
  tasks: [
    { id: "t1", kind: "ship", state: "working", source: "pane", detail: "busy" },
    { kind: "no id" },
    "junk",
  ],
  holds: [
    {
      id: "h1",
      title: "T",
      question: "Q",
      hold_bucket: "dated",
      hold_until: "2026-12-01",
      unresolved_blocker_ids: ["b", 3],
      hold_age_days: 4,
      origin: "t1",
      on_answer: "close",
      option_results: [
        { option: "派", result: "release" },
        { option: "先不要", result: "later:14d" },
        { option: "不做", result: "close" },
      ],
      hold_set: "2026-11-20T06:10:00Z",
    },
    { id: "h2", hold_bucket: "weird" },
    { hold_bucket: "live" },
  ],
  status_decisions: [{ id: "t1", key: "default", summary: "which?" }, { key: "no id" }],
  topics: { t1: "billing 2026-07-01T00:00:00Z", bad: 3 },
  topic_asks: { t2: "2026-07-01T00:00:00Z Payroll", bad: 3 },
  ledger: {
    status: "delta",
    to_offset: 10,
    to_prefix_sha256: "s",
    more: true,
    lines: ["a", 1, "b"],
  },
  secondmates: [
    { id: "sm1", remote: true, home: "/h", read_every_s: 60, read_timeout_s: 400 },
    { id: "sm2" },
    { home: "no id" },
    { id: "main" },
    { id: "bad id" },
    { id: "edge", read_every_s: 0.2, read_timeout_s: 99_999 },
    { id: "word", read_every_s: "10" },
  ],
  closed_holds: [
    {
      id: "c1",
      title: "NAS",
      origin: "t1",
      mode: "answered",
      answer: "要",
      label: "",
      source: "",
      digest: "d1",
      occurrence: 1,
      opened_at: 100,
      closed_at: "soon",
    },
    { id: "no-digest", occurrence: 1 },
    { id: "no-occurrence", digest: "d" },
  ],
  closed_cursor: { status: "delta", to_offset: 7, to_prefix_sha256: "s2", more: true },
};

function ok(raw: unknown) {
  const parsed = parseReport(JSON.stringify(raw));
  if (parsed.kind !== "ok") throw new Error(`not ok: ${parsed.kind}`);
  return parsed.report;
}

describe("parseReport", () => {
  it("reads queued backlog items and tolerates a home that does not report them", () => {
    const queued = ok({
      ...FULL,
      queued: [
        { id: "plain", kind: "ship", title: "Plain", topic_hint: "billing" },
        { id: "held", kind: "ship", title: "Held", hold: "waiting", captain: false, blockers: [] },
        { id: "call", kind: "captain", title: "Call", hold: "pick", captain: true },
        { id: "after", kind: "ship", title: "After", hold: null, blockers: ["plain", 7] },
        { title: "no id" },
        "junk",
      ],
    }).queued;
    expect(queued).toEqual([
      {
        id: "plain",
        kind: "ship",
        title: "Plain",
        hold: null,
        captain: false,
        blockers: [],
        topic_hint: "billing",
        hold_until: null,
        turn: false,
      },
      {
        id: "held",
        kind: "ship",
        title: "Held",
        hold: "waiting",
        captain: false,
        blockers: [],
        topic_hint: null,
        hold_until: null,
        turn: false,
      },
      {
        id: "call",
        kind: "captain",
        title: "Call",
        hold: "pick",
        captain: true,
        blockers: [],
        topic_hint: null,
        hold_until: null,
        turn: false,
      },
      {
        id: "after",
        kind: "ship",
        title: "After",
        hold: null,
        captain: false,
        blockers: ["plain"],
        topic_hint: null,
        hold_until: null,
        turn: false,
      },
    ]);
    expect(ok(FULL).queued).toEqual([]);
  });

  it("reads a queued item's optional date and turn, and keeps one it cannot read as unreadable", () => {
    const queued = ok({
      ...FULL,
      queued: [
        { id: "dated", hold: "等 CI", hold_until: "2026-12-05", turn: false },
        { id: "timed", hold_until: "2026-12-05T08:30:00Z" },
        { id: "turn", hold: "等空位（2/2）", turn: true },
        { id: "nulls", hold_until: null, turn: null },
        { id: "bad-date", hold_until: "next week" },
        { id: "bad-day", hold_until: "2026-13-40" },
        { id: "number-date", hold_until: 20261205 },
        { id: "bad-turn", turn: "yes" },
      ],
    }).queued;
    const fields = queued.map(({ id, hold_until, turn, unreadable }) => ({
      id,
      hold_until,
      turn,
      unreadable,
    }));
    expect(fields).toEqual([
      { id: "dated", hold_until: "2026-12-05", turn: false, unreadable: undefined },
      { id: "timed", hold_until: "2026-12-05T08:30:00Z", turn: false, unreadable: undefined },
      { id: "turn", hold_until: null, turn: true, unreadable: undefined },
      { id: "nulls", hold_until: null, turn: false, unreadable: undefined },
      { id: "bad-date", hold_until: null, turn: false, unreadable: 'hold_until: "next week"' },
      { id: "bad-day", hold_until: null, turn: false, unreadable: 'hold_until: "2026-13-40"' },
      { id: "number-date", hold_until: null, turn: false, unreadable: "hold_until: 20261205" },
      { id: "bad-turn", hold_until: null, turn: false, unreadable: 'turn: "yes"' },
    ]);
  });

  it("keeps a dated decision with no readable date as unreadable, with what it read", () => {
    const holds = ok({
      ...FULL,
      holds: [
        { id: "day", hold_bucket: "dated", hold_until: "2026-12-05" },
        { id: "time", hold_bucket: "dated", hold_until: "2026-12-05T08:30:00+08:00" },
        { id: "missing", hold_bucket: "dated" },
        { id: "null", hold_bucket: "dated", hold_until: null },
        { id: "bad-month", hold_bucket: "dated", hold_until: "2026-13-01" },
        { id: "words", hold_bucket: "dated", hold_until: "someday" },
        { id: "no-zone", hold_bucket: "dated", hold_until: "2026-12-05T08:30" },
        { id: "number", hold_bucket: "dated", hold_until: 20261205 },
        { id: "not-dated", hold_bucket: "blocked", hold_until: "someday" },
        { id: "unknown", hold_bucket: "later", hold_until: "2026-12-05" },
      ],
    }).holds;
    expect(holds.map(({ id, hold_until, unreadable }) => ({ id, hold_until, unreadable }))).toEqual(
      [
        { id: "day", hold_until: "2026-12-05", unreadable: undefined },
        { id: "time", hold_until: "2026-12-05T08:30:00+08:00", unreadable: undefined },
        { id: "missing", hold_until: null, unreadable: "沒有 hold_until" },
        { id: "null", hold_until: null, unreadable: "沒有 hold_until" },
        { id: "bad-month", hold_until: null, unreadable: 'hold_until: "2026-13-01"' },
        { id: "words", hold_until: null, unreadable: 'hold_until: "someday"' },
        { id: "no-zone", hold_until: null, unreadable: 'hold_until: "2026-12-05T08:30"' },
        { id: "number", hold_until: null, unreadable: "hold_until: 20261205" },
        { id: "not-dated", hold_until: "someday", unreadable: undefined },
        { id: "unknown", hold_until: "2026-12-05", unreadable: '"later"' },
      ],
    );
    expect(holds.every((hold) => hold.hold_bucket !== "unknown" || hold.id === "unknown")).toBe(
      true,
    );
  });

  it("reads a deferred decision with no date as readable, and takes no date from it", () => {
    const holds = ok({
      ...FULL,
      holds: [
        { id: "bare", hold_bucket: "deferred" },
        { id: "null", hold_bucket: "deferred", hold_until: null },
        { id: "stray", hold_bucket: "deferred", hold_until: "2026-12-05" },
      ],
    }).holds;
    expect(
      holds.map((hold) => [hold.id, hold.hold_bucket, hold.hold_until, hold.unreadable]),
    ).toEqual([
      ["bare", "deferred", null, undefined],
      ["null", "deferred", null, undefined],
      ["stray", "deferred", null, undefined],
    ]);
  });

  it("takes a task as unstarted only when the report says so", () => {
    const tasks = ok({
      ...FULL,
      tasks: [
        { id: "quiet", unstarted: true },
        { id: "spoke", unstarted: false },
        { id: "old-script" },
        { id: "odd", unstarted: "yes" },
      ],
    }).tasks.map((task) => `${task.id}:${task.unstarted}`);
    expect(tasks).toEqual(["quiet:true", "spoke:false", "old-script:false", "odd:false"]);
  });

  it("keeps well-formed entries and drops the rest", () => {
    expect(ok(FULL)).toEqual({
      code_commit: "abc",
      ledger_enabled: true,
      queued: [],
      tasks: [
        {
          id: "t1",
          kind: "ship",
          state: "working",
          source: "pane",
          detail: "busy",
          unstarted: false,
        },
      ],
      holds: [
        {
          id: "h1",
          title: "T",
          question: "Q",
          hold_bucket: "dated",
          hold_until: "2026-12-01",
          unresolved_blocker_ids: ["b"],
          hold_age_days: 4,
          origin: "t1",
          on_answer: "close",
          option_results: [
            { option: "派", result: { kind: "release" } },
            { option: "先不要", result: { kind: "later", days: 14 } },
            { option: "不做", result: { kind: "close" } },
          ],
          hold_set: "2026-11-20T06:10:00Z",
        },
        // A bucket the board does not know keeps the decision, unreadable (D9), with the word sent.
        {
          id: "h2",
          title: "",
          question: "",
          hold_bucket: "unknown",
          unreadable: '"weird"',
          hold_until: null,
          unresolved_blocker_ids: [],
          hold_age_days: null,
          origin: "",
          on_answer: null,
          option_results: null,
          hold_set: null,
        },
      ],
      status_decisions: [{ id: "t1", key: "default", summary: "which?" }],
      topics: { t1: "billing 2026-07-01T00:00:00Z" },
      topic_asks: { t2: "2026-07-01T00:00:00Z Payroll" },
      ledger: {
        status: "delta",
        to_offset: 10,
        to_prefix_sha256: "s",
        more: true,
        lines: ["a", "b"],
      },
      ledger_hint: null,
      aggregator: null,
      secondmates: [
        { id: "sm1", read_every_s: 60, read_timeout_s: 400 },
        { id: "sm2", read_every_s: null, read_timeout_s: null },
        { id: "edge", read_every_s: 1, read_timeout_s: 3600 },
        { id: "word", read_every_s: null, read_timeout_s: null },
      ],
      closed_holds: [
        {
          id: "c1",
          title: "NAS",
          origin: "t1",
          mode: "answered",
          answer: "要",
          label: "",
          source: "",
          digest: "d1",
          occurrence: 1,
          opened_at: 100,
          closed_at: null,
        },
      ],
      closed_cursor: { status: "delta", to_offset: 7, to_prefix_sha256: "s2", more: true },
      metrics: { kind: "none" },
      machines: { kind: "none" },
    });
  });

  it("drops a closed decisions' cursor it cannot read", () => {
    for (const cursor of [
      { status: "later", to_offset: 0, to_prefix_sha256: "-" },
      { status: "start" },
      { status: "start", to_offset: "0", to_prefix_sha256: "-" },
      3,
    ])
      expect(ok({ ...FULL, closed_cursor: cursor }).closed_cursor).toBeNull();
    for (const status of ["start", "delta", "continuity-broken", "absent"])
      expect(
        ok({ ...FULL, closed_cursor: { status, to_offset: 0, to_prefix_sha256: "-" } })
          .closed_cursor,
      ).toEqual({ status, to_offset: 0, to_prefix_sha256: "-", more: false });
  });

  it("reads a hold with no bucket as due now, and keeps one with a word it does not know as unreadable", () => {
    const holds = ok({
      ...FULL,
      holds: [
        { id: "a" },
        { id: "b", hold_bucket: null },
        { id: "c", hold_bucket: "weird" },
        { id: "d", hold_bucket: 7 },
      ],
    }).holds;
    expect(holds.map((hold) => `${hold.id}:${hold.hold_bucket}:${hold.unreadable ?? ""}`)).toEqual([
      "a:live:",
      "b:live:",
      'c:unknown:"weird"',
      "d:unknown:7",
    ]);
  });

  it("reads the optional aggregator block and ledger hint", () => {
    const report = ok({
      ...FULL,
      ledger_hint: "turn the ledger on",
      aggregator: { name: "plain", label: "Plain", update_hint: 5 },
    });
    expect(report.ledger_hint).toBe("turn the ledger on");
    expect(report.aggregator).toEqual({
      name: "plain",
      label: "Plain",
      update_hint: null,
    });
    expect(ok({ ...FULL, aggregator: "plain" }).aggregator).toBeNull();
  });

  it("reads past the decisions_at_once an aggregator written before the board showed every card sends", () => {
    const older = {
      name: "plain",
      label: "Plain",
      update_hint: "u",
      decisions_at_once: 1,
    };
    expect(ok({ ...FULL, aggregator: older }).aggregator).toEqual({
      name: "plain",
      label: "Plain",
      update_hint: "u",
    });
    // The board's own copy (data/myshape/aggregator.json) an older board wrote loads the same way.
    expect(parseAggregator(older)).toEqual({
      name: "plain",
      label: "Plain",
      update_hint: "u",
    });
  });

  it("reads a hold's option results only when every entry is readable", () => {
    const results = (option_results: unknown) =>
      ok({
        schema: 1,
        tasks: [],
        holds: [{ id: "h", hold_bucket: "live", option_results }],
        status_decisions: [],
        ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-" },
      }).holds[0]?.option_results;
    expect(
      results([
        { option: "a", result: "later:1d" },
        { option: "b", result: "later:90d" },
      ]),
    ).toEqual([
      { option: "a", result: { kind: "later", days: 1 } },
      { option: "b", result: { kind: "later", days: 90 } },
    ]);
    for (const bad of [
      "later:0d",
      "later:91d",
      "later",
      "later:14",
      "later:2099-01-01",
      "finish",
      3,
    ])
      expect(
        results([
          { option: "a", result: "close" },
          { option: "b", result: bad },
        ]),
      ).toBeNull();
    expect(results([{ option: 3, result: "close" }])).toBeNull();
    expect(results([{ result: "close" }])).toBeNull();
    expect(results(["close"])).toBeNull();
    expect(results([])).toBeNull();
    expect(results(null)).toBeNull();
  });

  it("fills defaults for everything optional", () => {
    const report = ok({
      schema: 1,
      tasks: [{ id: "t" }],
      holds: [{ id: "h", hold_bucket: "live", on_answer: "finish", option_results: "release" }],
      status_decisions: [{ id: "q" }],
      ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-" },
    });
    expect(report).toEqual({
      code_commit: "",
      ledger_enabled: false,
      queued: [],
      tasks: [{ id: "t", kind: "", state: "unknown", source: "", detail: "", unstarted: false }],
      holds: [
        {
          id: "h",
          title: "",
          question: "",
          hold_bucket: "live",
          hold_until: null,
          unresolved_blocker_ids: [],
          hold_age_days: null,
          origin: "",
          on_answer: null,
          option_results: null,
          hold_set: null,
        },
      ],
      status_decisions: [{ id: "q", key: "", summary: "" }],
      topics: {},
      topic_asks: {},
      ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-", more: false, lines: [] },
      ledger_hint: null,
      aggregator: null,
      secondmates: [],
      closed_holds: [],
      closed_cursor: null,
      metrics: { kind: "none" },
      machines: { kind: "none" },
    });
  });

  it("accepts each hold bucket and ledger status", () => {
    for (const bucket of ["live", "aged", "dated", "blocked"]) {
      expect(ok({ ...FULL, holds: [{ id: "h", hold_bucket: bucket }] }).holds[0]?.hold_bucket).toBe(
        bucket,
      );
    }
    for (const status of ["delta", "continuity-broken", "absent"]) {
      expect(ok({ ...FULL, ledger: { ...FULL.ledger, status } }).ledger.status).toBe(status);
    }
    expect(ok({ ...FULL, ledger_enabled: "yes" }).ledger_enabled).toBe(false);
    expect(ok({ ...FULL, tasks: [{ id: "t", state: "" }] }).tasks[0]?.state).toBe("");
    expect(ok({ ...FULL, ledger: { ...FULL.ledger, more: 1 } }).ledger.more).toBe(false);
    expect(ok({ ...FULL, secondmates: [{ id: "s", remote: true }] }).secondmates[0]).toEqual({
      id: "s",
      read_every_s: null,
      read_timeout_s: null,
    });
  });

  it("distinguishes another schema from garbage", () => {
    expect(parseReport(JSON.stringify({ ...FULL, schema: 2 }))).toEqual({ kind: "incompatible" });
    expect(parseReport(JSON.stringify({ ...FULL, schema: "1" }))).toEqual({ kind: "incompatible" });
    expect(parseReport("not json")).toEqual({ kind: "invalid" });
    expect(parseReport("[1]")).toEqual({ kind: "invalid" });
    expect(parseReport("null")).toEqual({ kind: "invalid" });
    for (const ledger of [
      undefined,
      "x",
      { ...FULL.ledger, status: "odd" },
      { ...FULL.ledger, to_offset: "1" },
      { ...FULL.ledger, to_prefix_sha256: 5 },
    ]) {
      expect(parseReport(JSON.stringify({ ...FULL, ledger }))).toEqual({ kind: "invalid" });
    }
  });
});

describe("parseReport task ids", () => {
  const LONGEST = `a${"b".repeat(127)}`;
  const BAD = ["", `${LONGEST}c`, "-lead", "has space", "a/b", "é", "__proto__"];
  const ids = (entries: { id: string }[]) => entries.map((entry) => entry.id);

  it("drops every entry whose id breaks the board's task id rule and keeps the longest valid one", () => {
    const entry = (id: string) => ({ id, digest: "d", occurrence: 1 });
    const all = [LONGEST, ...BAD].map(entry);
    const report = ok({
      ...FULL,
      tasks: all,
      queued: all,
      holds: all,
      status_decisions: all,
      closed_holds: all,
    });
    expect(ids(report.tasks)).toEqual([LONGEST]);
    expect(ids(report.queued)).toEqual([LONGEST]);
    expect(ids(report.holds)).toEqual([LONGEST]);
    expect(ids(report.status_decisions)).toEqual([LONGEST]);
    expect(ids(report.closed_holds)).toEqual([LONGEST]);
  });
});

describe("metrics", () => {
  const minimal = { schema: 1, ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-" } };

  it("reads a report's metrics block, and none when it has none", () => {
    const parsed = parseReport(
      JSON.stringify({
        ...minimal,
        metrics: { v: 1, items: [{ id: "cost", label: "今天", value: 1.5, unit: "USD" }] },
      }),
    );
    expect(parsed.kind === "ok" && parsed.report.metrics).toMatchObject({
      kind: "ok",
      items: [{ id: "cost", value: 1.5, unit: "USD" }],
    });
    const none = parseReport(JSON.stringify(minimal));
    expect(none.kind === "ok" && none.report.metrics).toEqual({ kind: "none" });
  });

  it("keeps the rest of a report whose metrics block is unreadable", () => {
    const parsed = parseReport(JSON.stringify({ ...minimal, code_commit: "c", metrics: { v: 9 } }));
    expect(parsed.kind).toBe("ok");
    expect(parsed.kind === "ok" && parsed.report.code_commit).toBe("c");
    expect(parsed.kind === "ok" && parsed.report.metrics.kind).toBe("unreadable");
  });
});

describe("machines", () => {
  const minimal = { schema: 1, ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-" } };

  it("reads a report's machines block, and keeps the rest when it is unreadable", () => {
    const parsed = parseReport(
      JSON.stringify({
        ...minimal,
        machines: { v: 1, machines: [{ id: "PC-1", label: "本 PC" }] },
      }),
    );
    expect(parsed.kind === "ok" && parsed.report.machines).toMatchObject({
      kind: "ok",
      machines: [{ id: "PC-1", label: "本 PC" }],
    });
    const unreadable = parseReport(
      JSON.stringify({ ...minimal, code_commit: "c", machines: { v: 9 } }),
    );
    expect(unreadable.kind === "ok" && unreadable.report.code_commit).toBe("c");
    expect(unreadable.kind === "ok" && unreadable.report.machines.kind).toBe("unreadable");
  });
});
