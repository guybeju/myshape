import { describe, expect, it } from "vitest";
import { ROUTES, createApi, stateView } from "./api.js";
import type { ApiHost } from "./api.js";
import { PC_ONLY_ROUTES } from "./http.js";
import { bindingOf } from "./confirm.js";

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

describe("the route that answers a decision", () => {
  it("binds its code to the result of the option picked, so a different option needs a new code", async () => {
    const issued: string[] = [];
    const hold = {
      id: "call-1",
      question: "派這個工作嗎？\n選項：派 | 先不要",
      on_answer: "release",
      option_results: [
        { option: "派", result: { kind: "release" } },
        { option: "先不要", result: { kind: "later", days: 14 } },
      ],
    };
    const host: ApiHost = {
      ...recordingHost([]),
      actionContext: () => ({ homes: [{ id: "main", report: { holds: [hold] } }] }) as never,
      confirm: {
        issue: (binding: string) => {
          issued.push(binding);
          return { confirm: "c-1", expires_at: 0 };
        },
        redeem: () => false,
      } as never,
    };
    const ask = (label: string) =>
      createApi(host)("POST", "holds/answer", new URLSearchParams(), {
        home: "main",
        task: "call-1",
        answer: label,
        label,
      });
    await ask("派");
    await ask("先不要");
    const bound = (answer: string, plan: string): string =>
      bindingOf("answer", "main", "call-1", hold.question, answer, plan);
    expect(issued).toEqual([bound("派", "release"), bound("先不要", "defer:14")]);
  });
});
