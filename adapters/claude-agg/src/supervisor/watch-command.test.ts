// `agg-state.mjs watch`: what add refuses (the reader's own table of values),
// what it writes, and what retire and list do. The run as a program, with the
// lock and the file, is in supervisor-entry.test.ts.

import { describe, expect, it } from "vitest";

import { WATCH_FORMS, watchCommand } from "./watch-command.js";
import {
  given,
  GIVEN,
  HEAD,
  REFUSED,
  trigger,
  watch,
  watchesFile,
  type Given,
} from "./watches.test-helper.js";

/** The arguments of `watch add` for these fields. */
function adding({ id, title, then, topic, hold_until, repo, branch, path }: Given): string[] {
  const texts = [`--title=${title}`, `--then=${then}`, `--topic=${topic}`];
  const places = [`--repo=${repo}`, `--branch=${branch}`, `--path=${path}`];
  return ["add", ...texts, `--review=${hold_until}`, ...places, "--", id];
}

describe("watch add", () => {
  it.each(REFUSED)("refuses %s, and writes nothing", (_what, field, value) => {
    const result = watchCommand(adding({ ...GIVEN, [field]: value }), undefined);
    expect(result).toEqual({ refused: expect.stringMatching(/^the watch was not added: /) });
  });

  const WITHOUT = (flag: string) => adding(GIVEN).filter((arg) => !arg.startsWith(`--${flag}=`));

  it.each([
    ["no id", adding(GIVEN).slice(0, -1)],
    ["two ids", [...adding(GIVEN), "second"]],
    ["an unknown flag", ["add", "--note=x", ...adding(GIVEN).slice(1)]],
    ["a flag without its value", ["add", "forge-look", "--title"]],
    ["two titles", ["add", "--title=x", ...adding(GIVEN).slice(1)]],
    ...["title", "then", "topic", "review", "repo", "branch", "path"].map(
      (flag): [string, string[]] => [`no --${flag}`, WITHOUT(flag)],
    ),
  ])("refuses %s with the command's form", (_what, args) => {
    expect(watchCommand(args, undefined)).toEqual({ refused: `watch takes ${WATCH_FORMS}` });
  });

  it("refuses an id that is there already", () => {
    expect(watchCommand(adding(GIVEN), watchesFile(watch()))).toEqual({
      refused: "the watch was not added: two watches have the same id",
    });
  });

  it("makes the file with its first watch", () => {
    expect(watchCommand(adding(GIVEN), undefined)).toEqual({
      out: "added the watch forge-look\n",
      save: { v: 1, next_k: 2, watches: [given(GIVEN)] },
    });
  });

  it("takes several paths, and flags apart from their values", () => {
    const { title, then, topic, hold_until, repo, branch } = GIVEN;
    const args = ["add", "forge-look", "--title", title, "--then", then, "--topic", topic];
    args.push("--review", hold_until, "--repo", repo, "--branch", branch);
    const result = watchCommand([...args, "--path", "a/", "--path", "b"], undefined);
    expect("save" in result && result.save?.watches[0]?.triggers[0]?.paths).toEqual(["a/", "b"]);
  });

  it("never uses a trigger's number again, also after its watch is retired", () => {
    const retired = watchCommand(["retire", "forge-look"], { ...watchesFile(watch()), next_k: 2 });
    if (!("save" in retired) || retired.save === undefined) throw new Error("not retired");
    expect(retired.save).toEqual({ v: 1, next_k: 2, watches: [] });
    const again = watchCommand(adding(GIVEN), retired.save);
    expect(again).toMatchObject({ save: { next_k: 3, watches: [{ triggers: [{ k: 2 }] }] } });
  });
});

describe("watch retire", () => {
  it("takes one watch out and leaves the others", () => {
    const second = watch({ id: "second", triggers: [trigger({ k: 2 })] });
    expect(watchCommand(["retire", "forge-look"], watchesFile(watch(), second))).toEqual({
      out: "retired the watch forge-look\n",
      save: watchesFile(second),
    });
  });

  it("refuses an id no watch has, and any other number of ids", () => {
    const refused = "there is no watch gone: watch list shows them";
    expect(watchCommand(["retire", "gone"], watchesFile(watch()))).toEqual({ refused });
    expect(watchCommand(["retire", "gone"], undefined)).toEqual({ refused });
    const form = { refused: `watch takes ${WATCH_FORMS}` };
    expect(watchCommand(["retire"], watchesFile(watch()))).toEqual(form);
    expect(watchCommand(["retire", "forge-look", "x"], watchesFile(watch()))).toEqual(form);
  });
});

describe("watch list", () => {
  it("prints each watch with what it watches and the commits answered", () => {
    const at = "2026-12-27T04:00:00Z";
    const answered = watch({
      triggers: [trigger({ paths: ["src/forge.ts", "docs/"] })],
      clears: [{ head: HEAD, k: [1], at }],
      refusals: [{ head: HEAD, k: [1], at }],
    });
    const second = watch({ id: "second", triggers: [trigger({ k: 2 })] });
    expect(watchCommand(["list"], watchesFile(answered, second))).toEqual({
      out: [
        "forge-look  推送前的檢查",
        "  then: 把 forge.ts 的改動讀完",
        "  topic: build",
        "  review: 2027-01-31",
        "  watches: github.com/owner/app main: src/forge.ts, docs/",
        `  let through: ${HEAD} (${at})`,
        `  not to push: ${HEAD} (${at})`,
        "",
        "second  推送前的檢查",
        "  then: 把 forge.ts 的改動讀完",
        "  topic: build",
        "  review: 2027-01-31",
        "  watches: github.com/owner/app main: src/forge.ts",
        "",
      ].join("\n"),
    });
  });

  it("says when there is none, and takes nothing after it", () => {
    expect(watchCommand(["list"], undefined)).toEqual({ out: "no watches\n" });
    expect(watchCommand(["list"], watchesFile())).toEqual({ out: "no watches\n" });
    expect(watchCommand(["list", "x"], undefined)).toEqual({
      refused: `watch takes ${WATCH_FORMS}`,
    });
  });
});

it.each([[[]], [["edit"]], [["constructor"]]])("refuses watch %j", (args) => {
  expect(watchCommand(args, undefined)).toEqual({ refused: `watch takes ${WATCH_FORMS}` });
});
