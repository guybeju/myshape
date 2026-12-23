import { afterEach, describe, expect, it, vi } from "vitest";
import { ROUTES, createApi, stateView } from "./api.js";
import type { ApiHost } from "./api.js";
import { PC_ONLY_ROUTES } from "./http.js";
import { ConfirmStore, bindingOf } from "./confirm.js";
import { emptyState } from "./topics.js";

/** A host whose every route can run to its end, recording the board operations it reaches. */
function recordingHost(ops: string[], snoozes: Record<string, unknown>[] = []): ApiHost {
  return {
    bootId: "boot",
    version: () => "1",
    view: () => ({}),
    touch: () => undefined,
    refresh: async () => undefined,
    topicOp: (op) => {
      ops.push(op);
      return { ok: true, line: "ok" };
    },
    actionContext: () => {
      throw new Error("no action context in this test");
    },
    writes: { records: new Map(), resend: () => null, ignore: () => null } as never,
    confirm: { issue: () => ({ confirm: "c-1", expires_at: 0 }), redeem: () => true } as never,
    programToConfirm: () => ({
      path: "/bin/prog",
      sha256: "a".repeat(64),
      binding_sha256: "b".repeat(64),
      roles: ["feed"],
    }),
    programConfirmed: () => undefined,
    hashtagTopics: () => [],
    scheduleOf: () => "s-1",
    resultReport: () => null,
    snoozeCard: (body) => {
      snoozes.push(body);
      if (body["days"] === 2) return { ok: false, code: "usage", line: "days 不對" };
      if (body["key"] === "gone") return { ok: false, code: "refused", line: "不在了" };
      return { ok: true, line: "已延後" };
    },
  };
}

describe("the routes that confirm a program", () => {
  it("are only the ones the remote name may never reach", async () => {
    const confirming: string[] = [];
    for (const key of Object.keys(ROUTES)) {
      const ops: string[] = [];
      const [method, route] = key.split(" ") as [string, string];
      const body = { role: "feed", confirm: "c-1" };
      await createApi(recordingHost(ops))(method, route, new URLSearchParams(), body).catch(
        () => undefined,
      );
      if (ops.includes("program-confirm")) confirming.push(route);
    }
    expect(confirming).toEqual(["programs/confirm"]);
    expect(confirming.every((route) => PC_ONLY_ROUTES.includes(route))).toBe(true);
  });
});

describe("the state reply", () => {
  const view = {
    version: "7",
    updates: [
      { topic: "a", ts: 1 },
      { topic: "b", ts: 2 },
      { topic: null, ts: 3 },
      { topic: "a", ts: 4 },
    ],
  };

  it("carries the whole view when the request names no topic", () => {
    expect(stateView(view, null)).toBe(view);
  });

  it("carries only the named topic's updates, in order, and none for the home page", () => {
    expect(stateView(view, "a")).toEqual({
      version: "7",
      updates: [view.updates[0], view.updates[3]],
    });
    expect(stateView(view, "")).toEqual({ version: "7", updates: [] });
    expect(stateView(view, "gone")).toEqual({ version: "7", updates: [] });
  });

  it("answers through the route with the same view, and nothing when the version is current", async () => {
    const host = { ...recordingHost([]), view: () => view };
    const api = createApi(host);
    const lean = await api("GET", "state", new URLSearchParams("v=&topic=b"), {});
    expect(lean.body).toEqual({
      ok: true,
      changed: true,
      version: "7",
      updates: [view.updates[1]],
    });
    const full = await api("GET", "state", new URLSearchParams("v=old"), {});
    expect(full.body).toEqual({ ok: true, changed: true, ...view });
    const same = await api("GET", "state", new URLSearchParams("v=boot:1&topic=b"), {});
    expect(same.body).toEqual({ ok: true, changed: false });
  });
});

describe("the route that puts a card off", () => {
  it("hands the press to the snooze file alone: no board operation and no write", async () => {
    const ops: string[] = [];
    const snoozes: Record<string, unknown>[] = [];
    const host = recordingHost(ops, snoozes);
    host.writes = new Proxy({} as ApiHost["writes"], {
      get: () => {
        throw new Error("a 延後 must not reach the writes");
      },
    });
    const api = createApi(host);
    const body = { kind: "todo", key: "k1", days: 1 };
    const query = new URLSearchParams();
    expect(await api("POST", "cards/snooze", query, body)).toEqual({
      status: 200,
      body: { ok: true, line: "已延後" },
    });
    expect((await api("POST", "cards/snooze", query, { ...body, days: 2 })).status).toBe(400);
    expect((await api("POST", "cards/snooze", query, { ...body, key: "gone" })).status).toBe(409);
    expect(snoozes).toEqual([body, { ...body, days: 2 }, { ...body, key: "gone" }]);
    expect(ops).toEqual([]);
  });

  it("is a POST only, like every change", async () => {
    const api = createApi(recordingHost([]));
    expect((await api("GET", "cards/snooze", new URLSearchParams(), {})).status).toBe(404);
  });
});

describe("the captain's close of an occurrence", () => {
  /** What the route handed to the board operation for `body`, and how it answered. */
  async function closing(body: Record<string, unknown>) {
    const handed: [string, unknown][] = [];
    const host = recordingHost([]);
    host.topicOp = (op, args) => {
      handed.push([op, args]);
      return { ok: true, line: "ok" };
    };
    const reply = await createApi(host)("POST", "schedules/close", new URLSearchParams(), body);
    return { reply, handed };
  }

  it("passes on the occurrence and how it ended", async () => {
    const body = { key: "s:20261130T0200Z", outcome: "done" };
    const { reply, handed } = await closing(body);
    expect(reply).toEqual({ status: 200, body: { ok: true, line: "ok" } });
    expect(handed).toEqual([["schedule-close", body]]);
  });

  it("refuses a body with any other field, before the board operation", async () => {
    const extras: Record<string, unknown>[] = [
      { link: "data/job/r.md" },
      { parts: "[]" },
      { note: "n" },
      { later_field: 1 },
      { link: undefined },
      JSON.parse('{"__proto__":{"link":"x"}}') as Record<string, unknown>,
    ];
    for (const extra of extras) {
      const body = { key: "s:20261130T0200Z", outcome: "done" };
      for (const name of Object.keys(extra))
        Object.defineProperty(body, name, { value: extra[name], enumerable: true });
      const { reply, handed } = await closing(body);
      expect(reply).toMatchObject({ status: 400, body: { error: "usage" } });
      expect(String(reply.body["message"])).toContain(String(Object.keys(extra)[0]));
      expect(handed).toEqual([]);
    }
  });
});

describe("the route that opens a linked report", () => {
  const REPORT = { name: "data/job/r.md", text: "# 週報\n", mtime: 1_795_200_000 };

  async function reading(query: string, found: ReturnType<ApiHost["resultReport"]> = REPORT) {
    const asked: [string, number | null][] = [];
    const ops: string[] = [];
    const host = recordingHost(ops);
    host.resultReport = (key, part) => {
      asked.push([key, part]);
      return found;
    };
    const reply = await createApi(host)("GET", "schedules/result", new URLSearchParams(query), {});
    expect(ops).toEqual([]);
    return { reply, asked };
  }

  it("asks for an occurrence's own report, or its part's, by key and number alone", async () => {
    const own = await reading("key=s:20261130T0200Z");
    expect(own.asked).toEqual([["s:20261130T0200Z", null]]);
    expect(own.reply).toEqual({ status: 200, body: { ok: true, report: REPORT } });
    const part = await reading("key=s:20261130T0200Z&part=12&path=/etc/passwd&name=x");
    expect(part.asked).toEqual([["s:20261130T0200Z", 12]]);
  });

  it("refuses a part that is no number the page was given", async () => {
    for (const part of ["", "0", "-1", "1.5", "01", "1e1", "100", "x", " 1", "1\n"]) {
      const { reply, asked } = await reading(`key=k&part=${encodeURIComponent(part)}`);
      expect([part, reply.status, asked]).toEqual([part, 400, []]);
    }
  });

  it("says when there is no such result, when the file is gone, and when it cannot be opened", async () => {
    expect((await reading("", null)).asked).toEqual([["", null]]);
    expect((await reading("key=k", null)).reply).toEqual({
      status: 404,
      body: { error: "not-found", message: "這一場的結果已經不在看板上了。" },
    });
    expect((await reading("key=k", { gone: true, problem: "檔案已經不在了" })).reply).toEqual({
      status: 404,
      body: { error: "gone", message: "檔案已經不在了。" },
    });
    expect((await reading("key=k", { gone: false, problem: "要是一般的檔" })).reply).toEqual({
      status: 409,
      body: { error: "refused", message: "這個檔案看板不能打開：要是一般的檔。" },
    });
  });

  it("is a GET only, and one of the routes the remote name may never reach", async () => {
    const api = createApi(recordingHost([]));
    expect((await api("POST", "schedules/result", new URLSearchParams(), {})).status).toBe(404);
    expect(PC_ONLY_ROUTES).toEqual(["programs/confirm", "schedules/result"]);
  });
});

describe("the route that answers a decision", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const HOLD = {
    id: "call-1",
    question: "派這個工作嗎？\n選項：派 | 先不要",
    origin: "",
    on_answer: "release",
    option_results: [
      { option: "派", result: { kind: "release" } },
      { option: "先不要", result: { kind: "later", days: 14 } },
    ],
  };

  /** The route on a board whose home shows `hold`, the bindings it issued codes for and the actions it sent. */
  function answering(hold: { current: unknown } = { current: HOLD }) {
    const bindings: string[] = [];
    const actions: Record<string, unknown>[] = [];
    const store = new ConfirmStore();
    const issue = store.issue.bind(store);
    store.issue = (binding) => {
      bindings.push(binding);
      return issue(binding);
    };
    const context = () => ({
      homes: [{ id: "main", report: { holds: [hold.current], topics: {}, topic_asks: {} } }],
      topics: emptyState(),
      writes: {
        submit: (write: { action: Record<string, unknown> }) => {
          actions.push(write.action);
          return { id: "w-1" };
        },
      },
    });
    const api = createApi({
      ...recordingHost([]),
      actionContext: () => context() as never,
      confirm: store,
    });
    const post = (label: string, extra: Record<string, unknown> = {}) =>
      api("POST", "holds/answer", new URLSearchParams(), {
        home: "main",
        task: "call-1",
        answer: label,
        label,
        ...extra,
      });
    return { bindings, actions, post };
  }

  /** The second step's fields, from the first step's reply. */
  const confirming = (reply: { body: unknown }): Record<string, unknown> => {
    const { confirm, until } = reply.body as Record<string, unknown>;
    return until === undefined ? { confirm } : { confirm, until };
  };

  it("binds its code to the result of the option picked and the day it names", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    const { bindings, post } = answering();
    expect((await post("派")).body).not.toHaveProperty("until");
    expect((await post("先不要")).body).toMatchObject({ until: "2026-12-30" });
    const bound = (answer: string, plan: string): string =>
      bindingOf("answer", "main", "call-1", HOLD.question, answer, plan);
    expect(bindings).toEqual([bound("派", "release"), bound("先不要", "defer:14:2026-12-30")]);
  });

  it("sends the day the first step named, also when midnight UTC passes before the second", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T23:59:30Z"));
    const { actions, post } = answering();
    const first = await post("先不要");
    vi.setSystemTime(new Date("2026-12-17T00:00:30Z"));
    expect((await post("先不要", confirming(first))).status).toBe(200);
    expect(actions).toMatchObject([{ mode: "defer", until: "2026-12-30" }]);
  });

  it("works the day out itself at the first step, whatever day the request names", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    const { bindings, post } = answering();
    for (const until of ["2099-01-01", "2026-12-17\tw-x", 14])
      expect((await post("先不要", { until })).body).toMatchObject({ until: "2026-12-30" });
    expect(new Set(bindings).size).toBe(1);
  });

  it("sends nothing for another day than the code's, or none", async () => {
    const { actions, post } = answering();
    for (const until of [{ until: "2099-01-01" }, { until: 14 }, {}]) {
      const { confirm } = confirming(await post("先不要"));
      expect((await post("先不要", { confirm, ...until })).status).toBe(409);
    }
    expect(actions).toEqual([]);
  });

  it("sends nothing when the option's days changed between the steps", async () => {
    const hold: { current: unknown } = { current: HOLD };
    const { actions, post } = answering(hold);
    const first = await post("先不要");
    const later = { option: "先不要", result: { kind: "later", days: 15 } };
    hold.current = { ...HOLD, option_results: [HOLD.option_results[0], later] };
    expect((await post("先不要", confirming(first))).status).toBe(409);
    expect(actions).toEqual([]);
  });

  it("gives an answer that is no deferral no day, whatever the request says", async () => {
    const { actions, post } = answering();
    const first = await post("派");
    await post("派", { ...confirming(first), until: "2026-12-30" });
    expect(actions).toMatchObject([{ mode: "release" }]);
    expect(actions[0]).not.toHaveProperty("until");
  });
});
