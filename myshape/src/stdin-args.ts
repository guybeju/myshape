// The arguments of a command that takes a text on stdin or clears what it
// wrote: `schedule note <topic> -` and `machine score <id> -`, each with
// `--clear` in place of the `-`.

/** How a command reads its text, and what it does in any form but the two. */
export interface StdinForms {
  read: () => string;
  usage: () => never;
}

/**
 * The request of `<subject> -` or `<subject> --clear`, its subject under
 * `name`. The text is read only for the first; any other form is a usage error.
 */
export function stdinArgs(
  name: string,
  words: string[],
  clear: boolean,
  { read, usage }: StdinForms,
): Record<string, unknown> {
  const [subject, dash, ...more] = words;
  if (subject === undefined || more.length > 0) return usage();
  if (clear) return dash === undefined ? { [name]: subject, clear: true } : usage();
  return dash === "-" ? { [name]: subject, text: read() } : usage();
}
