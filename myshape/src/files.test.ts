import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPidFile } from "./files.js";
import { REPORT_BYTES_MAX, linkedReport, readReport } from "./report-file.js";

let dir: string;
let pidFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-files-"));
  pidFile = path.join(dir, "pid");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("readPidFile", () => {
  it("returns the stored pid", () => {
    fs.writeFileSync(pidFile, "4242\n");
    expect(readPidFile(pidFile)).toBe(4242);
  });

  it("returns null when the file is missing", () => {
    expect(readPidFile(pidFile)).toBeNull();
  });

  it("returns null when the contents are not a positive integer", () => {
    fs.writeFileSync(pidFile, "not a pid\n");
    expect(readPidFile(pidFile)).toBeNull();
  });

  it("returns null when the file is deleted between the existence check and the read", () => {
    fs.writeFileSync(pidFile, "4242\n");
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((...args: Parameters<typeof read>) => {
      fs.rmSync(pidFile);
      return read(...args);
    });
    expect(readPidFile(pidFile)).toBeNull();
    expect(fs.readFileSync).toHaveBeenCalledTimes(1);
  });

  it("throws a read error other than a missing file", () => {
    fs.mkdirSync(pidFile);
    expect(() => readPidFile(pidFile)).toThrow(expect.objectContaining({ code: "EISDIR" }));
  });
});

// The one place the board opens a file for the page (report-file.ts): the
// close runs linkedReport and the read runs readReport, over the same checks.
describe("a linked report", () => {
  let data: string;
  let file: string;
  const NAME = "data/job/r.md";

  beforeEach(() => {
    data = path.join(fs.realpathSync(dir), "data");
    file = path.join(data, "job", "r.md");
    fs.mkdirSync(path.join(data, "job"), { recursive: true });
    fs.mkdirSync(path.join(data, "myshape"));
    fs.writeFileSync(file, "# 週報\n");
  });

  const barred = (why: string) => ({ gone: false, problem: why });
  const GONE = { gone: true, problem: "檔案已經不在了" };

  it("is read whole, with its data/... name and the file's time", () => {
    fs.utimesSync(file, 1_795_200_000, 1_795_200_000);
    expect(readReport(data, NAME)).toEqual({
      name: NAME,
      text: "# 週報\n",
      mtime: 1_795_200_000,
    });
  });

  it("may be empty", () => {
    fs.writeFileSync(file, "");
    expect(readReport(data, NAME)).toMatchObject({ text: "" });
  });

  it("is found by its full path too, and always named data/...", () => {
    expect(linkedReport(data, NAME)).toMatchObject({ name: NAME });
    expect(linkedReport(data, file)).toMatchObject({ name: NAME });
  });

  it("is found by either full path of a home reached through a link", () => {
    const home = path.join(dir, "linked-home");
    fs.symlinkSync(path.dirname(data), home);
    const through = path.join(home, "data");
    expect(linkedReport(through, path.join(through, "job", "r.md"))).toMatchObject({ name: NAME });
    expect(linkedReport(through, file)).toMatchObject({ name: NAME });
    expect(linkedReport(through, NAME)).toMatchObject({ name: NAME });
  });

  it("is refused by its text before anything looks at the path", () => {
    const looks = [
      vi.spyOn(fs, "lstatSync"),
      vi.spyOn(fs, "statSync"),
      vi.spyOn(fs, "openSync"),
      vi.spyOn(fs, "existsSync"),
      vi.spyOn(fs.realpathSync, "native"),
    ];
    for (const name of [
      "\\\\host\\share\\r.md",
      "data/\\\\host\\share\\r.md",
      "data/../config/r.md",
      "data/captain.md",
      "data/myshape/r.md",
      "data/job/r.txt",
      file,
    ])
      expect(readReport(data, name)).toMatchObject({ gone: false });
    for (const look of looks) expect(look).not.toHaveBeenCalled();
  });

  it("at a close, only looks at the board's own data directory before the text is judged", () => {
    const real = vi.spyOn(fs.realpathSync, "native");
    const opened = vi.spyOn(fs, "openSync");
    expect(linkedReport(data, "\\\\host\\share\\r.md")).toEqual(
      barred("不是網址，也不是這個 home 的 data/ 底下的檔"),
    );
    expect(real.mock.calls).toEqual([[data]]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("is checked again at every read, as the file may change after the close", () => {
    const { name } = linkedReport(data, file) as { name: string };
    fs.writeFileSync(file, "改過了");
    expect(readReport(data, name)).toMatchObject({ text: "改過了" });
    fs.writeFileSync(path.join(data, "captain.md"), "private");
    fs.unlinkSync(file);
    expect(readReport(data, name)).toEqual(GONE);
    fs.symlinkSync(path.join(data, "captain.md"), file);
    expect(readReport(data, name)).toEqual(
      barred("路徑要和磁碟上的寫法完全一樣，不能經過捷徑（symlink）"),
    );
    fs.unlinkSync(file);
    fs.linkSync(path.join(data, "captain.md"), file);
    expect(readReport(data, name)).toEqual(barred("這個檔還有別的名稱（hard link）"));
  });

  it("is gone when the file or its directory is not there", () => {
    expect(readReport(data, "data/job/other.md")).toEqual(GONE);
    expect(readReport(data, "data/other/r.md")).toEqual(GONE);
    expect(readReport(data, "data/job/r.md/x.md")).toEqual(GONE);
  });

  it("is refused through a symbolic link, of the file or of a directory", () => {
    fs.symlinkSync(file, path.join(data, "job", "link.md"));
    fs.symlinkSync(path.join(data, "job"), path.join(data, "dir-link"));
    fs.symlinkSync(path.join(data, "myshape"), path.join(data, "own"));
    fs.writeFileSync(path.join(data, "myshape", "r.md"), "own");
    for (const name of ["data/job/link.md", "data/dir-link/r.md", "data/own/r.md"])
      expect(readReport(data, name)).toEqual(
        barred("路徑要和磁碟上的寫法完全一樣，不能經過捷徑（symlink）"),
      );
  });

  it("is refused when the disk spells the name another way: another case, or a short name", () => {
    const spelled = path.join(data, "myshape", "r.md");
    vi.spyOn(fs.realpathSync, "native").mockImplementation((asked) =>
      asked === data ? data : spelled,
    );
    const opened = vi.spyOn(fs, "openSync");
    for (const name of ["data/MYSHAPE/r.md", "data/MYSHAP~1/r.md"])
      expect(readReport(data, name)).toEqual(
        barred("路徑要和磁碟上的寫法完全一樣，不能經過捷徑（symlink）"),
      );
    expect(opened).not.toHaveBeenCalled();
  });

  it("is never opened through a link put in its place after its name was checked", () => {
    const secret = path.join(data, "captain.md");
    fs.writeFileSync(secret, "private");
    const open = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof open>) => {
      fs.unlinkSync(file);
      fs.symlinkSync(secret, file);
      return open(...args);
    });
    expect(readReport(data, NAME)).toEqual(barred("看板讀不到這個檔（ELOOP）"));
  });

  it("is refused when the opened file is not the one now at the path", () => {
    const open = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof open>) => {
      const fd = open(...args);
      fs.renameSync(file, path.join(data, "job", "moved.md"));
      fs.writeFileSync(file, "another file");
      return fd;
    });
    expect(readReport(data, NAME)).toEqual(barred("打開的不是路徑上的那個檔"));
  });

  it("is refused when only the device differs", () => {
    const lstat = fs.lstatSync;
    vi.spyOn(fs, "lstatSync").mockImplementation(((asked: fs.PathLike) => {
      const stat = lstat(asked, { bigint: true });
      stat.dev += 1n;
      return stat;
    }) as typeof fs.lstatSync);
    expect(readReport(data, NAME)).toEqual(barred("打開的不是路徑上的那個檔"));
  });

  it("is refused when it is no regular file, and a pipe does not hold the board up", () => {
    fs.mkdirSync(path.join(data, "job", "dir.md"));
    execFileSync("mkfifo", [path.join(data, "job", "pipe.md")]);
    for (const name of ["data/job/dir.md", "data/job/pipe.md"])
      expect(readReport(data, name)).toEqual(barred("要是一般的檔"));
  });

  it("is refused with a second hard link", () => {
    fs.writeFileSync(path.join(data, "captain.md"), "private");
    fs.linkSync(path.join(data, "captain.md"), path.join(data, "job", "hard.md"));
    expect(readReport(data, "data/job/hard.md")).toEqual(barred("這個檔還有別的名稱（hard link）"));
  });

  it("is refused over the size limit, reading no more than one byte past it", () => {
    fs.writeFileSync(file, "x".repeat(REPORT_BYTES_MAX));
    expect(readReport(data, NAME)).toMatchObject({ text: "x".repeat(REPORT_BYTES_MAX) });
    fs.writeFileSync(file, "x".repeat(REPORT_BYTES_MAX * 2));
    const read = vi.spyOn(fs, "readSync");
    expect(readReport(data, NAME)).toEqual(barred("檔案超過 512 KiB"));
    const taken = read.mock.results.reduce((sum, result) => sum + Number(result.value), 0);
    expect(taken).toBe(REPORT_BYTES_MAX + 1);
  });

  it("is judged by what is read, not by the size the file reports", () => {
    fs.writeFileSync(file, "x".repeat(REPORT_BYTES_MAX + 1));
    const fstat = fs.fstatSync;
    vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => {
      const stat = fstat(fd, { bigint: true });
      stat.size = 1n;
      return stat;
    }) as typeof fs.fstatSync);
    expect(readReport(data, NAME)).toEqual(barred("檔案超過 512 KiB"));
  });

  it("is put together from as many reads as the system takes", () => {
    const read = fs.readSync as (...args: unknown[]) => number;
    vi.spyOn(fs, "readSync").mockImplementation(((
      fd: number,
      into: Buffer,
      at: number,
      length: number,
    ) => read(fd, into, at, Math.min(length, 3), null)) as typeof fs.readSync);
    expect(readReport(data, NAME)).toMatchObject({ text: "# 週報\n" });
  });

  it("is refused when it is not UTF-8 text", () => {
    for (const bytes of [Buffer.from([0x61, 0xff]), Buffer.from("a\0b"), Buffer.from([0xe9])]) {
      fs.writeFileSync(file, bytes);
      expect(readReport(data, NAME)).toEqual(barred("要是 UTF-8 的文字檔"));
    }
  });

  it("is refused, with the system's word, when the board may not read it", () => {
    vi.spyOn(fs, "openSync").mockImplementation(() => {
      throw Object.assign(new Error("no"), { code: "EACCES" });
    });
    expect(readReport(data, NAME)).toEqual(barred("看板讀不到這個檔（EACCES）"));
  });

  it("throws what is no system error, as that is a bug and says nothing about the file", () => {
    vi.spyOn(fs, "openSync").mockImplementation(() => {
      throw new TypeError("a bug");
    });
    expect(() => readReport(data, NAME)).toThrow("a bug");
  });

  it("closes the file whatever comes of it", () => {
    const closed = vi.spyOn(fs, "closeSync");
    readReport(data, NAME);
    fs.writeFileSync(file, "a\0b");
    readReport(data, NAME);
    expect(closed).toHaveBeenCalledTimes(2);
  });
});
