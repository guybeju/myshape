// The one place the board opens a file for the page: a report that an
// occurrence's close linked. The close and every read of it pass the same
// checks, as the file can change in between: its name by the text alone
// (result-link.ts), then the name as the disk spells it, then the opened file.
import fs from "node:fs";
import path from "node:path";
import { dataName, reportNameProblem } from "./result-link.js";

/** The longest report the board opens, in bytes. */
export const REPORT_BYTES_MAX = 512 * 1024;

export interface Report {
  /** data/... , never a full path. */
  name: string;
  text: string;
  /** When the file was last changed, in whole seconds since the epoch. */
  mtime: number;
}

/** Why a report cannot be opened; `gone` when there is no such file. */
export interface ReportProblem {
  gone: boolean;
  problem: string;
}

const GONE: ReportProblem = { gone: true, problem: "檔案已經不在了" };

function barred(problem: string): ReportProblem {
  return { gone: false, problem };
}

/** What a failed file call means for the report; anything but a system error is a bug and goes on. */
function failure(error: unknown): ReportProblem {
  const { code } = error as NodeJS.ErrnoException;
  if (code === undefined) throw error;
  return code === "ENOENT" || code === "ENOTDIR" ? GONE : barred(`看板讀不到這個檔（${code}）`);
}

/** The bytes of `fd` up to `most`, whatever size the file reports. */
function readAtMost(fd: number, most: number): Buffer {
  const into = Buffer.alloc(most);
  let size = 0;
  let got: number;
  do {
    got = fs.readSync(fd, into, size, most - size, null);
    size += got;
  } while (got > 0 && size < most);
  return into.subarray(0, size);
}

/** `bytes` as text, or null when they are not UTF-8 or hold a NUL. */
function utf8(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

/** Why the open file `opened` may not be read as the one at `file`, or null when it may. */
function fileProblem(opened: fs.BigIntStats, file: string): string | null {
  if (!opened.isFile()) return "要是一般的檔";
  if (opened.nlink !== 1n) return "這個檔還有別的名稱（hard link）";
  const named = fs.lstatSync(file, { bigint: true });
  return named.dev === opened.dev && named.ino === opened.ino ? null : "打開的不是路徑上的那個檔";
}

/**
 * Opens `file` once, without following a link in its place (Windows has no
 * such flag; the comparison with lstat covers it) and without waiting on a pipe.
 */
function readChecked(file: string, name: string): Report | ReportProblem {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    const problem = fileProblem(opened, file);
    if (problem !== null) return barred(problem);
    const bytes = readAtMost(fd, REPORT_BYTES_MAX + 1);
    if (bytes.length > REPORT_BYTES_MAX) return barred(`檔案超過 ${REPORT_BYTES_MAX / 1024} KiB`);
    const text = utf8(bytes);
    if (text === null) return barred("要是 UTF-8 的文字檔");
    return { name, text, mtime: Math.floor(Number(opened.mtimeMs) / 1000) };
  } finally {
    fs.closeSync(fd);
  }
}

/** The report named `name` (data/...) in the home's data directory `dataDir`, or why it cannot be opened. */
export function readReport(dataDir: string, name: string): Report | ReportProblem {
  const problem = reportNameProblem(name);
  if (problem !== null) return barred(problem);
  try {
    // The board's own directory may be reached through a link; nothing below it may.
    const file = path.join(fs.realpathSync.native(dataDir), ...name.split("/").slice(1));
    if (fs.realpathSync.native(file) !== file)
      return barred("路徑要和磁碟上的寫法完全一樣，不能經過捷徑（symlink）");
    return readChecked(file, name);
  } catch (error) {
    return failure(error);
  }
}

/** The report a close links by `link`, data/... or a full path under `dataDir`, or why it cannot be opened. */
export function linkedReport(dataDir: string, link: string): Report | ReportProblem {
  const real = fs.realpathSync.native(dataDir);
  return readReport(real, dataName(dataName(link, dataDir), real));
}
