import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeStaleTemps } from "./files.js";
import { boardPaths } from "./layout.js";
import {
  PIPE_KEY_NAME,
  endpointOf,
  newPipeKey,
  pipeName,
  readPipeKey,
  removeOwnPipeKey,
  removePipeKey,
  socketPath,
} from "./pipe.js";

const PIPE = /^\\\\\.\\pipe\\myshape-board-[0-9a-f]{32}$/;

let dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-pipe-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe("socketPath", () => {
  it("is board.sock in the runtime directory off Windows", () => {
    expect(socketPath("/h/state/myshape", "linux")).toBe("/h/state/myshape/board.sock");
    expect(socketPath("/h/state/myshape", "darwin")).toBe("/h/state/myshape/board.sock");
  });

  it("is the named pipe of the home's key on Windows", () => {
    const dir = tempDir();
    const made = newPipeKey(path.join(dir, PIPE_KEY_NAME));
    const key = fs.readFileSync(path.join(dir, PIPE_KEY_NAME), "utf8").trim();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(made.key).toBe(key);
    const pipe = made.pipe;
    expect(pipe).toBe(pipeName(key));
    expect(endpointOf(dir, "win32")).toEqual({ socket: pipe, key });
    expect(socketPath(dir, "win32")).toBe(pipe);
    expect(socketPath(dir, "win32")).toMatch(PIPE);
    expect(socketPath(dir, "win32")).not.toContain(key);
  });

  it("names a pipe nobody listens on while the home has no key", () => {
    const dir = tempDir();
    const one = socketPath(dir, "win32");
    expect(one).toMatch(PIPE);
    expect(socketPath(dir, "win32")).not.toBe(one);
    expect(endpointOf(dir, "win32").key).toBeNull();
  });

  it("has no key off Windows, even when the runtime directory holds one", () => {
    const dir = tempDir();
    newPipeKey(path.join(dir, PIPE_KEY_NAME));
    expect(endpointOf(dir, "linux")).toEqual({
      socket: path.posix.join(dir, "board.sock"),
      key: null,
    });
  });
});

describe("newPipeKey and removePipeKey", () => {
  it("give each start a new pipe and leave no key or temporary file at stop", () => {
    const dir = tempDir();
    const file = path.join(dir, PIPE_KEY_NAME);
    const first = newPipeKey(file).pipe;
    expect(socketPath(dir, "win32")).toBe(first);
    expect(newPipeKey(file).pipe).not.toBe(first);
    expect(socketPath(dir, "win32")).not.toBe(first);
    removePipeKey(file);
    expect(fs.readdirSync(dir)).toEqual([]);
    removePipeKey(file);
  });

  it("writes through the temporary file a start sweeps up after a crash", () => {
    const dir = tempDir();
    const file = path.join(dir, PIPE_KEY_NAME);
    fs.writeFileSync(`${file}.tmp-4242`, "half a key");
    newPipeKey(file);
    expect(removeStaleTemps(dir)).toEqual([`${PIPE_KEY_NAME}.tmp-4242`]);
    expect(fs.readdirSync(dir)).toEqual([PIPE_KEY_NAME]);
  });

  it("reads back only a key of 64 hex characters", () => {
    const dir = tempDir();
    const file = path.join(dir, PIPE_KEY_NAME);
    expect(readPipeKey(dir)).toBeNull();
    const { key } = newPipeKey(file);
    expect(readPipeKey(dir)).toBe(key);
    fs.writeFileSync(file, "not a key\n");
    expect(readPipeKey(dir)).toBeNull();
  });

  it("removes at stop only the key the stopping board made", () => {
    const dir = tempDir();
    const file = path.join(dir, PIPE_KEY_NAME);
    const own = newPipeKey(file).key;
    // A board that never became the board made no key, so leaves the one there.
    expect(removeOwnPipeKey(dir, null)).toBe(false);
    expect(removeOwnPipeKey(dir, undefined)).toBe(false);
    expect(readPipeKey(dir)).toBe(own);
    // A later board's key is not this one's to take.
    const later = newPipeKey(file).key;
    expect(removeOwnPipeKey(dir, own)).toBe(false);
    expect(readPipeKey(dir)).toBe(later);
    expect(removeOwnPipeKey(dir, later)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(removeOwnPipeKey(dir, later)).toBe(false);
  });

  it("is the file boardPaths names in the runtime directory", () => {
    const paths = boardPaths({ state: "/s", data: "/d", config: "/c" });
    expect(paths.pipeKey).toBe(path.join(paths.runtimeDir, PIPE_KEY_NAME));
  });
});

describe("pipeName", () => {
  it("gives each key its own pipe", () => {
    expect(pipeName("a".repeat(64))).not.toBe(pipeName("b".repeat(64)));
    expect(pipeName("a".repeat(64))).toBe(pipeName("a".repeat(64)));
  });
});
