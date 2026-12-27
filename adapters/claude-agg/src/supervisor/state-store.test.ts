// How the state store reads files a person or a crash may have left odd: a
// queue that is no list, tag files, a landed answer, and what in inbox/ counts
// as an action.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { removeHomes, writeHome } from "./fixtures.test-helper.js";
import { StateFileError, StateStore } from "./state-store.js";

afterAll(removeHomes);

function newStore(): StateStore {
  const store = new StateStore(
    join(writeHome({}), "agg"),
    (text) => text,
    () => 0,
  );
  store.setUp();
  return store;
}

describe("StateStore", () => {
  it("refuses a queue that is there but is no list, and takes a missing one as empty", () => {
    const store = newStore();
    const path = join(store.agg, "queued.json");
    writeFileSync(path, '{"v":1,"queued":0}');
    expect(() => store.readQueued()).toThrow(StateFileError);
    writeFileSync(path, '{"v":1}');
    expect(store.readQueued()).toEqual([]);
  });

  it("reads each task's topic from the last line of its tag file, and none from an empty one", () => {
    const store = newStore();
    const tag = (task: string, text: string) => writeFileSync(join(store.agg, "tags", task), text);
    tag("moved", "old 2026-11-27T00:00:00Z\nnew 2026-11-28T00:00:00Z\n");
    tag("empty", "");
    tag("blank", " 2026-11-27T00:00:00Z\n");
    expect(store.readTags()).toEqual(new Map([["moved", "new"]]));
  });

  it("reads a landed answer's values as text, whatever they are", () => {
    const store = newStore();
    const landed = { record: { id: "w-1", answer: 0, label: false, question_sha256: 0 } };
    writeFileSync(join(store.agg, "answers", "a-1.json"), JSON.stringify(landed));
    expect(store.readAnswer("a-1")).toEqual({
      id: "w-1",
      answer: "0",
      label: "false",
      questionSha256: "0",
    });
  });

  it("takes only the .json files of inbox/ whose name does not start with a dot", () => {
    const store = newStore();
    const inbox = join(store.agg, "inbox");
    for (const name of ["w-1.json", ".w-2.json", "w-3.txt"]) writeFileSync(join(inbox, name), "{}");
    mkdirSync(join(inbox, "w-4.json"));
    expect(store.readInbox()).toEqual([{ file: "w-1.json", text: "{}" }]);
  });
});
