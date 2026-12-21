/** Epoch milliseconds as a UTC ISO time to the second, as the state files and the board write it. */
export function isoTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}
