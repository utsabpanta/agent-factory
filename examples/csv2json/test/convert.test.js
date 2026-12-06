import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRecords, formatJson } from '../src/convert.js';
import { CsvError } from '../src/errors.js';

/** Builds parser-shaped rows; line defaults to index + 1. */
const rows = (...fieldLists) => fieldLists.map((fields, i) => ({ fields, line: i + 1 }));
/** Keys of one record (ordered entry list), in order. */
const keysOf = (rec) => rec.map(([k]) => k);

test('AC-5 exact compact output', () => {
  const out = formatJson(toRecords(rows(['name', 'age'], ['Ada', '36'], ['Alan', '41'])));
  assert.equal(out, '[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]\n');
});

test('AC-6 key order follows header, row order follows input', () => {
  const recs = toRecords(rows(['z', 'a', 'm'], ['1', '2', '3'], ['4', '5', '6']));
  assert.deepEqual(recs, [
    [['z', '1'], ['a', '2'], ['m', '3']],
    [['z', '4'], ['a', '5'], ['m', '6']],
  ]);
  assert.equal(formatJson(recs), '[{"z":"1","a":"2","m":"3"},{"z":"4","a":"5","m":"6"}]\n');
});

test('AC-6 integer-like headers keep column order (compact, review B1)', () => {
  const recs = toRecords(rows(['region', '2023', '2024'], ['EU', '10', '12']));
  assert.deepEqual(keysOf(recs[0]), ['region', '2023', '2024']);
  assert.equal(formatJson(recs), '[{"region":"EU","2023":"10","2024":"12"}]\n');
  assert.equal(
    formatJson(toRecords(rows(['b', '2', '1', '0'], ['x', 'y', 'z', 'w']))),
    '[{"b":"x","2":"y","1":"z","0":"w"}]\n',
  );
});

test('AC-6 integer-like headers keep column order (pretty, review B1)', () => {
  const recs = toRecords(rows(['b', '2', '1'], ['x', 'y', 'z'], ['p', 'q', 'r']));
  assert.equal(
    formatJson(recs, { pretty: true }),
    '[\n  {\n    "b": "x",\n    "2": "y",\n    "1": "z"\n  },\n' +
      '  {\n    "b": "p",\n    "2": "q",\n    "1": "r"\n  }\n]\n',
  );
});

test('pretty output is byte-identical to JSON.stringify(_, null, 2) for ordinary headers', () => {
  const recs = toRecords(rows(['name', 'age', 'note'], ['Ada', '36', 'a "q"\n'], ['Alan', '41', '']));
  const expected = [
    { name: 'Ada', age: '36', note: 'a "q"\n' },
    { name: 'Alan', age: '41', note: '' },
  ];
  assert.equal(formatJson(recs, { pretty: true }), JSON.stringify(expected, null, 2) + '\n');
  assert.equal(formatJson(recs), JSON.stringify(expected) + '\n');
  const single = toRecords(rows(['k'], ['v']));
  assert.equal(formatJson(single, { pretty: true }), JSON.stringify([{ k: 'v' }], null, 2) + '\n');
});

test('AC-7 header only → []; AC-8 no rows → []', () => {
  assert.deepEqual(toRecords(rows(['a', 'b'])), []);
  assert.deepEqual(toRecords([]), []);
});

test('AC-9 values stay strings, empty stays ""', () => {
  const [rec] = toRecords(rows(['n', 'b', 'e'], ['36', 'true', '']));
  for (const [, v] of rec) assert.equal(typeof v, 'string');
  assert.deepEqual(rec, [['n', '36'], ['b', 'true'], ['e', '']]);
  assert.equal(formatJson([rec]), '[{"n":"36","b":"true","e":""}]\n');
});

test('AC-18 short row → FIELD_COUNT with line passed through', () => {
  const input = [
    { fields: ['a', 'b'], line: 1 },
    { fields: ['1', '2'], line: 2 },
    { fields: ['3'], line: 5 }, // line ≠ record + 1 (multi-line quoted field earlier)
  ];
  assert.throws(() => toRecords(input), (e) =>
    e instanceof CsvError && e.code === 'FIELD_COUNT' &&
    e.details.record === 2 && e.details.line === 5 &&
    e.details.fields === 1 && e.details.expected === 2);
});

test('AC-18 long row → FIELD_COUNT; only the first mismatch is reported', () => {
  const input = rows(['a', 'b'], ['1', '2', '3'], ['x']);
  assert.throws(() => toRecords(input), (e) =>
    e instanceof CsvError && e.code === 'FIELD_COUNT' &&
    e.details.record === 1 && e.details.line === 2 &&
    e.details.fields === 3 && e.details.expected === 2);
});

test('prototype-ish headers become own keys', () => {
  const recs = toRecords(rows(['__proto__', 'constructor', 'toString'], ['p', 'c', 't']));
  assert.deepEqual(keysOf(recs[0]), ['__proto__', 'constructor', 'toString']);
  const out = formatJson(recs);
  assert.equal(out, '[{"__proto__":"p","constructor":"c","toString":"t"}]\n');
  // JSON.parse defines "__proto__" as an own key, proving it is in the text.
  assert.ok(Object.hasOwn(JSON.parse(out)[0], '__proto__'));
});

test('duplicate header: first position, last value wins; empty header → ""', () => {
  const recs = toRecords(rows(['a', 'b', 'a', ''], ['1', '2', '3', '4']));
  assert.deepEqual(recs[0], [['a', '3'], ['b', '2'], ['', '4']]);
  assert.equal(formatJson(recs), '[{"a":"3","b":"2","":"4"}]\n');
  assert.equal(formatJson(toRecords(rows(['a', 'a'], ['1', '2']))), '[{"a":"2"}]\n');
  assert.equal(
    formatJson(toRecords(rows(['a', 'a'], ['1', '2'])), { pretty: true }),
    '[\n  {\n    "a": "2"\n  }\n]\n',
  );
});

test('AC-19 compact output is a single line without spaces between tokens', () => {
  const out = formatJson(toRecords(rows(['a', 'b'], ['1', '2'], ['3', '4'])));
  assert.equal(out.indexOf('\n'), out.length - 1);
  assert.ok(!out.includes(' '));
});

test('AC-20 pretty output: indented with spaces, same data, one trailing newline', () => {
  const recs = toRecords(rows(['a', 'b'], ['1', '2'], ['3', '4']));
  const compact = formatJson(recs);
  const pretty = formatJson(recs, { pretty: true });
  const lines = pretty.split('\n');
  assert.ok(lines.length > 3);
  assert.ok(lines.some((l) => l.startsWith('  ')));
  assert.ok(!pretty.includes('\t'));
  assert.ok(pretty.endsWith('}\n]\n'));
  assert.ok(!pretty.endsWith('\n\n'));
  assert.deepEqual(JSON.parse(pretty), JSON.parse(compact));
});

test('empty array is "[]\\n" in both modes', () => {
  assert.equal(formatJson([]), '[]\n');
  assert.equal(formatJson([], { pretty: true }), '[]\n');
  assert.equal(formatJson([], {}), '[]\n');
});

test('AC-16 special characters round-trip through JSON', () => {
  for (const v of ['say "hi"', 'back\\slash', 'line\nbreak', 'ctl\u0001', '東京', 'Zoë\ttab']) {
    const out = formatJson(toRecords(rows(['k'], [v])));
    assert.equal(JSON.parse(out)[0].k, v);
    assert.equal(out.indexOf('\n'), out.length - 1);
  }
});
