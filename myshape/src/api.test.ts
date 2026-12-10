import { describe, expect, it } from "vitest";
import { ROUTES, createApi, stateView } from "./api.js";
import type { ApiHost } from "./api.js";
import { PC_ONLY_ROUTES } from "./http.js";

/** A host whose every route can run to its end, recording the board operations it reaches. */
function recordingHost(ops: string[]): ApiHost {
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
