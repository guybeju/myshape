// The only external programs the board service may run: the aggregator's feed
// and its deliverer, as the binding names them and binding.ts allows them
// right before each run (contracts section 7). The argument shapes are fixed
// here: the board adds "feed", "topics" or "deliver" and its own validated
// arguments; "topics" runs the feed's program.
// Every run is an argument array for execFile (no shell), with captain text
// only on stdin, and gets a short fixed environment, never the starter's
// (on Windows, Node adds the few names a Windows process needs; see programEnv).
import { execFile } from "node:child_process";
import type { ExecFileOptionsWithStringEncoding } from "node:child_process";
import path from "node:path";
import { NODE_PROGRAM, WINDOWS_PATH } from "./binding.js";
import { isWindows } from "./files.js";
import type { Role } from "./binding.js";
import type { BoardConfig } from "./layout.js";

/**
 * The only names the board copies from its own environment into each
 * program's, when set; MYSHAPE_HOME is the board's own (contracts section 7).
 * A name a program turns out to need is added here, never by passing the
 * starter's whole environment.
 */
export const PROGRAM_ENV_NAMES = ["PATH", "HOME", "LANG", "TMPDIR"];

export type AllowedCommand =
  | {
      kind: "feed";
      home: string;
      offset: number;
      sha: string;
      /** The closed decisions' cursor, passed only to a home whose last report carried one. */
      closed?: { offset: number; sha: string };
    }
  | { kind: "topics"; home: string; tasks: string[] }
  | { kind: "deliver"; record: string };

export interface CommandResult {
  /** The exit code, or null when the command could not run or was killed. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why nothing ran: the program may not run now (binding.ts). Absent when it ran or was refused. */
  blocked?: string;
}

interface Invocation {
  args: string[];
  stdin?: string;
}

const HOME_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** A task id as every lookup checks it. */
export const TASK_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const SHA = /^(-|[0-9a-f]{64})$/;
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export class CommandRefused extends Error {}

function refuse(reason: string): never {
  throw new CommandRefused(reason);
}

/**
 * Text handed to an agent. A receiver that types it into a terminal would run
 * one starting with '/' or '$' as a command, '!' is a harness composer's shell
 * escape, and a leading '-' reads as an option. None of the four may lead,
 * with or without whitespace in front.
 */
export function directTextProblem(text: string): string | null {
  if (text.trim() === "") return "訊息不能是空的。";
  if (/^\s*[/$!-]/.test(text)) {
    return "以 /、$、! 或 - 開頭會被當成指令。要跑指令請到終端機，要傳文字請在開頭加字。";
  }
  return null;
}

function feedArgs(command: Extract<AllowedCommand, { kind: "feed" }>): string[] {
  if (!HOME_ID.test(command.home)) refuse(`malformed home id: ${command.home}`);
  if (!Number.isInteger(command.offset) || command.offset < 0)
    refuse("offset must be a non-negative integer");
  if (!SHA.test(command.sha)) refuse("prefix hash must be 64 hex characters or '-'");
  const args = ["feed", command.home, String(command.offset), command.sha];
  const { closed } = command;
  if (closed === undefined) return args;
  if (!Number.isInteger(closed.offset) || closed.offset < 0)
    refuse("closed offset must be a non-negative integer");
  if (!SHA.test(closed.sha)) refuse("closed prefix hash must be 64 hex characters or '-'");
  return [...args, String(closed.offset), closed.sha];
}

function topicsArgs(command: Extract<AllowedCommand, { kind: "topics" }>): string[] {
  if (!HOME_ID.test(command.home)) refuse(`malformed home id: ${command.home}`);
  if (command.tasks.length === 0) refuse("topics needs at least one task id");
  const bad = command.tasks.find((task) => !TASK_ID.test(task));
  if (bad !== undefined) refuse(`malformed task id: ${bad}`);
  return ["topics", command.home, ...command.tasks];
}

/** Turns an allowed command into the arguments to run; throws CommandRefused otherwise. */
export function invocationFor(command: AllowedCommand): Invocation {
  if (command.kind === "feed") return { args: feedArgs(command) };
  if (command.kind === "topics") return { args: topicsArgs(command) };
  if (/[\r\n]/.test(command.record)) refuse("an action record must be one line");
  return { args: ["deliver"], stdin: `${command.record}\n` };
}

/**
 * The binding role whose program runs `command`: "topics" runs the feed's.
 * Every kind is listed, so a new kind fails to compile until it is mapped, and
 * a kind not listed is refused (throws CommandRefused).
 */
export function roleFor(command: AllowedCommand): Role {
  switch (command.kind) {
    case "feed":
    case "topics":
      return "feed";
    case "deliver":
      return "deliver";
    default: {
      const unlisted: never = command;
      return refuse(`unknown command kind: ${String((unlisted as { kind?: unknown }).kind)}`);
    }
  }
}

/**
 * PATH without its empty and relative entries, which would search the
 * working directory. On Windows an entry must be a whole path by the board's
 * rule (binding.ts WINDOWS_PATH): a drive letter, a colon and a slash, so a
 * UNC entry or one rooted on the current drive is dropped too.
 */
export function absolutePath(value: string, platform: NodeJS.Platform = process.platform): string {
  const windows = isWindows(platform);
  const delimiter = windows ? path.win32.delimiter : path.posix.delimiter;
  const whole = (entry: string): boolean =>
    windows ? WINDOWS_PATH.test(entry) : path.posix.isAbsolute(entry);
  return value.split(delimiter).filter(whole).join(delimiter);
}

/**
 * The environment every program gets: the listed names the board has, with
 * the values whoever started the board gave them (PATH without empty or
 * relative entries), and MYSHAPE_HOME. Nothing else of the starter's passes,
 * except on Windows, where Node's spawner adds the names a Windows process
 * needs to start at all (SYSTEMROOT, WINDIR, TEMP, USERPROFILE and the like)
 * from the board's own environment.
 */
export function programEnv(
  own: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PROGRAM_ENV_NAMES) {
    const value = own[name];
    if (value !== undefined) env[name] = name === "PATH" ? absolutePath(value, platform) : value;
  }
  env["MYSHAPE_HOME"] = home;
  return env;
}

/** The program a role runs now, or why it may not run (checked right before every run). */
export type ProgramGate = (role: Role) => { program: string } | { blocked: string };

export type CommandRunner = (command: AllowedCommand, timeoutMs: number) => Promise<CommandResult>;

/**
 * The file and arguments that start `program`. Windows runs no script by its
 * shebang line, so there a JavaScript program (.js, .mjs, .cjs) runs under
 * the node that runs the board; everywhere else, and for any other file, the
 * program itself is started.
 */
export function launchFor(
  program: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[] } {
  if (isWindows(platform) && NODE_PROGRAM.test(program)) {
    return { file: process.execPath, args: [program, ...args] };
  }
  return { file: program, args };
}

/**
 * How every program runs: the fixed environment, a timeout, bounded output,
 * and no window. The service has no console of its own, so on Windows each
 * child would otherwise open a console window that flashes for every feed.
 */
export function programOptions(home: string, timeoutMs: number): ExecFileOptionsWithStringEncoding {
  return {
    env: programEnv(process.env, home),
    timeout: timeoutMs,
    maxBuffer: MAX_OUTPUT_BYTES,
    encoding: "utf8",
    windowsHide: true,
  };
}

/** Builds the runner bound to one home, whose programs `gate` allows. */
export function commandRunner(config: BoardConfig, gate: ProgramGate): CommandRunner {
  return (command, timeoutMs) =>
    new Promise((resolve) => {
      let role: Role;
      let invocation: Invocation;
      try {
        role = roleFor(command);
        invocation = invocationFor(command);
      } catch (error) {
        resolve({ code: null, stdout: "", stderr: (error as Error).message });
        return;
      }
      const allowed = gate(role);
      if ("blocked" in allowed) {
        resolve({ code: null, stdout: "", stderr: "", blocked: allowed.blocked });
        return;
      }
      const launch = launchFor(allowed.program, invocation.args);
      const child = execFile(
        launch.file,
        launch.args,
        programOptions(config.home, timeoutMs),
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
          resolve({
            code,
            stdout,
            stderr: error !== null && code === null ? `${stderr}${error.message}` : stderr,
          });
        },
      );
      if (child.stdin !== null) {
        // A program that exits without reading its stdin closes the pipe
        // (EPIPE); its exit code and output already say how the run went.
        child.stdin.on("error", () => undefined);
        child.stdin.end(invocation.stdin);
      }
    });
}
