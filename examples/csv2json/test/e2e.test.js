import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../src/csv2json.js', import.meta.url));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'csv2json-e2e-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const SAMPLE = 'name,age\nAda,36\nAlan,41\n';
const SAMPLE_JSON = '[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]\n';
const USAGE = 'Usage: csv2json [--pretty] [FILE]';

const captured = [];
function cli(args, input) {
  const r = spawnSync(process.execPath, [BIN, ...args], { input: input ?? '', encoding: 'utf8' });
  captured.push(r.stdout, r.stderr);
  return r;
}

let n = 0;
function file(content) {
  const p = path.join(DIR, `f${n++}.csv`);
  fs.writeFileSync(p, content);
  return p;
}

test('AC-1 / AC-22 file path → exact JSON, empty stderr, status 0', () => {
  const r = cli([file(SAMPLE)]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, SAMPLE_JSON);
  assert.equal(r.stderr, '');
});

test('AC-2 / AC-21 stdin output equals file output, compact and pretty', () => {
  const p = file(SAMPLE);
  for (const flags of [[], ['--pretty']]) {
    const viaFile = cli([...flags, p]);
    const viaStdin = cli(flags, SAMPLE);
    assert.equal(viaFile.status, 0);
    assert.equal(viaStdin.status, 0);
    assert.equal(viaStdin.stdout, viaFile.stdout);
    assert.equal(viaStdin.stderr, '');
  }
  assert.equal(cli([p, '--pretty']).stdout, cli(['--pretty', p]).stdout);
});

test('AC-3 nonexistent path → status 1, empty stdout, path in stderr', () => {
  const p = path.join(DIR, 'missing.csv');
  const r = cli([p]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr,
    `csv2json: error: cannot open '${p}': no such file or directory. Check the path and try again.\n`);
});

test('AC-4 unreadable file (chmod 000) → status 1, M2', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    t.skip('cannot revoke read permission on win32 or as root');
    return;
  }
  const p = file(SAMPLE);
  fs.chmodSync(p, 0o000);
  try {
    const r = cli([p]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr,
      `csv2json: error: cannot open '${p}': permission denied. Check the file's permissions or run as a user who can read it.\n`);
  } finally {
    fs.chmodSync(p, 0o644);
  }
});

test('AC-4 directory path → status 1, M3 "is a directory"', () => {
  const r = cli([DIR]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr,
    `csv2json: error: cannot read '${DIR}': is a directory. Make sure the path is a readable CSV file.\n`);
});

test('AC-11 / AC-13 CRLF file with quoted multi-line field equals LF version', () => {
  const lf = cli([file('a,b\n1,"x\ny"\n2,z\n')]);
  const crlf = cli([file('a,b\r\n1,"x\ny"\r\n2,z\r\n')]);
  assert.equal(lf.status, 0);
  assert.equal(crlf.status, 0);
  assert.equal(crlf.stdout, lf.stdout);
  assert.equal(lf.stdout, '[{"a":"1","b":"x\\ny"},{"a":"2","b":"z"}]\n');
});

test('AC-17 unterminated quote → status 1, empty stdout', () => {
  const p = file('a,b\n1,2\n3,"oops\n');
  const r = cli([p]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr,
    `csv2json: error: ${p}: unterminated quoted field starting at line 3. Add the missing closing double quote (") or check the input for a stray quote.\n`);
});

test('AC-18 field count mismatch → status 1, stderr names record and line', () => {
  const p = file('name,age\nAda,36\nAlan\n');
  const r = cli([p]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr,
    `csv2json: error: ${p}: record 2 (line 3) has 1 fields, but the header has 2. Make every row have the same number of fields as the header.\n`);
});

test('AC-8 zero-byte file → "[]\\n", status 0', () => {
  const r = cli([file('')]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '[]\n');
  assert.equal(r.stderr, '');
});

test('AC-23 unknown option → status 2, usage on stderr, empty stdout', () => {
  const r = cli(['--bogus', file(SAMPLE)]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `csv2json: error: unrecognized option '--bogus'.\n${USAGE}\n`);
});

test('too many arguments → status 2', () => {
  const r = cli(['a.csv', 'b.csv']);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `csv2json: error: too many arguments; expected at most one FILE but got 2.\n${USAGE}\n`);
});

test('AC-19 compact is one line; AC-20 pretty is multi-line with equal data', () => {
  const p = file(SAMPLE);
  const compact = cli([p]).stdout;
  const pretty = cli(['--pretty', p]).stdout;
  assert.match(compact, /^[^\n]*\n$/);
  assert.ok(pretty.split('\n').length > 2);
  assert.ok(!pretty.includes('\t'));
  assert.deepEqual(JSON.parse(pretty), JSON.parse(compact));
});

test('AC-16 / A11Y-8 non-ASCII round-trips through a real process', () => {
  const csv = 'name,city\nZoë,東京\n';
  const viaFile = cli([file(csv)]);
  const viaStdin = cli([], csv);
  assert.equal(viaFile.stdout, '[{"name":"Zoë","city":"東京"}]\n');
  assert.equal(viaStdin.stdout, viaFile.stdout);
});

test('A11Y-1 no ANSI escapes in any captured output', () => {
  assert.ok(captured.length > 0);
  for (const s of captured) assert.ok(!String(s).includes('\x1b'));
});
