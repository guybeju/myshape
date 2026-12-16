// Test helpers: scratch board homes and the seeded generator (mulberry32) the
// property tests use, so a failing case can be replayed from its seed.

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface HomeFiles {
  topics?: unknown;
  archive?: unknown;
  hashtags?: unknown;
  schedules?: unknown;
}

const PATHS: Readonly<Record<keyof HomeFiles, readonly string[]>> = {
  topics: ["data", "topics.json"],
  archive: ["data", "topics-archive.json"],
  hashtags: ["data", "myshape", "hashtags.json"],
  schedules: ["data", "myshape", "schedules.json"],
};

/** The path of `file` in `home`. */
export function boardPath(home: string, file: keyof HomeFiles): string {
  return join(home, ...PATHS[file]);
}

/** Makes `dir` and every folder under it writable again, so what it holds can be removed. */
function allowRemoval(dir: string): void {
  chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) allowRemoval(join(dir, entry.name));
  }
}

/** Removes `path` and all it holds, a folder a failed test left read-only included. */
function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
    allowRemoval(path);
    rmSync(path, { recursive: true, force: true });
  }
}

/**
 * Removes every one of `paths` that it can, then throws one error naming each
 * it could not, so one stuck folder never leaves the rest behind.
 */
export function removeTrees(paths: readonly string[]): void {
  const failures: Error[] = [];
  for (const path of paths) {
    try {
      removeTree(path);
    } catch (error) {
      failures.push(new Error(`could not remove ${path}: ${String(error)}`, { cause: error }));
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, failures.map((failure) => failure.message).join("\n"));
  }
}

const homes: string[] = [];

/** Takes the scratch homes `writeHome` made, for the caller to remove. */
export function takeHomes(): string[] {
  return homes.splice(0);
}

/** Removes every scratch home `writeHome` made; for `afterAll`. */
export function removeHomes(): void {
  removeTrees(takeHomes());
}

/** A new scratch board home holding the given files; a string is written as is. */
export function writeHome(files: HomeFiles): string {
  const home = mkdtempSync(join(tmpdir(), "claude-agg-order-"));
  homes.push(home);
  mkdirSync(join(home, "data", "myshape"), { recursive: true });
  for (const name of Object.keys(PATHS) as (keyof HomeFiles)[]) {
    const content = files[name];
    if (content === undefined) continue;
    const text = typeof content === "string" ? content : JSON.stringify(content);
    writeFileSync(boardPath(home, name), text);
  }
  return home;
}

/** A seeded generator (mulberry32). */
export function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
