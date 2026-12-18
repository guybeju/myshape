// The author a worker's commits carry. The supervisor finds it once, at
// start, outside any sandbox: the settings' gitIdentity, else its own
// `git config --global` (user.name and user.email, nothing else). Each worker
// session gets a git config file holding only that identity, named by
// GIT_CONFIG_GLOBAL in the session's environment (session-options.ts). Workers
// so need no read of the user's ~/.gitconfig, and nothing else of it reaches
// them. git outside the sandbox (Claude Code's own) reads that file too, so
// it lies in a folder of its own under the worktree root, outside every path
// the worker's commands may write: not its worktree, not its temporary
// directory, not the sandbox's default write paths.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlainEnv, RunCommand } from "./commands.js";
import { SettingsError } from "./settings.js";

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

declare const checked: unique symbol;

/** An identity checkGitIdentity accepted: the only kind written to a session's file. */
export type CheckedIdentity = GitIdentity & { readonly [checked]: true };

/** The longest name and email taken, in code points. */
export const NAME_MAX = 128;
export const EMAIL_MAX = 254;

/** The file's name in the session's identity folder. */
export const GIT_CONFIG_NAME = ".gitconfig";

/** Control characters (C0, DEL, C1) and the Unicode line and paragraph separators. */
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
/** A character git strips from either end of a name or email (ident.c's crud). */
const EDGE = /^[\s,:;<>"'\\]|[\s,:;<>"'\\]$/u;
const EMAIL = /^[^\s@<>"\\]+@[^\s@<>"\\.]+(?:\.[^\s@<>"\\.]+)+$/u;

/** What is wrong with `value` as any one-line git value of at most `max` code points. */
function lineProblem(value: string, max: number): string | undefined {
  if (value.trim() === "") return "is not set";
  if (/[\n\r]/u.test(value)) return "has more than one line";
  if (CONTROL.test(value)) return "holds a control character";
  if ([...value].length > max) return `is longer than ${max} characters`;
  if (EDGE.test(value)) return "starts or ends with a space or one of , : ; < > \" ' \\";
  return undefined;
}

/** Each key's length limit and the shape its value must have besides. */
const RULES = {
  name: { max: NAME_MAX, fits: (value: string) => !/[<>]/u.test(value), else: "holds < or >" },
  email: {
    max: EMAIL_MAX,
    fits: (value: string) => EMAIL.test(value),
    else: "is not an address like you@example.com",
  },
} as const;

/** What is wrong with `value` as `key`, or undefined when nothing is. */
function problem(key: "name" | "email", value: string): string | undefined {
  const rule = RULES[key];
  return lineProblem(value, rule.max) ?? (rule.fits(value) ? undefined : rule.else);
}

/** The one-line refusal for `key`, naming the two ways to set it; never the value itself. */
function refusal(key: "name" | "email", found: string, where: string): SettingsError {
  const example = key === "name" ? '"Your Name"' : "you@example.com";
  return new SettingsError(
    `git user.${key} ${found} (${where}), and workers' commits need it: set ` +
      `"gitIdentity": {"name": "Your Name", "email": "you@example.com"} in the settings ` +
      `file, or run git config --global user.${key} ${example}`,
  );
}

/**
 * `identity` as a CheckedIdentity: each value one line, not blank, no control
 * character, within its length, and nothing git strips at either end; the
 * name without `<` or `>` (git drops them), the email shaped like
 * `local@domain.tld`. A commit's author is then exactly these values.
 *
 * Raises:
 *   SettingsError: one line naming the first bad value, where it came from,
 *     and the two ways to set it.
 */
export function checkGitIdentity(identity: GitIdentity, where: string): CheckedIdentity {
  for (const key of ["name", "email"] as const) {
    const found = problem(key, identity[key]);
    if (found !== undefined) throw refusal(key, found, where);
  }
  return { name: identity.name, email: identity.email } as CheckedIdentity;
}

export const GLOBAL_SOURCE = "git config --global";

/** user.`key` from the global git config of `env`'s HOME; "" when it is not set. */
async function globalValue(run: RunCommand, env: PlainEnv, key: "name" | "email") {
  const args = ["config", "--global", "--no-includes", "--get", `user.${key}`];
  const result = await run({ file: "git", args, env: { ...env } });
  if (result.status === 0) return result.stdout.replace(/\n$/u, "");
  if (result.status === 1) return "";
  const said = result.stderr.trim().split("\n")[0] ?? "";
  throw new SettingsError(
    `git ${args.join(" ")} failed (status ${String(result.status)}): ${said}`,
  );
}

/**
 * The identity workers' commits carry: `fromSettings` when the settings hold
 * one, else user.name and user.email of the global git config, read with
 * `run` in the supervisor's own environment `env` (no repository's config,
 * no include).
 *
 * Raises:
 *   SettingsError: git failed, or a value is missing or not usable.
 */
export async function resolveGitIdentity(
  fromSettings: CheckedIdentity | undefined,
  run: RunCommand,
  env: PlainEnv,
): Promise<CheckedIdentity> {
  if (fromSettings !== undefined) return fromSettings;
  const name = await globalValue(run, env, "name");
  const email = await globalValue(run, env, "email");
  return checkGitIdentity({ name, email }, GLOBAL_SOURCE);
}

/** `value` as a double-quoted git config value. */
function quoted(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** The whole file: a `[user]` section with the name and the email, and nothing else. */
export function gitConfigText(identity: CheckedIdentity): string {
  return `[user]\n\tname = ${quoted(identity.name)}\n\temail = ${quoted(identity.email)}\n`;
}

/** The folder in the worktree root that holds each worker session's identity folder. */
export const IDENTITY_ROOT = ".claude-agg-identity";

/**
 * A new folder for one worker session's identity file, mode 0700, in
 * IDENTITY_ROOT of `worktreeRoot` (made 0700 when missing). The supervisor
 * removes it when the session ends (removeSessionDir: one it cannot remove
 * stays).
 */
export function makeIdentityDir(worktreeRoot: string): string {
  const parent = join(worktreeRoot, IDENTITY_ROOT);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(parent, "s-"));
}

/** Every character an identity file's path may hold: a shell command names it (identityEnvCommand). */
const SAFE_PATH = /^[A-Za-z0-9/._-]+$/u;

/** Why `path` may not be an identity file's path, or one above it; undefined when it may. */
export function identityPathProblem(path: string): string | undefined {
  if (SAFE_PATH.test(path)) return undefined;
  return `身分檔的路徑 ${path} 有 A-Z、a-z、0-9、/、.、_、- 以外的字元，worker 不啟動：把 worktreeRoot 換到只用這些字元的路徑。`;
}

/**
 * The worker's SessionStart hook command. Claude Code keeps GIT_CONFIG_GLOBAL
 * out of every Bash command's environment, and runs the file named by
 * CLAUDE_ENV_FILE ahead of each one, so this writes the two export lines
 * there: on start, resume, clear and compact alike. It writes rather than
 * appends, as a resumed session's hook gets the same file again. The path is
 * named as is, never quoted from text that could hold a quote.
 *
 * Raises:
 *   Error: `identityFile` holds a character outside [A-Za-z0-9/._-].
 */
export function identityEnvCommand(identityFile: string): string {
  const unsafe = identityPathProblem(identityFile);
  if (unsafe !== undefined) throw new Error(unsafe);
  return (
    `printf '%s\\n' "export GIT_CONFIG_GLOBAL='${identityFile}'" ` +
    `'export GIT_CONFIG_NOSYSTEM=1' > "$CLAUDE_ENV_FILE"`
  );
}

/** The identity file's path in the session's identity folder `dir`. */
export function gitConfigPath(dir: string): string {
  return join(dir, GIT_CONFIG_NAME);
}

/**
 * Writes the identity file in the session's identity folder `dir`, mode 0400,
 * refusing one already there; it goes when the folder does.
 *
 * Returns:
 *   The file's path.
 */
export function writeGitConfig(dir: string, identity: CheckedIdentity): string {
  const path = gitConfigPath(dir);
  writeFileSync(path, gitConfigText(identity), { mode: 0o400, flag: "wx" });
  return path;
}
