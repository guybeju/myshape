// A machine's published benchmark (machine-scores.ts): what a request and a
// stored entry may hold, the estimate for a machine with fewer threads than
// its chip, and which score a machine's card gets.
import { describe, expect, it } from "vitest";
import {
  CHIP_THREADS_MAX,
  DECLARED_MAX,
  SCORE_BYTES_MAX,
  SOURCE_MAX,
  changeScore,
  emptyScores,
  multiAt,
  parseScores,
  withDeclared,
} from "./machine-scores.js";
import type { DeclaredScore, ScoreStore } from "./machine-scores.js";
import { NAME_MAX, NO_MACHINES, VALUE_MAX, parseMachines } from "./machines.js";
import type { Machines } from "./machines.js";
import { generator } from "./seeded-random.test-helper.js";

const LAPTOP: DeclaredScore = {
  single: 2140,
  multi: 10600,
  threads: 20,
  cpu: "Intel Core i7-13700H",
  source: "https://browser.geekbench.com/processors/intel-core-i7-13700h",
  date: "2026-12-16",
};
const DESKTOP: DeclaredScore = {
  single: 3850,
  multi: 20600,
  threads: 12,
  cpu: "Apple M4 Pro",
  source: "https://browser.geekbench.com/macs/mac-mini-2024",
  date: "2026-12-16",
};

/** The report's machines, each with `threads` and, when given, a measured score. */
function reported(
  ...machines: { id: string; threads?: number | null; score?: Record<string, unknown> }[]
): Machines {
  return parseMachines({
    v: 1,
    machines: machines.map(({ id, threads, score }) => ({
      id,
      label: id,
      resources: { threads },
      cpu: { score },
    })),
  });
}

const PC = reported({ id: "PC-1", threads: 8 });

function storeOf(scores: Record<string, DeclaredScore>): ScoreStore {
  return { ...emptyScores(), scores };
}

function declare(
  store: ScoreStore,
  id: unknown,
  score: unknown,
  machines: Machines = PC,
): ReturnType<typeof changeScore> {
  return changeScore(store, { id, text: JSON.stringify(score) }, machines);
}

function changed(result: ReturnType<typeof changeScore>) {
  if (!result.ok || !result.changed) throw new Error(`expected a change: ${result.line}`);
  return result;
}

describe("the multi-core score at n threads", () => {
  const near = (score: DeclaredScore, threads: number): number =>
    Math.round(multiAt(score, threads).multi / 10) * 10;

  it("follows the curve through the two published points (the design's table)", () => {
    expect([1, 4, 8, 20].map((threads) => near(LAPTOP, threads))).toEqual([
      2140, 4490, 6500, 10600,
    ]);
    expect([1, 4, 8, 12].map((threads) => near(DESKTOP, threads))).toEqual([
      3850, 9810, 15670, 20600,
    ]);
  });

  it("is an estimate only below the chip's threads, and exactly the single score at one", () => {
    expect(multiAt(LAPTOP, 1)).toEqual({ multi: 2140, estimated: true });
    expect(multiAt(LAPTOP, 19).estimated).toBe(true);
    expect(multiAt(LAPTOP, 20)).toEqual({ multi: 10600, estimated: false });
    expect(multiAt(LAPTOP, 21)).toEqual({ multi: 10600, estimated: false });
  });

  it("keeps the published score when the machine's threads are not usable", () => {
    for (const threads of [null, 0, -4, 0.5, Number.NaN])
      expect(multiAt(LAPTOP, threads)).toEqual({ multi: 10600, estimated: false });
  });

  it("keeps the published score when the published numbers give no curve", () => {
    const kept = (change: Partial<DeclaredScore>, threads = 1.5): void => {
      const score = { ...LAPTOP, ...change };
      expect(multiAt(score, threads)).toEqual({ multi: score.multi, estimated: false });
    };
    kept({ single: 0 });
    kept({ single: -5 });
    kept({ multi: 0 });
    kept({ multi: 2139 });
    kept({ threads: 1 });
    kept({ threads: 0 });
    kept({ threads: Number.NaN });
  });

  it("estimates from any score above zero, however small", () => {
    const small = multiAt({ single: 0.5, multi: 2, threads: 16 }, 4);
    expect(small.estimated).toBe(true);
    expect(small.multi).toBeCloseTo(1, 10);
  });

  it("is flat, and still an estimate, for a chip whose two scores are the same", () => {
    expect(multiAt({ ...LAPTOP, multi: 2140 }, 8)).toEqual({ multi: 2140, estimated: true });
  });

  it("holds between the published scores and never falls as threads are added", () => {
    const random = generator(20_261_216);
    const between = (low: number, high: number): number => low + random() * (high - low);
    for (let round = 0; round < 2000; round += 1) {
      const single = between(1, 5000);
      const score = {
        single,
        multi: single * between(1, 40),
        threads: Math.floor(between(2, 257)),
      };
      const at = (threads: number): number => multiAt(score, threads).multi;
      const fewer = between(1, score.threads);
      const more = between(fewer, score.threads);
      const seen = JSON.stringify({ score, fewer, more });
      expect(at(fewer), seen).toBeGreaterThanOrEqual(single);
      expect(at(more), seen).toBeGreaterThanOrEqual(at(fewer));
      expect(at(more), seen).toBeLessThanOrEqual(score.multi);
      // The last bits below the chip's threads, where rounding could pass the published score.
      expect(at(score.threads * (1 - Number.EPSILON)), seen).toBeLessThanOrEqual(score.multi);
    }
  });
});

describe("declaring a machine's published score", () => {
  it("keeps the numbers as published under the machine's id, with one record", () => {
    const result = changed(declare(emptyScores(), "PC-1", LAPTOP));
    expect(result.store).toEqual({ v: 1, scores: { "PC-1": LAPTOP } });
    expect(result.line).toBe(
      "ok PC-1 已填上公布的跑分：單核 2140、全部核心 10600（Intel Core i7-13700H，20 執行緒）",
    );
    expect(result.records).toEqual([
      {
        kind: "machine.score_declared",
        topic: null,
        before: "",
        after: JSON.stringify(LAPTOP),
        text:
          "機器 PC-1 填上公布的跑分：單核 2140、全部核心 10600（Intel Core i7-13700H，20 執行緒），" +
          "2026-12-16 查，來源 https://browser.geekbench.com/processors/intel-core-i7-13700h",
      },
    ]);
  });

  it("changes nothing when the same score is declared again, in any field order", () => {
    const store = storeOf({ "PC-1": LAPTOP });
    const again = Object.fromEntries(Object.entries(LAPTOP).toReversed());
    expect(declare(store, "PC-1", again)).toEqual({
      ok: true,
      changed: false,
      store,
      line: "ok PC-1 公布的跑分沒有變",
    });
  });

  it("replaces an earlier score, keeping what it was in the record, and leaves the others", () => {
    const store = storeOf({ "PC-1": LAPTOP, "PC-2": DESKTOP });
    const result = changed(declare(store, "PC-1", { ...LAPTOP, multi: 12_000 }));
    expect(result.store.scores).toEqual({ "PC-1": { ...LAPTOP, multi: 12_000 }, "PC-2": DESKTOP });
    expect(result.records[0].before).toBe(JSON.stringify(LAPTOP));
    expect(store.scores["PC-1"]).toEqual(LAPTOP);
  });

  it("keeps a score for a machine the report does not have, and says so", () => {
    const listed = reported({ id: "PC-1" }, { id: "PC-2" });
    const result = changed(declare(emptyScores(), "PC-9", LAPTOP, listed));
    expect(Object.keys(result.store.scores)).toEqual(["PC-9"]);
    expect(result.line).toContain(
      "；aggregator 的回報裡現在沒有 PC-9（有的是 PC-1、PC-2），先留著，有這台時才會顯示；" +
        "id 打錯的話用 machine score PC-9 --clear 拿掉",
    );
    const again = declare(result.store, "PC-9", LAPTOP, NO_MACHINES);
    expect(again.line).toBe(
      "ok PC-9 公布的跑分沒有變；aggregator 的回報裡現在沒有 PC-9，先留著，有這台時才會顯示；" +
        "id 打錯的話用 machine score PC-9 --clear 拿掉",
    );
  });

  it("says when the machine's own measured score is the one shown", () => {
    const measured = reported({ id: "PC-1", threads: 8, score: { single: 500, multi: 4000 } });
    expect(changed(declare(emptyScores(), "PC-1", LAPTOP, measured)).line).toMatch(
      /；回報裡有這台自己量的分數，卡片照那個$/,
    );
  });

  it("takes a machine id that names a built-in property as any other", () => {
    for (const id of ["__proto__", "constructor", "toString"]) {
      const store = changed(declare(emptyScores(), id, LAPTOP)).store;
      expect(Object.keys(store.scores)).toEqual([id]);
      const reread = parseScores(JSON.parse(JSON.stringify(store)));
      expect(Object.entries(reread.scores)).toEqual([[id, LAPTOP]]);
      expect(declare(reread, id, LAPTOP)).toMatchObject({ ok: true, changed: false });
      expect(changed(changeScore(reread, { id, clear: true }, PC)).store).toEqual(emptyScores());
      expect(changeScore(emptyScores(), { id, clear: true }, PC)).toMatchObject({
        ok: true,
        changed: false,
      });
    }
  });

  it("refuses one more machine past the limit, but still changes one it has", () => {
    const full = storeOf(
      Object.fromEntries(Array.from({ length: DECLARED_MAX }, (_, at) => [`M${at}`, LAPTOP])),
    );
    const last = storeOf(Object.fromEntries(Object.entries(full.scores).slice(1)));
    expect(declare(last, "PC-1", LAPTOP)).toMatchObject({ ok: true, changed: true });
    expect(declare(full, "PC-1", LAPTOP)).toEqual({
      ok: false,
      code: "refused",
      line:
        `已經有 ${DECLARED_MAX} 台機器填了跑分，沒有填上。` +
        "先用 machine score <機器 id> --clear 拿掉不用的（在 data/myshape/machine-scores.json）。",
    });
    expect(declare(full, "M3", DESKTOP)).toMatchObject({ ok: true, changed: true });
  });
});

describe("a request that is not whole", () => {
  const refusal = (args: Record<string, unknown>): string => {
    const store = storeOf({ "PC-1": DESKTOP });
    const result = changeScore(store, args, PC);
    expect(result).toMatchObject({ ok: false, code: "usage" });
    expect(store).toEqual(storeOf({ "PC-1": DESKTOP }));
    return result.line;
  };
  const text = (change: Record<string, unknown>): string =>
    refusal({ id: "PC-1", text: JSON.stringify({ ...LAPTOP, ...change }) });
  const accepted = (change: Record<string, unknown>): void => {
    expect(declare(emptyScores(), "PC-1", { ...LAPTOP, ...change })).toMatchObject({ ok: true });
  };

  it("is refused without a usable machine id", () => {
    const line = "machine score 需要機器 id（aggregator 回報裡那台的 id）。";
    for (const id of [undefined, 7, "", "two words", "-x", "a\nb", "機器", "A".repeat(129)])
      expect(refusal({ id, text: JSON.stringify(LAPTOP) })).toBe(line);
  });

  it("is refused unless it gives a text or asks to clear, not both", () => {
    const line = "machine score 要有跑分的 JSON 或 --clear，兩者擇一。";
    expect(refusal({ id: "PC-1" })).toBe(line);
    expect(refusal({ id: "PC-1", text: 7 })).toBe(line);
    expect(refusal({ id: "PC-1", clear: "yes" })).toBe(line);
    expect(refusal({ id: "PC-1", clear: false, text: JSON.stringify(LAPTOP) })).toBe(line);
    expect(refusal({ id: "PC-1", clear: true, text: JSON.stringify(LAPTOP) })).toBe(line);
  });

  it("is refused when it is too long, before it is read", () => {
    const fits = JSON.stringify(LAPTOP).padEnd(SCORE_BYTES_MAX, " ");
    expect(changeScore(emptyScores(), { id: "PC-1", text: fits }, PC)).toMatchObject({ ok: true });
    const line = `跑分的 JSON 最多 ${SCORE_BYTES_MAX} 位元組。`;
    expect(refusal({ id: "PC-1", text: `${fits} ` })).toBe(line);
    // Counted in bytes: these are three each.
    expect(refusal({ id: "PC-1", text: "字".repeat(SCORE_BYTES_MAX / 2) })).toBe(line);
  });

  it("is refused when it is not one JSON object with only the six fields", () => {
    for (const bad of ["", "{", "2140"]) refusal({ id: "PC-1", text: bad });
    expect(refusal({ id: "PC-1", text: "{" })).toBe("跑分不是合格的 JSON。");
    const line =
      "跑分要是一個 JSON 物件，欄位就是 single、multi、threads、cpu、source、date 這六個。";
    for (const bad of ["null", "[]", '"x"', "7"])
      expect(refusal({ id: "PC-1", text: bad })).toBe(line);
    expect(text({ note: "x" })).toBe(line);
    expect(text({ cores: 14 })).toBe(line);
  });

  it("holds the two scores to positive numbers the board can keep", () => {
    for (const field of ["single", "multi"] as const) {
      const line = `${field} 要是大於 0、最多 ${VALUE_MAX} 的數字。`;
      for (const bad of [undefined, null, "2140", 0, -1, VALUE_MAX + 1, true, [2140]])
        expect(text({ [field]: bad })).toBe(line);
      expect(refusal({ id: "PC-1", text: `{"single":1,"multi":2,"${field}":1e999}` })).toBe(line);
    }
    accepted({ single: 0.5 });
    accepted({ single: VALUE_MAX, multi: VALUE_MAX });
  });

  it("holds the chip's threads to a whole number", () => {
    const line = `threads 要是 1 到 ${CHIP_THREADS_MAX} 的整數（晶片規格的執行緒數）。`;
    for (const bad of [undefined, null, "20", 0, -1, 1.5, CHIP_THREADS_MAX + 1])
      expect(text({ threads: bad })).toBe(line);
    accepted({ threads: 1 });
    accepted({ threads: CHIP_THREADS_MAX });
  });

  it("refuses a multi-core score below the single-core one, except for a chip of one thread", () => {
    const line = "multi 比 single 小：看看兩個是不是填反了。";
    expect(text({ multi: 2139 })).toBe(line);
    expect(text({ multi: 2139, threads: 2 })).toBe(line);
    accepted({ multi: 2140 });
    accepted({ multi: 2139, threads: 1 });
  });

  it("holds the CPU's name to one plain line", () => {
    const line = `cpu 要是 CPU 的名稱，一行，最多 ${NAME_MAX} 個字。`;
    for (const bad of [undefined, 7, "", "  ", "a\nb", "a\u001b[31m", "a\u202eb"])
      expect(text({ cpu: bad })).toBe(line);
    expect(text({ cpu: "c".repeat(NAME_MAX + 1) })).toBe(line);
    accepted({ cpu: "c".repeat(NAME_MAX) });
    expect(
      changed(declare(emptyScores(), "PC-1", { ...LAPTOP, cpu: "  Intel  " })).store.scores["PC-1"]
        ?.cpu,
    ).toBe("Intel");
  });

  it("holds the source to an https address the page can show as a link", () => {
    const line = `source 要是 https:// 開頭的網址，只用 ASCII 字元、不帶帳號密碼，最多 ${SOURCE_MAX} 個字。`;
    const bad = [
      undefined,
      7,
      "",
      "geekbench.com",
      "http://browser.geekbench.com/v6/cpu/1",
      "javascript:alert(1)",
      "data:text/html,https://a.example",
      " https://a.example",
      "https://a.example/x y",
      "https://a.example/\n",
      'https://a.example/"onclick=x',
      "https://a.example/<b>",
      "https://a.example/機器",
      "https://",
      "https:///a.example",
      "https://a.example:99999/",
      "https://user@a.example/",
      "https://user:pass@a.example/",
      "https://:pass@a.example/",
      "see https://a.example",
    ];
    for (const source of bad) expect(text({ source }), String(source)).toBe(line);
    const long = (length: number): string => "https://a.example/".padEnd(length, "x");
    expect(text({ source: long(SOURCE_MAX + 1) })).toBe(line);
    accepted({ source: long(SOURCE_MAX) });
    accepted({ source: "https://a.example/search?q=i7-13700H&page=2#top" });
  });

  it("holds the date to a real calendar date", () => {
    const line = "date 要是查到的那一天，寫成 YYYY-MM-DD。";
    for (const bad of [undefined, 20_261_216, "", "2026-2-1", "2026-02-30", "2026-12-16T00:00:00Z"])
      expect(text({ date: bad })).toBe(line);
    accepted({ date: "2028-02-29" });
  });
});

describe("taking a declared score away", () => {
  it("removes only that machine's, with a record of what it was", () => {
    const store = storeOf({ "PC-1": LAPTOP, "PC-2": DESKTOP });
    const result = changed(changeScore(store, { id: "PC-1", clear: true }, PC));
    expect(result.store).toEqual(storeOf({ "PC-2": DESKTOP }));
    expect(result.line).toBe("ok PC-1 公布的跑分已拿掉");
    expect(result.records).toEqual([
      {
        kind: "machine.score_cleared",
        topic: null,
        before: JSON.stringify(LAPTOP),
        after: "",
        text: "機器 PC-1 公布的跑分拿掉了",
      },
    ]);
  });

  it("changes nothing for a machine without one", () => {
    const store = storeOf({ "PC-2": DESKTOP });
    expect(changeScore(store, { id: "PC-1", clear: true }, NO_MACHINES)).toEqual({
      ok: true,
      changed: false,
      store,
      line: "ok PC-1 本來就沒有填上的跑分",
    });
  });
});

describe("the stored scores", () => {
  it("read back as they were written, unknown fields left out", () => {
    const raw = { v: 1, outbox: [], scores: { "PC-1": { ...LAPTOP, later: true } } };
    expect(parseScores(raw)).toEqual(storeOf({ "PC-1": LAPTOP }));
  });

  it("skip an entry that is not whole or has no usable id, and keep the others", () => {
    const scores = {
      "PC-1": LAPTOP,
      "bad id": LAPTOP,
      TEXT: "x",
      ZERO: { ...LAPTOP, single: 0 },
      LINK: { ...LAPTOP, source: "javascript:alert(1)" },
    };
    expect(parseScores({ v: 1, scores })).toEqual(storeOf({ "PC-1": LAPTOP }));
    expect(parseScores({ v: 1 })).toEqual(emptyScores());
    expect(parseScores({ v: 1, scores: [LAPTOP] })).toEqual(emptyScores());
  });

  it("are refused as a file when they are not version 1", () => {
    for (const raw of [[], "x", {}, { v: 2, scores: {} }])
      expect(() => parseScores(raw)).toThrow("expected an object with v: 1");
  });
});

describe("the score a machine's card gets", () => {
  const scoresOf = (machines: Machines, scores: Record<string, DeclaredScore>) => {
    const joined = withDeclared(machines, scores);
    if (joined.kind !== "ok") throw new Error(`expected ok, got ${joined.kind}`);
    return joined.machines.map((machine) => machine.score);
  };

  it("is the declared one of the same id, published and marked, estimated below the chip's threads", () => {
    const machines = reported(
      { id: "WSL", threads: 8 },
      { id: "WHOLE", threads: 20 },
      { id: "UNKNOWN", threads: null },
      { id: "NONE", threads: 8 },
    );
    const [wsl, whole, unknown, none] = scoresOf(machines, {
      WSL: LAPTOP,
      WHOLE: LAPTOP,
      UNKNOWN: LAPTOP,
      GONE: LAPTOP,
    });
    expect(wsl).toEqual({
      single: 2140,
      multi: multiAt(LAPTOP, 8).multi,
      threads: 20,
      measured_epoch: null,
      published: { ...LAPTOP, estimated: true },
    });
    expect(whole).toMatchObject({ multi: 10600, published: { ...LAPTOP, estimated: false } });
    expect(unknown).toMatchObject({ multi: 10600, published: { estimated: false } });
    expect(none).toBeNull();
  });

  it("estimates from the machine's threads, not from those the work may use", () => {
    const machines = parseMachines({
      v: 1,
      machines: [{ id: "A", label: "A", resources: { threads: 20, usable_threads: 4 } }],
    });
    expect(scoresOf(machines, { A: LAPTOP })[0]?.published?.estimated).toBe(false);
  });

  it("is the measured one when the report has it, and the declared one while that is empty", () => {
    const measured = { single: 500, multi: 4000, threads: 8, measured_epoch: 5 };
    const machines = reported(
      { id: "OWN", threads: 8, score: measured },
      { id: "EMPTY", threads: 8, score: { single: 0, multi: 0, threads: 8, measured_epoch: 0 } },
    );
    const [own, empty] = scoresOf(machines, { OWN: LAPTOP, EMPTY: LAPTOP });
    expect(own).toEqual(measured);
    expect(empty?.published?.cpu).toBe(LAPTOP.cpu);
  });

  it("never comes from a property every object has", () => {
    const machines = reported({ id: "constructor" }, { id: "__proto__" }, { id: "toString" });
    expect(scoresOf(machines, {})).toEqual([null, null, null]);
  });

  it("leaves a report without usable machines as it is", () => {
    expect(withDeclared(NO_MACHINES, { A: LAPTOP })).toBe(NO_MACHINES);
    const unreadable = parseMachines({ v: 9 });
    expect(withDeclared(unreadable, { A: LAPTOP })).toBe(unreadable);
  });
});
