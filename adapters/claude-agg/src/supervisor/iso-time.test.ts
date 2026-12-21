import { expect, it } from "vitest";

import { isoTime } from "./iso-time.js";

it("writes a time to the second, in UTC", () => {
  expect(isoTime(Date.parse("2026-11-27T02:10:00.987Z"))).toBe("2026-11-27T02:10:00Z");
});
