import { UsageError } from './errors.js';

/**
 * Parses command-line arguments (tech-plan §2.4).
 *
 * - `--pretty` (anywhere, repeatable) sets `pretty: true`.
 * - Any other argument starting with `-` (including `-`, `--`, `--help`,
 *   `--pretty=1`) is an unknown option; the first one in argv order is
 *   reported, and it takes precedence over too many positionals.
 * - Everything else is a positional; at most one (the FILE) is allowed.
 *
 * @param {string[]} argv  Arguments after `node` and the script path.
 * @returns {{ pretty: boolean, file: string|null }}
 * @throws {UsageError} `UNKNOWN_OPTION` `{ option }` or `TOO_MANY_ARGS` `{ count }`.
 */
export function parseArgs(argv) {
  let pretty = false;
  let unknown = null;
  const positionals = [];

  for (const arg of argv) {
    if (arg === '--pretty') {
      pretty = true;
    } else if (arg.startsWith('-')) {
      if (unknown === null) unknown = arg;
    } else {
      positionals.push(arg);
    }
  }

  if (unknown !== null) throw new UsageError('UNKNOWN_OPTION', { option: unknown });
  if (positionals.length > 1) throw new UsageError('TOO_MANY_ARGS', { count: positionals.length });

  return { pretty, file: positionals.length === 1 ? positionals[0] : null };
}
