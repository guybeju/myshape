import { describe, expect, it } from "vitest";

import { quotaUntil } from "./quota-wait.js";

const NOW = 1_000_000_000;
const MINUTE = 60_000;

describe("how long dispatching stops for the quota", () => {
  it.each([
    ["no time: 30 minutes", null, NOW + 30 * MINUTE],
    ["a time far off: until then", NOW + 45 * MINUTE, NOW + 45 * MINUTE],
    ["a time in under 10 minutes: 10 minutes", NOW + 9 * MINUTE, NOW + 10 * MINUTE],
    ["a time past: 10 minutes", NOW - MINUTE, NOW + 10 * MINUTE],
    ["the time 0, which is past too: 10 minutes", 0, NOW + 10 * MINUTE],
  ])("given %s", (_, resetsAtMs, untilMs) => {
    expect(quotaUntil(resetsAtMs, NOW)).toBe(untilMs);
  });
});
