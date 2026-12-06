// QA acceptance-test helpers: run the real CLI as a child process.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const BIN = join(here, '..', 'src', 'csv2json.js');

/** Run csv2json with args; `input` (string|Buffer) is piped to stdin (empty if omitted). */
export function cli(args = [], input = '') {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  const r = spawnSync(process.execPath, [BIN, ...args], { input: buf });
  return { status: r.status, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8'), raw: r.stdout };
}

let dir;
/** Write content to a fresh temp file and return its path. */
export function tmpFile(content, name = 'in.csv') {
  dir ??= mkdtempSync(join(tmpdir(), 'csv2json-qa-'));
  const p = join(mkdtempSync(join(dir, 'f-')), name);
  writeFileSync(p, content);
  return p;
}

/** Convert via stdin and parse; asserts nothing. */
export function conv(input, args = []) {
  const r = cli(args, input);
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : undefined };
}
