import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/args.js';
import { UsageError } from '../src/errors.js';

const isUsage = (code, details) => (e) =>
  e instanceof UsageError && e.code === code &&
  Object.entries(details).every(([k, v]) => e.details[k] === v);

test('no args → stdin, compact', () => {
  assert.deepEqual(parseArgs([]), { pretty: false, file: null });
});

test('single positional is the file', () => {
  assert.deepEqual(parseArgs(['f.csv']), { pretty: false, file: 'f.csv' });
});

test('AC-21 --pretty position does not matter', () => {
  const a = parseArgs(['--pretty', 'f.csv']);
  const b = parseArgs(['f.csv', '--pretty']);
  assert.deepEqual(a, { pretty: true, file: 'f.csv' });
  assert.deepEqual(b, a);
});

test('--pretty alone reads stdin; repeated --pretty is idempotent', () => {
  assert.deepEqual(parseArgs(['--pretty']), { pretty: true, file: null });
  assert.deepEqual(parseArgs(['--pretty', '--pretty']), { pretty: true, file: null });
});

test('AC-23 unknown option is reported as typed', () => {
  assert.throws(() => parseArgs(['--bogus', 'f.csv']), isUsage('UNKNOWN_OPTION', { option: '--bogus' }));
});

for (const opt of ['-', '--', '--help', '-p', '--pretty=1', '--version']) {
  test(`${JSON.stringify(opt)} is an unknown option`, () => {
    assert.throws(() => parseArgs([opt]), isUsage('UNKNOWN_OPTION', { option: opt }));
  });
}

test('first unknown option in argv order is reported', () => {
  assert.throws(() => parseArgs(['f.csv', '-x', '--y']), isUsage('UNKNOWN_OPTION', { option: '-x' }));
});

test('two positionals → TOO_MANY_ARGS with count', () => {
  assert.throws(() => parseArgs(['a', 'b']), isUsage('TOO_MANY_ARGS', { count: 2 }));
  assert.throws(() => parseArgs(['a', '--pretty', 'b', 'c']), isUsage('TOO_MANY_ARGS', { count: 3 }));
});

test('unknown option wins over too many positionals', () => {
  assert.throws(() => parseArgs(['--bogus', 'a', 'b']), isUsage('UNKNOWN_OPTION', { option: '--bogus' }));
  assert.throws(() => parseArgs(['a', 'b', '--bogus']), isUsage('UNKNOWN_OPTION', { option: '--bogus' }));
});

test('empty-string argument is a positional', () => {
  assert.deepEqual(parseArgs(['']), { pretty: false, file: '' });
});
