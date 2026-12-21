// The two forms of a command that reads its text from stdin or clears it.
import { describe, expect, it } from "vitest";
import { stdinArgs } from "./stdin-args.js";

const usage = (): never => {
  throw new Error("usage");
};
const unread = (): string => {
  throw new Error("stdin was read");
};

describe("a command that takes - or --clear", () => {
  it("reads stdin for -, and not for --clear, naming what it is about", () => {
    expect(stdinArgs("topic", ["sync", "-"], false, { read: () => "text\n", usage })).toEqual({
      topic: "sync",
      text: "text\n",
    });
    expect(stdinArgs("id", ["PC-1"], true, { read: unread, usage })).toEqual({
      id: "PC-1",
      clear: true,
    });
  });

  it("is a usage error in any other form, with stdin left alone", () => {
    const forms: [string[], boolean][] = [
      [[], false],
      [[], true],
      [["sync"], false],
      [["sync", "text"], false],
      [["sync", "-", "more"], false],
      [["sync", "-"], true],
    ];
    for (const [words, clear] of forms)
      expect(() => stdinArgs("topic", words, clear, { read: unread, usage })).toThrow("usage");
  });
});
