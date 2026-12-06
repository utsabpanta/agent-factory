import { parseArgs } from './args.js';
import { readSource } from './input.js';
import { parseCsv } from './csv.js';
import { toRecords, formatJson } from './convert.js';
import { formatError, exitCodeFor } from './messages.js';

/**
 * Runs one csv2json invocation without touching process streams
 * (tech-plan §2.7).
 *
 * Pipeline: parseArgs → readSource → parseCsv → toRecords → formatJson.
 * Usage errors are therefore detected before any input is read.
 *
 * @param {string[]} argv  Arguments after `node` and the script path.
 * @param {{ readFile?: (path: string) => Promise<Buffer>,
 *           stdin?: AsyncIterable<Buffer|string> }} [deps]
 *   Injected I/O, passed through to `readSource` (defaults: fs / process.stdin).
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string }>}
 *   Success: `{ 0, json, '' }`. Failure: `{ 1|2, '', message }`.
 *   Never throws; the caller writes stdout/stderr once, after completion.
 */
export async function run(argv, deps = {}) {
  let sourceName = null;
  try {
    const { pretty, file } = parseArgs(argv);
    const source = await readSource(file, deps);
    sourceName = source.sourceName;
    const records = toRecords(parseCsv(source.text));
    return { exitCode: 0, stdout: formatJson(records, { pretty }), stderr: '' };
  } catch (err) {
    return { exitCode: exitCodeFor(err), stdout: '', stderr: formatError(err, sourceName) };
  }
}
