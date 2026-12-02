import { describe, expect, it } from "vitest";
import { socketIsFile, socketPath } from "./layout.js";

describe("socketPath", () => {
  it("is board.sock in the runtime directory off Windows", () => {
    expect(socketPath("/h/state/myshape", "linux")).toBe("/h/state/myshape/board.sock");
    expect(socketPath("/h/state/myshape", "darwin")).toBe("/h/state/myshape/board.sock");
  });

  it("is a named pipe on Windows, one per runtime directory", () => {
    const one = socketPath("C:\\h\\state\\myshape", "win32");
    const other = socketPath("C:\\g\\state\\myshape", "win32");
    expect(one).toMatch(/^\\\\\.\\pipe\\myshape-board-[0-9a-f]{32}$/);
    expect(other).not.toBe(one);
    expect(socketPath("C:\\h\\state\\myshape", "win32")).toBe(one);
  });
});

describe("socketIsFile", () => {
  it("says a Unix socket path is a file and a named pipe is not", () => {
    expect(socketIsFile("/h/state/myshape/board.sock")).toBe(true);
    expect(socketIsFile("\\\\.\\pipe\\myshape-board-0123")).toBe(false);
  });
});
