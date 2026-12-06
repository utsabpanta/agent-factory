// QA acceptance tests: AC-1 .. AC-4 (input sources), AC-21, AC-22.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, tmpFile } from './qa-helpers.js';

const CSV = 'name,age\nAda,36\nAlan,41\n';
const EXPECTED = [{ name: 'Ada', age: '36' }, { name: 'Alan', age: '41' }];

test('AC-1: readable file path -> JSON on stdout, exit 0', () => {
  const r = cli([tmpFile(CSV)]);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), EXPECTED);
});

test('AC-2: stdin output is byte-for-byte identical to file output', () => {
  const inputs = [CSV, 'a,"b\nc"\r\n1,"x,""y"""\r\n', 'h\n', '', 'k\nZoë 東京\n'];
  for (const content of inputs) {
    const f = cli([tmpFile(content)]);
    const s = cli([], content);
    assert.equal(f.status, 0);
    assert.equal(s.status, 0);
    assert.ok(Buffer.compare(f.raw, s.raw) === 0, `mismatch for ${JSON.stringify(content)}`);
  }
});

test('AC-2: stdin vs file identical with --pretty too', () => {
  const f = cli(['--pretty', tmpFile(CSV)]);
  const s = cli(['--pretty'], CSV);
  assert.ok(Buffer.compare(f.raw, s.raw) === 0);
});

test('AC-3: nonexistent path -> stderr names path, empty stdout, non-zero exit', () => {
  const missing = join(mkdtempSync(join(tmpdir(), 'csv2json-qa-miss-')), 'no-such-file.csv');
  const r = cli([missing]);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes(missing), `stderr should mention path: ${r.stderr}`);
});

test('AC-3: relative nonexistent path as typed is identified', () => {
  const r = cli(['definitely-missing-qa.csv']);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes('definitely-missing-qa.csv'));
});

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
test('AC-4: unreadable (permission denied) file -> stderr message, empty stdout, non-zero', { skip: isRoot ? 'running as root; permissions not enforced' : false }, () => {
  const p = tmpFile(CSV);
  chmodSync(p, 0o000);
  try {
    const r = cli([p]);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.length > 0);
  } finally {
    chmodSync(p, 0o600);
  }
});

test('AC-4 (design E3): directory path -> stderr message, empty stdout, non-zero', () => {
  const d = mkdtempSync(join(tmpdir(), 'csv2json-qa-dir-'));
  const r = cli([d]);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.length > 0);
});

test('AC-21: --pretty works with file path (before and after) and stdin', () => {
  const p = tmpFile(CSV);
  for (const args of [['--pretty', p], [p, '--pretty']]) {
    const r = cli(args);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.trimEnd().includes('\n'), 'pretty output is multi-line');
    assert.deepEqual(JSON.parse(r.stdout), EXPECTED);
  }
  const s = cli(['--pretty'], CSV);
  assert.equal(s.status, 0);
  assert.ok(s.stdout.trimEnd().includes('\n'));
  assert.deepEqual(JSON.parse(s.stdout), EXPECTED);
});

test('AC-22: successful runs write nothing to stderr (file, stdin, pretty, empty)', () => {
  const p = tmpFile(CSV);
  for (const [args, input] of [[[p], ''], [[], CSV], [['--pretty'], CSV], [[], ''], [[], 'h\n']]) {
    const r = cli(args, input);
    assert.equal(r.status, 0);
    assert.equal(r.stderr, '');
    JSON.parse(r.stdout);
  }
});

test('AC-22: on errors, stdout is empty and message goes to stderr', () => {
  const cases = [
    [['nope-qa.csv'], ''],
    [[], 'a\n"x\n'],
    [[], 'a,b\n1\n'],
    [['--bogus'], CSV],
    [['--pretty'], 'a,b\n1,2,3\n'],
  ];
  for (const [args, input] of cases) {
    const r = cli(args, input);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.length > 0);
  }
});
