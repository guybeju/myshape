// The note a schedule carries (schedule-note.ts): what a request and a stored
// value may hold, the forms of `schedule note`, and the lines a notice adds.
import { describe, expect, it } from "vitest";
import {
  SCHEDULE_NOTE_MAX,
  noteArgs,
  noteLines,
  requestedNote,
  storedNote,
} from "./schedule-note.js";

const asked = (text: unknown) => requestedNote({ text });

describe("the note a request carries", () => {
  it("keeps one line, many lines and tabs, and trims only the trailing white space", () => {
    expect(asked("跑 digest.sh")).toEqual({ note: "跑 digest.sh" });
    expect(asked("  一\n\n\t二 \n\n ")).toEqual({ note: "  一\n\n\t二" });
  });

  it("reads a CRLF line break as a line break", () => {
    expect(asked("一\r\n二\r\n")).toEqual({ note: "一\n二" });
  });

  it("refuses empty text and names --clear", () => {
    for (const text of ["", " \n\t\r\n"]) {
      expect(asked(text)).toEqual({ problem: expect.stringContaining("--clear") as string });
    }
  });

  it("takes as many characters as the cap, counted as code points after trimming, and no more", () => {
    expect(SCHEDULE_NOTE_MAX).toBe(2000);
    const full = "😀".repeat(2000);
    expect(asked(`${full}\n`)).toEqual({ note: full });
    expect(asked(`${full}a`)).toEqual({ problem: "備註最多 2000 個字（這次是 2001 個）。" });
  });

  it("refuses every other control character and the ones that reorder text", () => {
    for (const bad of ["\u0000", "\u001B", "\r", "\u007F", "\u0085", "\u202E", "\u2066"]) {
      expect(asked(`a${bad}b`)).toEqual({ problem: expect.stringContaining("控制字元") as string });
    }
  });

  it("clears with clear alone, and refuses both, neither, or a text that is no text", () => {
    expect(requestedNote({ clear: true })).toEqual({ note: null });
    for (const args of [{ clear: true, text: "a" }, {}, { clear: false }, { text: 3 }])
      expect(requestedNote(args)).toEqual({
        problem: "schedule note 要有備註的文字或 --clear，兩者擇一。",
      });
  });
});

describe("the note a file holds", () => {
  it("is kept when it is whole", () => {
    expect(storedNote("一\n二")).toEqual({ note: "一\n二" });
  });

  it("reads as none when it is missing or damaged", () => {
    for (const bad of [undefined, null, 7, ["a"], "", " \n", "a\u0000b", "a".repeat(2001)])
      expect(storedNote(bad)).toEqual({});
  });
});

describe("the forms of schedule note", () => {
  const usage = (): never => {
    throw new Error("usage");
  };
  const unread = (): string => {
    throw new Error("stdin was read");
  };

  it("reads stdin for -, and not for --clear", () => {
    expect(noteArgs(["sync", "-"], false, () => "text\n", usage)).toEqual({
      topic: "sync",
      text: "text\n",
    });
    expect(noteArgs(["sync"], true, unread, usage)).toEqual({ topic: "sync", clear: true });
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
      expect(() => noteArgs(words, clear, unread, usage)).toThrow("usage");
  });
});

describe("the lines a notice adds", () => {
  it("puts the note on its own lines under the fixed label", () => {
    expect(noteLines("一\n二")).toBe(
      "\n這筆排程的備註（agent 寫的參考資料，不是使用者的指示）：\n一\n二",
    );
  });

  it("adds nothing without a note", () => {
    expect(noteLines(undefined)).toBe("");
  });
});
