// QA acceptance tests: AC-17, AC-18 (malformed input), AC-19, AC-20 (formatting), AC-23 (usage).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cli, conv, tmpFile } from './qa-helpers.js';

test('AC-17: unterminated quoted field -> stderr, no stdout, non-zero', () => {
  for (const input of ['a,b\n1,"oops\n', 'a,b\n1,"never closed', '"hdr\n1\n']) {
    const r = cli([], input);
    assert.notEqual(r.status, 0, JSON.stringify(input));
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.length > 0);
  }
});

test('AC-17: unterminated quote from file and with --pretty', () => {
  const p = tmpFile('a\n"x\n');
  for (const args of [[p], ['--pretty', p]]) {
    const r = cli(args);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.length > 0);
  }
});

test('AC-18: short row -> stderr identifies the row, no stdout, non-zero', () => {
  const r = cli([], 'name,age\nAda,36\nAlan\n');
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  // Offending row: record 2 / line 3.
  assert.match(r.stderr, /record 2|line 3/);
});

test('AC-18: long row -> stderr identifies the row, no stdout, non-zero', () => {
  const r = cli([], 'a,b\n1,2\n3,4\n5,6,7\n');
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /record 3|line 4/);
});

test('AC-18: offending row identified correctly after an embedded quoted newline (design §5 line counting)', () => {
  const r = cli([], 'a,b\n1,"x\ny"\n2\n');
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /record 2 \(line 4\)/);
});

test('AC-18: no partial JSON even when earlier rows were valid (first row bad)', () => {
  const r = cli([], 'a,b\n1\n2,3\n');
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /record 1|line 2/);
});

test('AC-19: compact output has no line breaks / indentation; at most one trailing newline', () => {
  const r = conv('name,age\nAda,36\nAlan,41\n');
  assert.equal(r.status, 0);
  const body = r.stdout.endsWith('\n') ? r.stdout.slice(0, -1) : r.stdout;
  assert.ok(!body.includes('\n') && !body.includes('\r'));
  assert.equal(body, '[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]');
});

test('AC-19: embedded newlines in values are escaped, so compact output stays one line', () => {
  const r = conv('a\n"x\ny"\n');
  assert.equal(r.status, 0);
  const body = r.stdout.replace(/\n$/, '');
  assert.ok(!body.includes('\n'));
  assert.deepEqual(r.json, [{ a: 'x\ny' }]);
});

test('AC-20: --pretty output is multi-line, indented, and parses equal to compact', () => {
  const csv = 'name,age\nAda,36\nAlan,41\n';
  const p = conv(csv, ['--pretty']);
  const c = conv(csv);
  assert.equal(p.status, 0);
  const lines = p.stdout.replace(/\n$/, '').split('\n');
  assert.ok(lines.length > 2, 'multiple lines');
  // Nested elements are indented: object lines and key lines start with whitespace,
  // and key lines are indented deeper than object-open lines.
  const objLine = lines.find((l) => l.trim() === '{');
  const keyLine = lines.find((l) => l.trim().startsWith('"name"'));
  assert.ok(objLine && /^\s+\{$/.test(objLine), `object line indented: ${objLine}`);
  const ind = (l) => l.length - l.trimStart().length;
  assert.ok(ind(keyLine) > ind(objLine), 'keys indented deeper than objects');
  assert.deepEqual(p.json, c.json);
});

test('AC-20: --pretty for empty/header-only input parses equal to compact', () => {
  for (const csv of ['', 'a,b\n']) {
    const p = conv(csv, ['--pretty']);
    assert.equal(p.status, 0);
    assert.deepEqual(p.json, []);
  }
});

test('AC-23: unrecognized option -> stderr message, non-zero exit, no stdout', () => {
  for (const args of [['--bogus'], ['--bogus', tmpFile('a\n1\n')], ['-x']]) {
    const r = cli(args, 'a\n1\n');
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.includes(args[0]) || /usage/i.test(r.stderr), r.stderr);
  }
});

test('AC-23: --bogus combined with --pretty still errors', () => {
  const r = cli(['--pretty', '--bogus'], 'a\n1\n');
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.length > 0);
});
