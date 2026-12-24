// What a link to an occurrence's result may be, decided on its text alone: a
// web address the page draws whole as one link, or an .md file inside a
// subdirectory of the home's data/, named data/... . The close, the read of a
// linked file and the page's view all ask here. Nothing in this module
// touches the disk: on Windows only looking at \\host\share\x.md makes the
// machine connect to that host, so a name passes here first (report-file.ts).
import path from "node:path";
import { splitLinks } from "./page/links.js";

const DATA = "data/";
/** The board's own directory under data/ (layout.ts boardPaths). */
const OWN_DIR = "myshape";
const NOT_IN_A_PART = /[\\:\p{Cc}]/u;

/** Whether the page draws all of `link` as one link, and the address carries no login. */
export function isWebLink(link: string): boolean {
  const drawnWhole = splitLinks(link).some((piece) => "url" in piece && piece.url === link);
  if (!drawnWhole || !URL.canParse(link)) return false;
  const { username, password } = new URL(link);
  return username === "" && password === "";
}

/** Each rule for the parts of a name below data/, the first one broken being the reason. */
const RULES: { broken: (parts: string[]) => boolean; why: string }[] = [
  {
    broken: (parts) => parts.some((part) => NOT_IN_A_PART.test(part)),
    why: "data/ 之後不能有反斜線、冒號或控制字元，目錄用 / 分開",
  },
  {
    broken: (parts) => parts.some((part) => part === "" || /^\.|[. ]$/.test(part)),
    why: "路徑的每一段都不能是空的、以點開頭、或以點或空白結尾",
  },
  {
    broken: (parts) => parts.length < 2,
    why: "要在 data/ 的子目錄裡，不能直接在 data/ 下",
  },
  { broken: (parts) => parts[0] === OWN_DIR, why: "data/myshape/ 是看板自己的檔" },
  { broken: (parts) => parts.at(-1)?.endsWith(".md") !== true, why: "檔名要以 .md 結尾" },
];

/** Why `name` is not the name of a file the board may open, or null when it is. */
export function reportNameProblem(name: string): string | null {
  if (!name.startsWith(DATA)) return "不是網址，也不是這個 home 的 data/ 底下的檔";
  const parts = name.slice(DATA.length).split("/");
  return RULES.find((rule) => rule.broken(parts))?.why ?? null;
}

/** Whether `name` is data/... naming a file the board may open. */
export function isReportName(name: string): boolean {
  return reportNameProblem(name) === null;
}

/**
 * `link` as data/... when it is a full path under `dataDir`, else as given.
 * What comes after `dataDir` stays as written, for reportNameProblem to judge.
 * `paths` is the system's path rules; Windows writes a separator either way.
 */
export function dataName(
  link: string,
  dataDir: string,
  paths: Pick<path.PlatformPath, "sep"> = path,
): string {
  const slashed = (text: string): string => text.replaceAll(paths.sep, "/");
  const root = `${slashed(dataDir)}/`;
  const under = slashed(link.slice(0, root.length)) === root;
  return under ? `${DATA}${link.slice(root.length)}` : link;
}
