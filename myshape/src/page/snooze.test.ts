import { describe, expect, it } from "vitest";
import { snoozeEnded, snoozeKey, snoozedAt } from "./snooze.js";

const BACK = "2026-12-03T10:00:00.000Z";
const BACK_MS = Date.parse(BACK);
const view = {
  snoozes: [
    { kind: "todo" as const, key: "k1", until: BACK },
    { kind: "hold" as const, key: "main\th1", until: "2026-12-05T10:00:00.000Z" },
  ],
};

describe("the cards put off", () => {
  it("are put off until the moment they come back, and not from then on", () => {
    expect([...snoozedAt(view, BACK_MS - 1).keys()]).toEqual([
      snoozeKey("todo", "k1"),
      snoozeKey("hold", "main\th1"),
    ]);
    expect(snoozedAt(view, BACK_MS - 1).get(snoozeKey("todo", "k1"))).toBe(BACK_MS);
    expect([...snoozedAt(view, BACK_MS).keys()]).toEqual([snoozeKey("hold", "main\th1")]);
    expect(snoozedAt({ snoozes: [] }, BACK_MS).size).toBe(0);
  });

  it("tell the page to redraw once one comes back between two looks", () => {
    expect(snoozeEnded(view, BACK_MS - 5000, BACK_MS - 1)).toBe(false);
    expect(snoozeEnded(view, BACK_MS - 5000, BACK_MS)).toBe(true);
    expect(snoozeEnded(view, BACK_MS, BACK_MS + 5000)).toBe(false);
    expect(snoozeEnded({ snoozes: [] }, 0, BACK_MS)).toBe(false);
  });

  it("are named by their kind and key", () => {
    expect(snoozeKey("stall", "web")).toBe("stall\tweb");
  });
});
