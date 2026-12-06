import { CsvError, InputError, UsageError } from './errors.js';

/** Prefix of every stderr line that reports an error (design A11Y-4). */
export const PREFIX = 'csv2json: error: ';

/** Synopsis line appended to usage errors (design U1/U2). */
export const USAGE = 'Usage: csv2json [--pretty] [FILE]';

/**
 * Turns any thrown error into the exact stderr text from design §5
 * (tech-plan §2.6). This is the only place user-facing copy is produced.
 *
 * @param {Error} err  A CsvError, InputError, UsageError, or any other Error
 *   (reported as an internal error).
 * @param {string|null} sourceName  `<source>` for CsvError messages: the FILE
 *   path as typed or `'standard input'`. Ignored for other error types.
 * @returns {string} Full stderr text, plain ASCII framing, ending in `'\n'`.
 */
export function formatError(err, sourceName) {
  const d = err?.details ?? {};

  if (err instanceof InputError) {
    switch (err.code) {
      case 'NOT_FOUND':
        return `${PREFIX}cannot open '${d.path}': no such file or directory. Check the path and try again.\n`;
      case 'PERMISSION':
        return `${PREFIX}cannot open '${d.path}': permission denied. Check the file's permissions or run as a user who can read it.\n`;
      case 'UNREADABLE':
        return `${PREFIX}cannot read '${d.path}': ${d.reason}. Make sure the path is a readable CSV file.\n`;
    }
  }

  if (err instanceof CsvError) {
    switch (err.code) {
      case 'UNTERMINATED_QUOTE':
        return `${PREFIX}${sourceName}: unterminated quoted field starting at line ${d.line}. Add the missing closing double quote (") or check the input for a stray quote.\n`;
      case 'CHAR_AFTER_QUOTE':
        return `${PREFIX}${sourceName}: unexpected character after closing quote at line ${d.line}. Put the whole field in quotes and write any literal quote as "".\n`;
      case 'FIELD_COUNT':
        return `${PREFIX}${sourceName}: record ${d.record} (line ${d.line}) has ${d.fields} fields, but the header has ${d.expected}. Make every row have the same number of fields as the header.\n`;
    }
  }

  if (err instanceof UsageError) {
    switch (err.code) {
      case 'UNKNOWN_OPTION':
        return `${PREFIX}unrecognized option '${d.option}'.\n${USAGE}\n`;
      case 'TOO_MANY_ARGS':
        return `${PREFIX}too many arguments; expected at most one FILE but got ${d.count}.\n${USAGE}\n`;
    }
  }

  const message = err instanceof Error ? err.message : String(err);
  return `${PREFIX}internal error: ${message}\n`;
}

/**
 * Exit status for a failure (design §1.2).
 *
 * @param {unknown} err
 * @returns {1|2} 2 for UsageError, 1 for everything else.
 */
export function exitCodeFor(err) {
  return err instanceof UsageError ? 2 : 1;
}
