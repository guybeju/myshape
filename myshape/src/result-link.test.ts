// What a close's link may be, decided on its text alone (result-link.ts): a
// web address the page draws whole, or an .md file inside a subdirectory of
// data/. Nothing here touches the disk.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataName, isReportName, isWebLink, reportNameProblem } from "./result-link.js";

describe("a web address", () => {
  it("is one the page draws whole as one link", () => {
    for (const link of [
      "https://example.test/pr/1",
      "http://localhost:8080/r?a=1&b=(2)#top",
      "HTTPS://EXAMPLE.TEST/x",
      "http://[::1]:80/x",
      "https://example.test/%E9%80%B1%E5%A0%B1",
      "https://example.test/@user",
    ])
      expect([link, isWebLink(link)]).toEqual([link, true]);
  });

  it("is no other scheme, no text around it and no address without a host", () => {
    for (const link of [
      "",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ftp://example.test/x",
      "//example.test/x",
      "see https://example.test/x",
      "https://",
      "https:///x",
      "https://.",
    ])
      expect([link, isWebLink(link)]).toEqual([link, false]);
  });

  it("is refused when the page would leave part of it out of the link", () => {
    for (const link of [
      "https://example.test/週報",
      "https://example.test/a b",
      "https://example.test/x.",
      "https://example.test/x)",
      "https://example.test/a'b",
    ])
      expect([link, isWebLink(link)]).toEqual([link, false]);
  });

  it("is refused when it does not parse, or carries a user name or a password", () => {
    for (const link of [
      "https://example.test:99999/x",
      "https://[::1/x",
      "https://user@example.test/x",
      "https://user:secret@example.test/x",
    ])
      expect([link, isWebLink(link)]).toEqual([link, false]);
  });
});

describe("a report's name", () => {
  it("is an .md file inside a subdirectory of data/", () => {
    for (const name of [
      "data/a/r.md",
      "data/a/b/r.md",
      "data/週報/12 月.md",
      "data/myshape-notes/r.md",
      "data/a/myshape/r.md",
      "data/a/r.v2.md",
    ]) {
      expect([name, reportNameProblem(name)]).toEqual([name, null]);
      expect(isReportName(name)).toBe(true);
    }
  });

  it("is refused outside data/, whatever it is", () => {
    for (const name of [
      "",
      "data",
      "Data/a/r.md",
      "database/a/r.md",
      "reports/r.md",
      "./data/a/r.md",
      "../data/a/r.md",
      "/data/a/r.md",
      "//host/share/r.md",
      "\\\\host\\share\\r.md",
      "C:\\home\\data\\a\\r.md",
      "data\\a\\r.md",
    ]) {
      expect([name, reportNameProblem(name)]).toEqual([
        name,
        "不是網址，也不是這個 home 的 data/ 底下的檔",
      ]);
      expect(isReportName(name)).toBe(false);
    }
  });

  it("is refused with a backslash, a colon or a control character below data/", () => {
    for (const name of [
      "data/a\\r.md",
      "data/a/..\\..\\r.md",
      "data/\\\\host\\share\\r.md",
      "data/a/r.md:other.md",
      "data/C:/r.md",
      "data/a/r\u0000.md",
      "data/a/r\n.md",
      "data/a/r\u007F.md",
      "data/a/r\u0085.md",
    ])
      expect([name, reportNameProblem(name)]).toEqual([
        name,
        "data/ 之後不能有反斜線、冒號或控制字元，目錄用 / 分開",
      ]);
  });

  it("is refused with an empty part, one that starts with a dot, or one that ends with a dot or a space", () => {
    for (const name of [
      "data//a/r.md",
      "data/a//r.md",
      "data/a/r.md/",
      "data/../config/r.md",
      "data/a/../../r.md",
      "data/./a/r.md",
      "data/.git/r.md",
      "data/a/.hidden.md",
      "data/a./r.md",
      "data/a /r.md",
      "data/a/r.md.",
      "data/a/r.md ",
      "data/myshape./r.md",
    ])
      expect([name, reportNameProblem(name)]).toEqual([
        name,
        "路徑的每一段都不能是空的、以點開頭、或以點或空白結尾",
      ]);
  });

  it("is refused at the top level of data/ and under the board's own data/myshape/", () => {
    expect(reportNameProblem("data/captain.md")).toBe("要在 data/ 的子目錄裡，不能直接在 data/ 下");
    for (const name of ["data/myshape/r.md", "data/myshape/a/r.md"])
      expect([name, reportNameProblem(name)]).toEqual([name, "data/myshape/ 是看板自己的檔"]);
  });

  it("is refused without the .md ending", () => {
    for (const name of ["data/a/r.txt", "data/a/r", "data/a/r.MD", "data/a/rmd", "data/a/r.md.sh"])
      expect([name, reportNameProblem(name)]).toEqual([name, "檔名要以 .md 結尾"]);
  });
});

describe("a path as a closer gives it", () => {
  it("is taken as data/... when it is that, or a full path under the data directory", () => {
    expect(dataName("data/a/r.md", "/home/x/data", path.posix)).toBe("data/a/r.md");
    expect(dataName("/home/x/data/a/r.md", "/home/x/data", path.posix)).toBe("data/a/r.md");
    expect(dataName("/srv/own/a/r.md", "/srv/own", path.posix)).toBe("data/a/r.md");
  });

  it("stays as given when it is under no data directory, so its name is refused", () => {
    for (const link of [
      "/home/x/database/a/r.md",
      "/home/x/data",
      "/home/y/data/a/r.md",
      "/home/x/config/r.md",
      "a/r.md",
    ]) {
      expect(dataName(link, "/home/x/data", path.posix)).toBe(link);
      expect(isReportName(link)).toBe(false);
    }
  });

  it("keeps what comes after the data directory as written, so a way out of it is refused", () => {
    const out = dataName("/home/x/data/../config/r.md", "/home/x/data", path.posix);
    expect(out).toBe("data/../config/r.md");
    expect(isReportName(out)).toBe(false);
  });

  it("knows the data directory with either separator on Windows, and only there", () => {
    const root = "C:\\Users\\x\\home\\data";
    expect(dataName("C:/Users/x/home/data/a/r.md", root, path.win32)).toBe("data/a/r.md");
    expect(dataName("C:\\Users\\x\\home\\data\\a/r.md", root, path.win32)).toBe("data/a/r.md");
    expect(dataName("\\home\\data\\a/r.md", "/home/data", path.posix)).toBe("\\home\\data\\a/r.md");
  });

  it("refuses every Windows spelling that leads elsewhere, before anything looks at the disk", () => {
    const root = "C:\\Users\\x\\home\\data";
    for (const link of [
      "\\\\host\\share\\r.md",
      "//host/share/a/r.md",
      "\\\\?\\C:\\Users\\x\\home\\data\\a\\r.md",
      "\\\\.\\C:\\r.md",
      "C:data/a/r.md",
      "D:\\Users\\x\\home\\data\\a\\r.md",
      "C:\\Users\\x\\home\\data\\a\\r.md",
      "C:\\Users\\x\\home\\data\\\\\\host\\share\\r.md",
      "C:/Users/x/home/data/a/r.md:other.md",
      "C:/Users/x/home/data/a/r.md::$DATA",
      "data/a/r.md:other.md",
    ])
      expect([link, isReportName(dataName(link, root, path.win32))]).toEqual([link, false]);
  });
});
