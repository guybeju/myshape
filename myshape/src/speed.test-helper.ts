// What the speed tests (page/speed.test.ts, view-speed.test.ts) share: when
// a time they take says something of the code, and the median of their runs.
import { loadavg } from "node:os";

/** The host's 1-minute load above which a time says more of the host than of the code. */
const QUIET_LOAD = 8;

/**
 * Null when times taken now count; else why they do not: a busy host, or
 * SPEED_TIMES=0, which the coverage script sets because counting every line
 * slows the code down.
 */
export function timesUncounted(): string | null {
  if (process.env["SPEED_TIMES"] === "0") return "SPEED_TIMES=0";
  const load = loadavg()[0] ?? 0;
  return load <= QUIET_LOAD ? null : `host load ${load.toFixed(1)}`;
}

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
