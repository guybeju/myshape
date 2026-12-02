import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PIPE_KEY_NAME,
  newPipeKey,
  pipeName,
  removePipeKey,
  socketIsFile,
  socketPath,
} from "./layout.js";

const PIPE = /^\\\\\.\\pipe\\myshape-board-[0-9a-f]{32}$/;

describe("socketPath", () => {
  it("is board.sock in the runtime directory off Windows", () => {
    expect(socketPath("/h/state/myshape", "linux")).toBe("/h/state/myshape/board.sock");
    expect(socketPath("/h/state/myshape", "darwin")).toBe("/h/state/myshape/board.sock");
  });

  it("is the named pipe of the home's key on Windows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-layout-"));
    newPipeKey(dir);
    const key = fs.readFileSync(path.join(dir, PIPE_KEY_NAME), "utf8").trim();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(socketPath(dir, "win32")).toBe(pipeName(key));
    expect(socketPath(dir, "win32")).toMatch(PIPE);
    expect(socketPath(dir, "win32")).not.toContain(key);
  });

  it("names a pipe nobody listens on while the home has no key", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-layout-"));
    const one = socketPath(dir, "win32");
    expect(one).toMatch(PIPE);
    expect(socketPath(dir, "win32")).not.toBe(one);
  });
});

describe("newPipeKey and removePipeKey", () => {
  it("give each start a new pipe and leave no key or temporary file at stop", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-layout-"));
    newPipeKey(dir);
    const first = socketPath(dir, "win32");
    expect(socketPath(dir, "win32")).toBe(first);
    newPipeKey(dir);
    expect(socketPath(dir, "win32")).not.toBe(first);
    removePipeKey(dir);
    expect(fs.readdirSync(dir)).toEqual([]);
    removePipeKey(dir);
  });
});

describe("pipeName", () => {
  it("gives each key its own pipe", () => {
    expect(pipeName("a".repeat(64))).not.toBe(pipeName("b".repeat(64)));
    expect(pipeName("a".repeat(64))).toBe(pipeName("a".repeat(64)));
  });
});

describe("socketIsFile", () => {
  it("says a Unix socket path is a file and a named pipe is not", () => {
    expect(socketIsFile("/h/state/myshape/board.sock")).toBe(true);
    expect(socketIsFile("\\\\.\\pipe\\myshape-board-0123")).toBe(false);
  });
});
