import { describe, expect, it } from "vitest";
import { ROUTES, createApi } from "./api.js";
import type { ApiHost } from "./api.js";
import { PC_ONLY_ROUTES } from "./http.js";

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
