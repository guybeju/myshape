import { describe, expect, it } from "vitest";
import { liveSizeView } from "./live-size.test-helper.js";
import { withAgentTopic, withMove } from "./optimistic.js";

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
});
