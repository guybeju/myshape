import { describe, expect, it } from "vitest";
import { liveSizeView } from "./live-size.test-helper.js";
import { withAgentTopic, withMove, withSnooze } from "./optimistic.js";

describe("what the page shows of a change before the board answers", () => {
  const view = liveSizeView();

  it("files the agent under the topic, leaving the view it came from as it was", () => {
    const agent = view.agents.find((entry) => entry.topic === null);
    expect(agent).toBeDefined();
    const { home, task } = agent ?? { home: "", task: "" };
    const filed = withAgentTopic(view, home, task, "topic-3");
    const after = filed.agents.find((entry) => entry.home === home && entry.task === task);
    expect(after).toMatchObject({ topic: "topic-3", unsorted_reason: null });
    expect(agent?.topic).toBeNull();
    expect(filed.agents.length).toBe(view.agents.length);
    expect(withAgentTopic(view, "nowhere", "none", "topic-3").agents).toEqual(view.agents);
    const neighbour = view.agents.find((entry) => entry.home === home && entry.task !== task);
    const others = filed.agents.filter((entry) => entry.home !== home || entry.task !== task);
    expect(others).toEqual(
      view.agents.filter((entry) => entry.home !== home || entry.task !== task),
    );
    expect(neighbour).toBeDefined();
  });

  it("moves the topic before, after or below the others of its new queue, out of the old one", () => {
    const [first, second] = view.queues.normal;
    const moved = view.queues.high[0] ?? "";
    expect(
      withMove(view, moved, "normal", { before: first ?? "" }).queues.normal.slice(0, 2),
    ).toEqual([moved, first]);
    expect(
      withMove(view, moved, "normal", { after: first ?? "" }).queues.normal.slice(0, 3),
    ).toEqual([first, moved, second]);
    const last = withMove(view, moved, "later", { last: true });
    expect(last.queues.later.at(-1)).toBe(moved);
    expect(last.queues.high).not.toContain(moved);
    expect(view.queues.high[0]).toBe(moved);
  });

  it("puts the topic last when the topic it was placed by is gone", () => {
    const moved = view.queues.high[0] ?? "";
    expect(withMove(view, moved, "normal", { before: "gone" }).queues.normal.at(-1)).toBe(moved);
  });

  it("puts a card off for the days pressed, and brings one back on 取消延後", () => {
    const now = Date.parse("2026-12-10T08:00:00Z");
    const fresh = { ...view, snoozes: [] };
    const off = withSnooze(fresh, { kind: "todo", key: "task-a", days: 3 }, now);
    expect(off.snoozes).toEqual([
      { kind: "todo", key: "task-a", until: new Date(now + 3 * 86_400_000).toISOString() },
    ]);
    expect(fresh.snoozes).toEqual([]);
    const again = withSnooze(off, { kind: "todo", key: "task-a", days: 1 }, now);
    expect(again.snoozes.map((entry) => entry.until)).toEqual([
      new Date(now + 86_400_000).toISOString(),
    ]);
    const back = withSnooze(again, { kind: "todo", key: "task-a", days: 0 }, now);
    expect(back.snoozes).toEqual([]);
    const other = withSnooze(off, { kind: "hold", key: "task-a", days: 0 }, now);
    expect(other.snoozes).toEqual(off.snoozes);
  });

  it("gives the same view again for a view that already holds the change", () => {
    const agent = view.agents.find((entry) => entry.topic === null);
    const [first] = view.queues.normal;
    const moved = view.queues.high[0] ?? "";
    const now = Date.parse("2026-12-10T08:00:00Z");
    const changes = [
      (shown: typeof view) =>
        withAgentTopic(shown, agent?.home ?? "", agent?.task ?? "", "topic-3"),
      (shown: typeof view) => withMove(shown, moved, "normal", { before: first ?? "" }),
      (shown: typeof view) => withMove(shown, moved, "normal", { after: first ?? "" }),
      (shown: typeof view) => withMove(shown, moved, "later", { last: true }),
      (shown: typeof view) => withSnooze(shown, { kind: "todo", key: "task-a", days: 3 }, now),
      (shown: typeof view) => withSnooze(shown, { kind: "todo", key: "task-a", days: 0 }, now),
    ];
    for (const change of changes) {
      const once = change(view);
      expect(change(once)).toEqual(once);
    }
  });

  it("leaves the view as it is for a body that is not a press of 延後", () => {
    expect(withSnooze(view, { kind: "todo", key: "task-a" }, 0)).toBe(view);
    expect(withSnooze(view, { kind: "todo", days: 1 }, 0)).toBe(view);
    expect(withSnooze(view, { key: "task-a", days: 1 }, 0)).toBe(view);
  });
});
