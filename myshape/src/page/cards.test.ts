import { describe, expect, it } from "vitest";
import type { TodoView, TurnView } from "#board/view.js";
import { waitingCount } from "./cards.js";
import { snoozeKey } from "./snooze.js";
import type { WriteView } from "./state.js";

function todo(task: string, state: string, topic: string | null = "gpu"): TodoView {
  return { task, state, topic } as unknown as TodoView;
}

function turn(key: string, topic: string | null = "gpu"): TurnView {
  return { kind: "hold", key, topic };
}

function write(id: string, state: string): WriteView {
  return { id, state } as unknown as WriteView;
}

describe("the count on the 待辦 tab", () => {
  it("is zero when nothing waits on the captain", () => {
    expect(waitingCount({ todos: [], turns: [], writes: [] }, new Map())).toBe(0);
  });

  it("counts hands-on items still to do, every decision card and the writes that did not arrive", () => {
    const view = {
      todos: [todo("k1", "open"), todo("k2", "failed", null), todo("k3", "claimed")],
      turns: [turn("main\th1"), turn("bill", null), turn("main\th2")],
      writes: [
        write("w1", "failed"),
        write("w2", "undelivered"),
        write("w3", "unknown"),
        write("w4", "delivered"),
        write("w5", "ignored"),
        write("w6", "retrying"),
      ],
    };
    expect(waitingCount(view, new Map())).toBe(2 + 3 + 3);
  });

  it("leaves out a card put off, and counts it again once it is back", () => {
    const view = {
      todos: [todo("k1", "open"), todo("k2", "open")],
      turns: [turn("main\th1"), { kind: "close" as const, key: "bill", topic: "bill" }],
      writes: [write("w1", "failed")],
    };
    const off = new Map([
      [snoozeKey("todo", "k1"), 1],
      [snoozeKey("hold", "main\th1"), 1],
      [snoozeKey("close", "bill"), 1],
    ]);
    expect(waitingCount(view, off)).toBe(1 + 0 + 1);
    expect(waitingCount(view, new Map())).toBe(2 + 2 + 1);
  });
});
