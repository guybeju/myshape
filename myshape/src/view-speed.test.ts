// How fast the board takes in what every home posted and answers a page's
// poll, on a board the size of a busy live one (page/live-size.test-helper.ts).
// The board builds its view anew for each poll (api.ts, board-server.ts), and
// every open page polls every 5 seconds.
//
// The budget, and why: VIEW_MS, the median time to build the view after a
// burst from every home and to write a page's reply (the whole view, or one
// topic's). A page's 5-second poll and a click both wait behind it on the
// board's one thread: 100 ms keeps a click's own request near instant while a
// burst comes in. The budget is checked only when times count
// (speed.test-helper.ts timesUncounted).
import { describe, expect, it } from "vitest";
import { stateView } from "./api.js";
import { liveSizeInput } from "./page/live-size.test-helper.js";
import { buildView } from "./view.js";
import { median, timesUncounted } from "./speed.test-helper.js";

const VIEW_MS = 100;
/** Lines every home posts in a round: far above the few a minute they post. */
const BURST = 50;
const ROUNDS = 6;

describe("the board, while every home posts at once", () => {
  it("takes each round in and writes a page's reply within its budget, every line in it", () => {
    const times: number[] = [];
    for (let round = 1; round <= ROUNDS; round += 1) {
      const input = liveSizeInput(round, BURST);
      const start = performance.now();
      const view = buildView(input) as unknown as Record<string, unknown>;
      const whole = JSON.stringify(stateView(view, null));
      const lean = JSON.stringify(stateView(view, "topic-1"));
      times.push(performance.now() - start);
      const posted = (view["updates"] as { text: string }[]).filter((update) =>
        update.text.startsWith("update "),
      );
      expect(posted.length).toBe(input.homes.length * round * BURST);
      expect(lean.length).toBeLessThan(whole.length);
    }
    const untimed = timesUncounted();
    if (untimed === null) expect(median(times)).toBeLessThanOrEqual(VIEW_MS);
    process.stdout.write(
      `view-speed: median ${median(times).toFixed(1)} ms, rounds ${times.map((ms) => ms.toFixed(0)).join(" ")}${untimed === null ? "" : `, not checked: ${untimed}`}\n`,
    );
  });
});
