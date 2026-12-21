// The arguments of a command that takes a text on stdin or clears what it
// wrote: `schedule note <topic> -` and `machine score <id> -`, each with
// `--clear` in place of the `-`.
/**
 * The request of `<subject> -` or `<subject> --clear`, its subject under
 * `name`. The text is read only for the first; any other form is a usage error.
 */
export function stdinArgs(name, words, clear, { read, usage }) {
    const [subject, dash, ...more] = words;
    if (subject === undefined || more.length > 0)
        return usage();
    if (clear)
        return dash === undefined ? { [name]: subject, clear: true } : usage();
    return dash === "-" ? { [name]: subject, text: read() } : usage();
}
