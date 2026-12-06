import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatError, exitCodeFor } from '../src/messages.js';
import { CsvError, InputError, UsageError } from '../src/errors.js';

const USAGE = 'Usage: csv2json [--pretty] [FILE]\n';

test('M1 not found (design worked example)', () => {
  assert.strictEqual(
    formatError(new InputError('NOT_FOUND', { path: 'missing.csv' }), 'missing.csv'),
    "csv2json: error: cannot open 'missing.csv': no such file or directory. Check the path and try again.\n",
  );
});

test('M2 permission denied', () => {
  assert.strictEqual(
    formatError(new InputError('PERMISSION', { path: 'secret.csv' }), 'secret.csv'),
    "csv2json: error: cannot open 'secret.csv': permission denied. Check the file's permissions or run as a user who can read it.\n",
  );
});

test('M3 unreadable with reason', () => {
  assert.strictEqual(
    formatError(new InputError('UNREADABLE', { path: 'dir', reason: 'is a directory' }), null),
    "csv2json: error: cannot read 'dir': is a directory. Make sure the path is a readable CSV file.\n",
  );
});

test('M4 unterminated quote uses the source name', () => {
  assert.strictEqual(
    formatError(new CsvError('UNTERMINATED_QUOTE', { line: 3 }), 'standard input'),
    'csv2json: error: standard input: unterminated quoted field starting at line 3. Add the missing closing double quote (") or check the input for a stray quote.\n',
  );
});

test('char after closing quote (OQ-3 copy)', () => {
  assert.strictEqual(
    formatError(new CsvError('CHAR_AFTER_QUOTE', { line: 7 }), 'data.csv'),
    'csv2json: error: data.csv: unexpected character after closing quote at line 7. Put the whole field in quotes and write any literal quote as "".\n',
  );
});

test('M5 field count (design worked example: literal "1 fields")', () => {
  assert.strictEqual(
    formatError(
      new CsvError('FIELD_COUNT', { record: 2, line: 3, fields: 1, expected: 2 }),
      'standard input',
    ),
    'csv2json: error: standard input: record 2 (line 3) has 1 fields, but the header has 2. Make every row have the same number of fields as the header.\n',
  );
});

test('U1 unrecognized option (design worked example)', () => {
  assert.strictEqual(
    formatError(new UsageError('UNKNOWN_OPTION', { option: '--bogus' }), null),
    "csv2json: error: unrecognized option '--bogus'.\n" + USAGE,
  );
});

test('U2 too many arguments', () => {
  assert.strictEqual(
    formatError(new UsageError('TOO_MANY_ARGS', { count: 3 }), null),
    'csv2json: error: too many arguments; expected at most one FILE but got 3.\n' + USAGE,
  );
});

test('untyped error is reported as an internal error', () => {
  assert.strictEqual(formatError(new Error('boom'), null), 'csv2json: error: internal error: boom\n');
});

test('every message starts with the prefix, ends in one newline and has no ANSI', () => {
  const errors = [
    new InputError('NOT_FOUND', { path: 'p' }),
    new InputError('PERMISSION', { path: 'p' }),
    new InputError('UNREADABLE', { path: 'p', reason: 'r' }),
    new CsvError('UNTERMINATED_QUOTE', { line: 1 }),
    new CsvError('CHAR_AFTER_QUOTE', { line: 1 }),
    new CsvError('FIELD_COUNT', { record: 1, line: 2, fields: 3, expected: 2 }),
    new UsageError('UNKNOWN_OPTION', { option: '-x' }),
    new UsageError('TOO_MANY_ARGS', { count: 2 }),
    new Error('x'),
  ];
  for (const err of errors) {
    const text = formatError(err, 'src');
    assert.ok(text.startsWith('csv2json: error: '), text);
    assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'), text);
    assert.ok(!text.includes('\x1b'), text);
  }
});

test('exitCodeFor: 2 for usage errors, 1 for everything else', () => {
  assert.strictEqual(exitCodeFor(new UsageError('UNKNOWN_OPTION', { option: '-x' })), 2);
  assert.strictEqual(exitCodeFor(new UsageError('TOO_MANY_ARGS', { count: 2 })), 2);
  assert.strictEqual(exitCodeFor(new InputError('NOT_FOUND', { path: 'p' })), 1);
  assert.strictEqual(exitCodeFor(new CsvError('FIELD_COUNT', {})), 1);
  assert.strictEqual(exitCodeFor(new Error('x')), 1);
});
