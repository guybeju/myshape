// The standing watches: what makes watches.json not valid, how a path is
// compared, what a push is told, what an answer records, and the queue entry
// each live watch keeps. Git is a scripted double here; the comparison with
// real git is in forge.sandbox.test.ts.

import { chmodSync, linkSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { QueuedEntry, WatchesFile, WatchMark } from "#agg/state-files.js";

import { Git, type CommandRequest, type CommandResult } from "./commands.js";
import { askedFirst, endingOf, TEXT } from "./ending.js";
import { removeHomes, writeHome } from "./fixtures.test-helper.js";
import { ENV, workerOutput } from "./harness.test-helper.js";
import {
  checkedWatches,
  covers,
  DO_NOT_PUSH,
  LOOKED,
  parseWatches,
  quoteName,
  readWatches,
  WATCH_LIMITS,
  WATCH_TEXT,
  Watches,
  WATCHES_FILE,
  type Look,
} from "./watches.js";
import {
  given,
  GIVEN,
  HEAD,
  OTHER_HEAD,
  REFUSED,
  trigger,
  watch,
  watchesFile,
  writeWatches,
} from "./watches.test-helper.js";

afterAll(removeHomes);

const NOW = "2026-12-27T04:00:00Z";

function problemOf(value: unknown): string | undefined {
  const parsed = parseWatches(JSON.stringify(value));
  return parsed.ok ? undefined : parsed.why;
}

describe("a watches.json that is not valid", () => {
  it("takes the record the other tests change", () => {
    expect(parseWatches(JSON.stringify(watchesFile(watch())))).toEqual({
      ok: true,
      file: watchesFile(watch()),
    });
    expect(problemOf(watchesFile())).toBeUndefined();
  });

  it.each(REFUSED)("refuses %s", (_what, field, value) => {
    expect(problemOf(watchesFile(given({ ...GIVEN, [field]: value })))).toEqual(expect.any(String));
  });

  it.each<[string, keyof typeof GIVEN, string]>([
    ["an id of 60 characters", "id", "a".repeat(60)],
    ["an id that ends in a dash", "id", "a-"],
    ["a title of 200 characters", "title", "字".repeat(200)],
    ["a title of 200 characters outside the basic plane", "title", "😀".repeat(200)],
    ["a topic of 64 characters", "topic", "a".repeat(64)],
    ["a leap day", "hold_until", "2028-02-29"],
    ["a repository with dots in its name", "repo", "github.com/owner/.app.git.x"],
    ["a branch with a slash and a dot", "branch", "release/1.0"],
    ["a folder", "path", "src/.github/"],
    ["a hidden file", "path", ".env"],
    ["a file with a star", "path", "src/*.ts"],
    ["a path of 200 characters", "path", "a".repeat(200)],
  ])("takes %s", (_what, field, value) => {
    expect(problemOf(watchesFile(given({ ...GIVEN, [field]: value })))).toBeUndefined();
  });

  it("takes the highest number and a SHA-256 commit", () => {
    const clears = [{ head: "a".repeat(64), k: [1], at: NOW }];
    const file = { ...watchesFile(watch({ clears })), next_k: 1_000_000 };
    expect(problemOf(file)).toBeUndefined();
  });

  const BASE = watchesFile(watch());
  const ANSWER = { head: HEAD, k: [1], at: NOW };

  it.each<[string, unknown, string]>([
    ["a newer version", { ...BASE, v: 2 }, "written by a newer version"],
    ["no version", { next_k: 1, watches: [] }, "v is not 1"],
    ["a version in quotes", { ...BASE, v: "1" }, "v is not 1"],
    ["a list", [], "it is not an object"],
    ["null", null, "it is not an object"],
    ["an unknown field", { ...BASE, extra: 1 }, 'it has the unknown field "extra"'],
    ["no next_k", { v: 1, watches: [] }, "next_k"],
    ["a next_k of 0", { ...BASE, next_k: 0 }, "next_k"],
    ["a next_k past the limit", { ...BASE, next_k: 1_000_001 }, "next_k"],
    ["a watch that is null", { ...BASE, watches: [null] }, "a watch is not an object"],
    [
      "a watch whose id is a number",
      watchesFile({ ...watch(), id: 5 } as never),
      "a watch has a value for id that is not allowed",
    ],
    ["watches as an object", { ...BASE, watches: {} }, "watches"],
    ["a watch that is text", { ...BASE, watches: ["x"] }, "a watch is not an object"],
    [
      "an unknown field in a watch",
      watchesFile({ ...watch(), hits: [] } as never),
      'the watch "forge-look" has the unknown field "hits"',
    ],
    ["a watch without triggers", watchesFile(watch({ triggers: [] })), "triggers"],
    [
      "a trigger of a kind not supported here",
      watchesFile(watch({ triggers: [{ k: 1, kind: "head", pr: "x" } as never] })),
      'a trigger of the kind "head" is not supported here',
    ],
    [
      "a trigger with an unknown field",
      watchesFile(watch({ triggers: [{ ...trigger(), seen: HEAD } as never] })),
      'has the unknown field "seen"',
    ],
    [
      "a trigger without paths",
      watchesFile(watch({ triggers: [trigger({ paths: [] })] })),
      "paths",
    ],
    [
      "a trigger number not below next_k",
      { ...BASE, next_k: 1 },
      "a trigger number is used twice or not below next_k",
    ],
    [
      "a trigger number used in two watches",
      watchesFile(watch(), watch({ id: "second" })),
      "a trigger number is used twice or not below next_k",
    ],
    [
      "two watches with one id",
      watchesFile(watch(), watch({ triggers: [trigger({ k: 2 })] })),
      "two watches have the same id",
    ],
    [
      "a clear with a short commit",
      watchesFile(watch({ clears: [{ ...ANSWER, head: "abc1234" }] })),
      "clears",
    ],
    ["a clear for no trigger", watchesFile(watch({ clears: [{ ...ANSWER, k: [] }] })), "clears"],
    ["a clear for trigger 0", watchesFile(watch({ clears: [{ ...ANSWER, k: [0] }] })), "clears"],
    ["a clear without a time", watchesFile(watch({ clears: [{ ...ANSWER, at: "" }] })), "clears"],
    [
      "a clear with an unknown field",
      watchesFile(watch({ clears: [{ ...ANSWER, by: "x" } as never] })),
      "clears",
    ],
    ["a refusal that is text", watchesFile(watch({ refusals: ["x" as never] })), "refusals"],
  ])("refuses %s, and says what is wrong", (_what, value, why) => {
    expect(problemOf(value)).toContain(why);
  });

  it("refuses text that is not JSON", () => {
    expect(parseWatches("{")).toEqual({ ok: false, why: "it is not valid JSON" });
  });

  it("refuses one watch more than the limit, and takes the limit", () => {
    const many = (count: number) =>
      watchesFile(
        ...Array.from({ length: count }, (_, n) =>
          watch({ id: `w${n}`, triggers: [trigger({ k: n + 1 })] }),
        ),
      );
    expect(problemOf({ ...many(WATCH_LIMITS.watches), next_k: 1000 })).toBeUndefined();
    expect(problemOf({ ...many(WATCH_LIMITS.watches + 1), next_k: 1000 })).toContain("100 watches");
  });

  it("refuses one path more than the limit in one repository, whatever its capitals", () => {
    const paths = (count: number, start = 0) =>
      Array.from({ length: count }, (_, n) => `p${n + start}`);
    const two = (first: number, second: number, repo: string) =>
      watchesFile(
        watch({ triggers: [trigger({ paths: paths(first) })] }),
        watch({ id: "second", triggers: [trigger({ k: 2, repo, paths: paths(second, 1000) })] }),
      );
    expect(problemOf(two(400, 100, "github.com/Owner/App"))).toBeUndefined();
    expect(problemOf(two(400, 101, "github.com/Owner/App"))).toContain(
      "500 watched paths in github.com/owner/app",
    );
    expect(problemOf(two(400, 101, "github.com/owner/other"))).toBeUndefined();
  });
});

describe("the file watches.json", () => {
  const agg = () => writeHome({});
  const NOT_PRIVATE = "it is not a private file (a regular file, mode 0600, with one name)";

  it("reads a private file, and no file as no watches", () => {
    const dir = agg();
    expect(readWatches(join(dir, WATCHES_FILE))).toEqual({ ok: true, file: undefined });
    const path = writeWatches(dir, watchesFile(watch()));
    expect(readWatches(path)).toEqual({ ok: true, file: watchesFile(watch()) });
  });

  it("refuses a file others can read", () => {
    const path = writeWatches(agg(), watchesFile());
    chmodSync(path, 0o644);
    expect(readWatches(path)).toEqual({ ok: false, why: NOT_PRIVATE });
  });

  it("refuses a link, also one that leads nowhere", () => {
    const dir = agg();
    const real = writeWatches(dir, watchesFile());
    renameSync(real, join(dir, "real.json"));
    symlinkSync(join(dir, "real.json"), real);
    expect(readWatches(real)).toEqual({ ok: false, why: NOT_PRIVATE });
    const other = agg();
    symlinkSync(join(other, "nowhere"), join(other, WATCHES_FILE));
    expect(readWatches(join(other, WATCHES_FILE))).toEqual({ ok: false, why: NOT_PRIVATE });
  });

  it("refuses a file with a second name", () => {
    const dir = agg();
    const path = writeWatches(dir, watchesFile());
    linkSync(path, join(dir, "second"));
    expect(readWatches(path)).toEqual({ ok: false, why: NOT_PRIVATE });
  });

  it("refuses a file over the size limit, and takes one at it", () => {
    const text = JSON.stringify(watchesFile());
    const dir = agg();
    const path = writeWatches(dir, text.padEnd(WATCH_LIMITS.bytes, " "));
    expect(readWatches(path).ok).toBe(true);
    writeFileSync(path, text.padEnd(WATCH_LIMITS.bytes + 1, " "));
    expect(readWatches(path)).toEqual({ ok: false, why: "it is over 1048576 bytes" });
  });

  it("says why a path that cannot be looked at cannot", () => {
    const path = writeWatches(agg(), watchesFile());
    const read = readWatches(join(path, WATCHES_FILE));
    expect(read.ok ? "" : read.why).toContain("ENOTDIR");
  });
});

describe("covers", () => {
  it.each([
    ["src/forge.ts", "src/forge.ts", true],
    ["src/forge.ts", "src/forge.tsx", false],
    ["src/forge.ts", "SRC/forge.ts", false],
    [".github/", ".github/workflows/ci.yml", true],
    [".github/", ".github", true],
    [".github/", ".github-old/x", false],
    [".github/", "x/.github/ci.yml", false],
    ["a/*.service", "a/x.service", true],
    ["a/*.service", "a/b/x.service", true],
    ["a/*.service", "a/.service", true],
    ["a/*.service", "b/x.service", false],
    ["a/*.service", "a/x.timer", false],
    ["ab*ba", "aba", false],
    ["ab*ba", "abba", true],
    ["src/[a].ts", "src/a.ts", false],
  ])("%s and the changed file %s: %s", (watched, name, matches) => {
    expect(covers(watched, name)).toBe(matches);
  });
});

describe("quoteName", () => {
  it.each([
    ["src/a.ts", '"src/a.ts"'],
    ['a"b\\c', '"a\\"b\\\\c"'],
    ["a\nb\u001b[2J", '"a\\nb\\u001b[2J"'],
    ["x\u202Ey\u0085z\u2028", '"x\\u202ey\\u0085z\\u2028"'],
    ["\u007F", '"\\u007f"'],
    ["把", '"\\u628a"'],
    ["😀", '"\\ud83d\\ude00"'],
    ["a~", '"a~"'],
  ])("writes %j as ASCII", (name, quoted) => {
    expect(quoteName(name)).toBe(quoted);
  });

  it("cuts a name after 200 characters", () => {
    expect(quoteName("a".repeat(200))).toBe(`"${"a".repeat(200)}"`);
    expect(quoteName("a".repeat(201))).toBe(`"${"a".repeat(200)}..."`);
    expect(quoteName("把".repeat(201))).toHaveLength(205);
  });
});

const PUSH = {
  url: "https://github.com/owner/app.git",
  defaultBranch: "main",
  pushRepo: "/work/.claude-agg-push/app.git",
  tip: "e".repeat(40),
  sha: HEAD,
};
const BASE = "c".repeat(40);

interface Setup {
  agg: string;
  watches: Watches;
  logs: string[];
  calls: string[][];
  look: (changes?: Partial<typeof PUSH>) => Promise<Look>;
  file: () => WatchesFile;
}

/** Watches over `content` with a scripted git: `bases` for merge-base, `changed` for each diff. */
function setUp(
  content: WatchesFile | string | undefined,
  changed: string[] | string[][] = ["src/forge.ts"],
  bases: string[] = [BASE],
  broken?: Partial<CommandResult> & { on: string },
): Setup {
  const agg = writeHome({});
  if (content !== undefined) writeWatches(agg, content);
  const logs: string[] = [];
  const calls: string[][] = [];
  const lists = (Array.isArray(changed[0]) ? changed : [changed]) as string[][];
  let diffs = 0;
  const git = new Git(async (request: CommandRequest) => {
    calls.push([...request.args]);
    const sub = request.args[2] ?? "";
    if (broken?.on === sub) return { status: 0, stdout: "", stderr: "", ...broken };
    if (sub === "merge-base") return { status: 0, stdout: `${bases.join("\n")}\n`, stderr: "" };
    const list = lists[diffs] ?? [];
    diffs += 1;
    return { status: 0, stdout: list.map((name) => `${name}\0`).join(""), stderr: "" };
  }, ENV);
  const watches = new Watches({
    agg,
    save: (file) => void writeWatches(agg, file),
    log: (line) => logs.push(line),
    now: () => NOW,
  });
  return {
    agg,
    watches,
    logs,
    calls,
    look: (changes = {}) => watches.look(git, { ...PUSH, ...changes }),
    file: () => JSON.parse(readFileSync(join(agg, WATCHES_FILE), "utf8")) as WatchesFile,
  };
}

/** What a stopped push asks; a push that is not stopped, or without a question, fails the test. */
async function asked(setup: Setup, changes: Partial<typeof PUSH> = {}) {
  const look = await setup.look(changes);
  if (look.ok || look.question?.watch === undefined) throw new Error("no question");
  return { ...look.question, watch: look.question.watch, why: look.why };
}

describe("a push that must not go through", () => {
  it.each([
    ["is broken", "{", "it is not valid JSON"],
    ["is newer", '{"v":2}', "it was written by a newer version"],
  ])(
    "is refused, without a question and without git, when watches.json %s",
    async (_w, text, why) => {
      const setup = setUp(text);
      const path = join(setup.agg, WATCHES_FILE);
      expect(await setup.look()).toEqual({ ok: false, why: WATCH_TEXT.unreadable(path, why) });
      expect(setup.calls).toEqual([]);
    },
  );

  it.each([
    ["merge-base fails", { on: "merge-base", status: 128 }],
    ["merge-base prints nothing", { on: "merge-base", stdout: "" }],
    ["merge-base prints something else", { on: "merge-base", stdout: "--output=x\n" }],
    ["diff fails", { on: "diff", status: 128 }],
    ["diff is cut off by a signal", { on: "diff", status: null, stdout: "a\0" }],
  ])("is refused, without a question, when %s", async (_what, broken) => {
    const setup = setUp(watchesFile(watch()), [], [BASE], broken);
    expect(await setup.look()).toEqual({ ok: false, why: WATCH_TEXT.compare });
  });

  it("is refused with a question that names the watch, the commit, the files and the command", async () => {
    const setup = setUp(watchesFile(watch()), ["README", "src/forge.ts"]);
    const question = await asked(setup);
    expect(question.title).toBe("把關「推送前的檢查」");
    expect(question.onAnswer).toBe("release");
    expect(question.question.split("\n")).toEqual([
      `這個分支在版本 ${HEAD} 改了 "src/forge.ts"，看過了嗎？`,
      "把關「推送前的檢查」（forge-look）：把 forge.ts 的改動讀完",
      '  "src/forge.ts"',
      "分支還沒有推到 GitHub。要看改動，在跑 supervisor 的這台電腦上執行：",
      `git -C '/work/.claude-agg-push/app.git' diff --no-renames --ignore-submodules=none ${BASE} ${HEAD} -- ':(literal)src/forge.ts'`,
      `「${LOOKED}」只放行這個版本，之後有新的提交會再問一次。「${DO_NOT_PUSH}」不推這個版本，也不再問。`,
      `選項：${LOOKED} | ${DO_NOT_PUSH}`,
    ]);
    expect(question.watch).toEqual({
      head: HEAD,
      hits: [{ id: "forge-look", k: [1], files: ['"src/forge.ts"'], more: 0 }],
    });
    expect(question.why).toContain(HEAD);
    expect(question.why).toContain("forge-look");
    expect(question.why).toContain('"src/forge.ts"');
  });

  it("asks the same words for the same commit, files and watch", async () => {
    const setup = setUp(watchesFile(watch()), [["src/forge.ts"], ["src/forge.ts"]]);
    expect((await asked(setup)).question).toBe((await asked(setup)).question);
  });

  it("compares from the merge base, with renames as two files and submodules in full", async () => {
    const setup = setUp(watchesFile(watch()));
    await setup.look();
    expect(setup.calls).toEqual([
      ["-C", PUSH.pushRepo, "merge-base", "--all", PUSH.tip, HEAD],
      [
        "-C",
        PUSH.pushRepo,
        "diff",
        "--no-renames",
        "--ignore-submodules=none",
        "--name-only",
        "-z",
        BASE,
        HEAD,
      ],
    ]);
  });

  it("joins the lists of all merge bases, each file once, and shows one command for each", async () => {
    const second = "d".repeat(40);
    const files = watch({ triggers: [trigger({ paths: ["src/"] })] });
    const setup = setUp(
      watchesFile(files),
      [
        ["src/a", "x"],
        ["src/a", "src/b"],
      ],
      [BASE, second],
    );
    const question = await asked(setup);
    expect(question.watch.hits[0]?.files).toEqual(['"src/a"', '"src/b"']);
    expect(question.question).toContain(`${HEAD} 改了 "src/a" 等 2 個檔案，看過了嗎？`);
    expect(question.question).toContain(` ${BASE} ${HEAD} -- ':(literal)src'\n`);
    expect(question.question).toContain(` ${second} ${HEAD} -- ':(literal)src'\n`);
  });

  it("names every watch that was hit, in one question", async () => {
    const setup = setUp(
      watchesFile(
        watch(),
        watch({ id: "second", title: "第二條", triggers: [trigger({ k: 2, paths: ["src/"] })] }),
        watch({ id: "third", triggers: [trigger({ k: 3, paths: ["docs/"] })] }),
      ),
    );
    const question = await asked(setup);
    expect(question.title).toBe("把關「推送前的檢查」等 2 條");
    expect(question.watch.hits.map((hit) => hit.id)).toEqual(["forge-look", "second"]);
    expect(question.question).toContain("把關「第二條」（second）");
    expect(question.question).not.toContain("third");
    expect(question.question).toContain('改了 "src/forge.ts"，看過了嗎？');
  });

  it("says five watches in full and names the others", async () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) =>
        watch({ id: `w${n}`, triggers: [trigger({ k: n + 1 })] }),
      );
    const five = await asked(setUp(watchesFile(...many(5))));
    expect(five.question).toContain("（w4）：");
    expect(five.question).not.toContain("另外也碰到");
    const six = await asked(setUp(watchesFile(...many(6))));
    expect(six.question).toContain("\n另外也碰到把關：w5\n");
    const seven = await asked(setUp(watchesFile(...many(7))));
    expect(seven.question).toContain("（w4）：");
    expect(seven.question).toContain("\n另外也碰到把關：w5、w6\n");
    expect(seven.watch.hits).toHaveLength(7);
  });

  it("shows a command for three merge bases and how to list the rest", async () => {
    const bases = ["1", "2", "3", "4"].map((digit) => digit.repeat(40));
    const at = async (count: number) => {
      const names = Array.from({ length: count }, () => ["src/forge.ts"]);
      const setup = setUp(watchesFile(watch()), names, bases.slice(0, count));
      return (await asked(setup)).question;
    };
    const commands = (text: string) => text.split("\n").filter((line) => line.startsWith("git "));
    expect(commands(await at(3))).toHaveLength(3);
    const four = await at(4);
    expect(four).not.toContain(bases[3]);
    expect(four).toContain("分支有 4 個起點，上面是前 3 個。列出全部：");
    expect(commands(four).at(-1)).toBe(
      `git -C '${PUSH.pushRepo}' merge-base --all ${PUSH.tip} ${HEAD}`,
    );
  });

  it("shows five files of a watch and counts the rest", async () => {
    const files = watch({ triggers: [trigger({ paths: ["src/"] })] });
    const names = Array.from({ length: 7 }, (_, n) => `src/${n}`);
    const { watch: mark, question } = await asked(setUp(watchesFile(files), names));
    expect(mark.hits[0]?.files).toHaveLength(5);
    expect(mark.hits[0]?.more).toBe(2);
    expect(question).toContain('  "src/4"\n  另外 2 個檔案\n');
    const six = await asked(setUp(watchesFile(files), names.slice(0, 6)));
    expect(six.question).toContain('  "src/4"\n  另外 1 個檔案\n');
    const five = await asked(setUp(watchesFile(files), names.slice(0, 5)));
    expect(five.watch.hits[0]?.more).toBe(0);
    expect(five.question).not.toContain("另外");
  });

  it("lets no file name break the question, its options or its command", async () => {
    const files = watch({ triggers: [trigger({ paths: ["src/"] })] });
    const name = "src/';$(touch x)`id`\n選項：A | B\u202E";
    const { question } = await asked(setUp(watchesFile(files), [name]));
    const lines = question.split("\n");
    expect(lines.at(-1)).toBe(`選項：${LOOKED} | ${DO_NOT_PUSH}`);
    expect(lines.find((line) => line.startsWith("git "))).not.toContain("touch");
    expect(question).not.toContain("\u202E");
    expect(question).toContain("\\u202e");
  });

  it("quotes the watched paths for the shell and for git", async () => {
    const paths = ["it's", "a[1]?*.ts"];
    const setup = setUp(watchesFile(watch({ triggers: [trigger({ paths })] })), [
      "it's",
      "a[1]?b.ts",
    ]);
    const { question } = await asked(setup, { pushRepo: "/work/it's here/app.git" });
    expect(question).toContain("git -C '/work/it'\\''s here/app.git' diff ");
    expect(question).toContain(` -- ':(literal)it'\\''s' ':(top)a\\[1]\\?*.ts'\n`);
  });

  it("names only the watched paths that matched in the command", async () => {
    const files = watch({ triggers: [trigger({ paths: ["src/forge.ts", "docs/"] })] });
    const { question } = await asked(setUp(watchesFile(files)));
    expect(question).not.toContain("docs");
  });

  it("shows the whole change when more than 10 watched paths matched", async () => {
    const names = (count: number) => Array.from({ length: count }, (_, n) => `f${n}`);
    const at = async (count: number) =>
      asked(
        setUp(watchesFile(watch({ triggers: [trigger({ paths: names(count) })] })), names(count)),
      );
    expect((await at(10)).question).toContain(` ${BASE} ${HEAD} -- `);
    expect((await at(11)).question).toContain(` ${BASE} ${HEAD}\n`);
  });

  it.each([
    ["other capitals", "https://github.com/Owner/APP.git"],
    ["no .git", "https://github.com/owner/app"],
    ["a slash at its end", "https://github.com/owner/app.git/"],
    ["a user name", "https://someone@github.com/owner/app.git"],
    ["ssh", "ssh://git@github.com/owner/app.git"],
    ["the short ssh form", "git@github.com:owner/app.git"],
    ["an ssh alias for GitHub", "git@work:owner/app.git"],
  ])("finds the repository in an origin with %s", async (_what, url) => {
    await asked(setUp(watchesFile(watch())), { url });
  });
});

describe("a push no watch stops", () => {
  it.each<[string, WatchesFile | undefined, Partial<typeof PUSH>]>([
    ["with no watches.json", undefined, {}],
    ["with no watch in it", watchesFile(), {}],
    ["with a watch on another repository", watchesFile(watch()), { url: "git@github.com:owner/b" }],
    ["with a watch on another owner", watchesFile(watch()), { url: "git@github.com:other/app" }],
    ["with a watch on another branch", watchesFile(watch()), { defaultBranch: "Main" }],
    ["to an origin that names no repository", watchesFile(watch()), { url: "x" }],
  ])("goes through %s, and git is not asked anything more", async (_what, file, changes) => {
    const setup = setUp(file);
    expect(await setup.look(changes)).toEqual({ ok: true });
    expect(setup.calls).toEqual([]);
  });

  it("goes through when it changes nothing watched, or nothing at all", async () => {
    expect(await setUp(watchesFile(watch()), ["README"]).look()).toEqual({ ok: true });
    expect(await setUp(watchesFile(watch()), []).look()).toEqual({ ok: true });
  });
});

describe("the user's answer", () => {
  const MARK: WatchMark = {
    head: HEAD,
    hits: [{ id: "forge-look", k: [1], files: ['"src/forge.ts"'], more: 0 }],
  };

  it("lets exactly that commit through after 看過了，推送", async () => {
    const setup = setUp(watchesFile(watch()), [["src/forge.ts"], ["src/forge.ts"]]);
    setup.watches.settle((await asked(setup)).watch, LOOKED);
    expect(setup.file().watches[0]?.clears).toEqual([{ head: HEAD, k: [1], at: NOW }]);
    expect(await setup.look()).toEqual({ ok: true });
  });

  it("asks again for a new commit, after either answer", async () => {
    for (const answer of [LOOKED, DO_NOT_PUSH]) {
      const setup = setUp(watchesFile(watch()), ["src/forge.ts"]);
      setup.watches.settle(MARK, answer);
      expect((await asked(setup, { sha: OTHER_HEAD })).watch.head).toBe(OTHER_HEAD);
    }
  });

  it("refuses the same commit without asking after 不要推送", async () => {
    const setup = setUp(watchesFile(watch()));
    setup.watches.settle(MARK, DO_NOT_PUSH);
    expect(setup.file().watches[0]?.clears).toEqual([]);
    expect(setup.file().watches[0]?.refusals).toEqual([{ head: HEAD, k: [1], at: NOW }]);
    expect(await setup.look()).toEqual({ ok: false, why: WATCH_TEXT.refusedBefore(HEAD) });
  });

  it("keeps refusing when one watch was read and another said no", async () => {
    const setup = setUp(
      watchesFile(
        watch({ clears: [{ head: HEAD, k: [1], at: NOW }] }),
        watch({
          id: "second",
          triggers: [trigger({ k: 2 })],
          refusals: [{ head: HEAD, k: [2], at: NOW }],
        }),
      ),
    );
    expect(await setup.look()).toEqual({ ok: false, why: WATCH_TEXT.refusedBefore(HEAD) });
  });

  it("does not cover a trigger it was not asked about", async () => {
    const setup = setUp(
      watchesFile(
        watch({
          triggers: [trigger(), trigger({ k: 2, paths: ["src/"] })],
          clears: [{ head: HEAD, k: [1], at: NOW }],
        }),
      ),
    );
    expect((await asked(setup)).watch.hits).toEqual([
      { id: "forge-look", k: [2], files: ['"src/forge.ts"'], more: 0 },
    ]);
  });

  it("records the answer for the triggers that matched only", async () => {
    const triggers = [trigger(), trigger({ k: 2, paths: ["docs/"] }), trigger({ k: 3 })];
    const setup = setUp(watchesFile(watch({ triggers })));
    const { watch: mark } = await asked(setup);
    expect(mark.hits[0]?.files).toEqual(['"src/forge.ts"']);
    setup.watches.settle(mark, LOOKED);
    expect(setup.file().watches[0]?.clears).toEqual([{ head: HEAD, k: [1, 3], at: NOW }]);
  });

  it.each([
    ["a question without the supervisor's field", undefined, LOOKED],
    ["words that are no choice", MARK, "看過了"],
    ["an empty answer", MARK, ""],
  ])("records nothing for %s", (_what, mark, answer) => {
    const setup = setUp(watchesFile(watch()));
    setup.watches.settle(mark, answer);
    expect(setup.file()).toEqual(watchesFile(watch()));
    expect(setup.logs).toEqual([]);
  });

  it("records nothing for a watch that is gone, or one made again under its id", () => {
    const again = watchesFile(watch({ triggers: [trigger({ k: 9 })] }));
    const setup = setUp(again);
    setup.watches.settle(MARK, LOOKED);
    setup.watches.settle({ ...MARK, hits: [{ ...MARK.hits[0]!, id: "gone" }] }, LOOKED);
    expect(setup.file()).toEqual(again);
    const none = setUp(undefined);
    none.watches.settle(MARK, LOOKED);
    expect(readWatches(join(none.agg, WATCHES_FILE))).toEqual({ ok: true, file: undefined });
    expect(none.logs).toEqual([]);
  });

  it("records the same answer once, however often it is given", () => {
    const setup = setUp(watchesFile(watch()));
    setup.watches.settle(MARK, LOOKED);
    setup.watches.settle(MARK, LOOKED);
    expect(setup.file().watches[0]?.clears).toHaveLength(1);
  });

  it("adds a later question's triggers to the answer for the same commit", () => {
    const setup = setUp(watchesFile(watch({ triggers: [trigger(), trigger({ k: 2 })] })));
    setup.watches.settle(MARK, LOOKED);
    setup.watches.settle({ ...MARK, hits: [{ ...MARK.hits[0]!, k: [2] }] }, LOOKED);
    expect(setup.file().watches[0]?.clears).toEqual([{ head: HEAD, k: [1, 2], at: NOW }]);
  });

  it("keeps the newest answers only", () => {
    const old = Array.from({ length: WATCH_LIMITS.answers }, (_, n) => ({
      head: n.toString(16).padStart(40, "0"),
      k: [1],
      at: NOW,
    }));
    const setup = setUp(watchesFile(watch({ clears: old })));
    setup.watches.settle(MARK, LOOKED);
    const clears = setup.file().watches[0]?.clears ?? [];
    expect(clears).toEqual([...old.slice(1), { head: HEAD, k: [1], at: NOW }]);
  });

  it("says that it recorded nothing when the file cannot be used or written", () => {
    const broken = setUp("{");
    broken.watches.settle(MARK, LOOKED);
    expect(broken.logs).toEqual([
      `the answer about ${HEAD} was not recorded, so its push asks again: it is not valid JSON`,
    ]);
    const agg = writeHome({});
    writeWatches(agg, watchesFile(watch()));
    const logs: string[] = [];
    const save = () => {
      throw new Error("disk full");
    };
    new Watches({ agg, save, log: (line) => logs.push(line), now: () => NOW }).settle(MARK, LOOKED);
    expect(logs).toEqual([
      `the answer about ${HEAD} was not recorded, so its push asks again: disk full`,
    ]);
  });

  /** The fullest valid file whose first watch has no answer yet: the most answers that fit. */
  function fullFile(): WatchesFile {
    const paths = Array.from({ length: 500 }, (_, n) => `${n}`.padEnd(200, "字"));
    const triggers = ["a", "b", "c"].map((name, n) =>
      trigger({ k: n + 1, repo: `github.com/owner/${name}`, paths }),
    );
    const others = Array.from({ length: 60 }, (_, n) => ({ id: `w${n}`, k: n + 10 }));
    const head = (n: number) => n.toString(16).padStart(40, "0");
    const holding = (count: number) => {
      const answers = Array.from({ length: count }, (_, n) => ({ head: head(n), k: [1], at: NOW }));
      const filled = others.map(({ id, k }, n) =>
        watch({ id, triggers: [trigger({ k })], clears: answers.slice(n * 40, (n + 1) * 40) }),
      );
      return watchesFile(watch({ triggers }), ...filled);
    };
    let [fits, over] = [0, 2400];
    while (over - fits > 1) {
      const middle = Math.floor((fits + over) / 2);
      if (checkedWatches(holding(middle)).ok) fits = middle;
      else over = middle;
    }
    return holding(fits);
  }

  it("writes no file over the size limit", () => {
    const full = fullFile();
    const setup = setUp(full);
    setup.watches.settle(MARK, LOOKED);
    expect(setup.file()).toEqual(full);
    expect(setup.logs).toEqual([
      `the answer about ${HEAD} was not recorded, so its push asks again: it is over 1048576 bytes`,
    ]);
  });

  it("writes no file its own reader would refuse", () => {
    const setup = setUp(watchesFile(watch()));
    setup.watches.settle({ ...MARK, head: "short" }, LOOKED);
    expect(setup.file()).toEqual(watchesFile(watch()));
    expect(setup.logs.join()).toContain("clears");
  });
});

describe("the ending of a session whose push was stopped", () => {
  const HOLD = { title: "把關", question: "看過了嗎？", onAnswer: "release" } as const;

  it("waits on the question and leaves the task's 要你動手 items alone after a crash", () => {
    const ending = askedFirst(endingOf({ kind: "error", message: "gone" }), HOLD);
    expect(ending).toEqual({
      state: "blocked",
      text: TEXT.question("把關"),
      summary: null,
      prReady: null,
      cleanUp: false,
      quota: null,
      hold: HOLD,
      todos: { kind: "keep" },
    });
  });

  it("still brings the items in line with what the worker handed back", () => {
    const output = workerOutput("ready", { pr_url: "https://github.com/owner/app/pull/7" });
    const ended = endingOf({ kind: "output", output });
    expect(askedFirst(ended, HOLD)).toMatchObject({ prReady: null, todos: ended.todos });
    expect(ended.todos.kind).toBe("sync");
  });

  it("stays paused, with the quota's end, when the quota ended the session", () => {
    const ending = askedFirst(endingOf({ kind: "quota", resetsAtMs: 5 }), HOLD);
    expect(ending).toMatchObject({
      state: "paused",
      text: TEXT.quota,
      quota: { resetsAtMs: 5 },
      hold: HOLD,
    });
  });
});

describe("the queue entry of a watch", () => {
  const KEPT: QueuedEntry[] = [{ id: "old.watch", kind: "watch", title: "old" }];
  const WORK: QueuedEntry = { id: "build-1", kind: "ship", title: "work" };

  it("holds the topic until the review date, and is not a task's id", () => {
    const setup = setUp(watchesFile(watch()));
    expect(setup.watches.load([WORK, ...KEPT])).toEqual([WORK]);
    expect(setup.watches.queued).toEqual([
      {
        id: "forge-look.watch",
        kind: "watch",
        title: "把關：推送前的檢查",
        hold: "把關中，不是要做的工作；2027-01-31 再看一次這條把關還要不要留",
        captain: false,
        blockers: [],
        topic_hint: "build",
        hold_until: "2027-01-31",
      },
    ]);
    expect(setup.logs).toEqual([]);
  });

  it("goes with the last watch", () => {
    const setup = setUp(undefined);
    expect(setup.watches.load([WORK, ...KEPT])).toEqual([WORK]);
    expect(setup.watches.queued).toEqual([]);
  });

  it("stays as it was while the file cannot be used, and the log says so", () => {
    const setup = setUp("{");
    expect(setup.watches.load([WORK, ...KEPT])).toEqual([WORK]);
    expect(setup.watches.queued).toEqual(KEPT);
    expect(setup.logs).toEqual([
      `${join(setup.agg, WATCHES_FILE)} cannot be used, so no worker's push goes through: it is not valid JSON`,
    ]);
  });
});
