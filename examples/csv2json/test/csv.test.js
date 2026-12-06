import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.js';
import { CsvError } from '../src/errors.js';

const isCsvError = (code, line) => (e) =>
  e instanceof CsvError && e.name === 'CsvError' && e.code === code && e.details.line === line;

test('AC-5 sample: one row per line with 1-based start lines', () => {
  assert.deepStrictEqual(parseCsv('name,age\nAda,36\nAlan,41\n'), [
    { fields: ['name', 'age'], line: 1 },
    { fields: ['Ada', '36'], line: 2 },
    { fields: ['Alan', '41'], line: 3 },
  ]);
});

test('AC-10 quoted comma stays in one field', () => {
  assert.deepStrictEqual(parseCsv('a,"Smith, John",c'), [
    { fields: ['a', 'Smith, John', 'c'], line: 1 },
  ]);
});

test('AC-11 quoted LF is kept verbatim and counted as a line', () => {
  assert.deepStrictEqual(parseCsv('h1,h2\n"multi\nline",x\nnext,y\n'), [
    { fields: ['h1', 'h2'], line: 1 },
    { fields: ['multi\nline', 'x'], line: 2 },
    { fields: ['next', 'y'], line: 4 },
  ]);
});

test('AC-11 quoted CRLF is kept verbatim and counted as one line', () => {
  assert.deepStrictEqual(parseCsv('h1,h2\r\n"a\r\nb\r\nc",x\r\nnext,y\r\n'), [
    { fields: ['h1', 'h2'], line: 1 },
    { fields: ['a\r\nb\r\nc', 'x'], line: 2 },
    { fields: ['next', 'y'], line: 5 },
  ]);
});

test('quoted lone CR is kept verbatim and counted as a line', () => {
  assert.deepStrictEqual(parseCsv('"a\rb"\rnext'), [
    { fields: ['a\rb'], line: 1 },
    { fields: ['next'], line: 3 },
  ]);
});

test('AC-12 doubled quotes become one quote; "" alone is empty', () => {
  assert.deepStrictEqual(parseCsv('"She said ""hi""",""'), [
    { fields: ['She said "hi"', ''], line: 1 },
  ]);
  assert.deepStrictEqual(parseCsv('""""'), [{ fields: ['"'], line: 1 }]);
});

test('AC-13 CRLF, LF and lone CR give identical rows with no \\r in values', () => {
  const lf = parseCsv('name,age\nAda,36\nAlan,41\n');
  const crlf = parseCsv('name,age\r\nAda,36\r\nAlan,41\r\n');
  const cr = parseCsv('name,age\rAda,36\rAlan,41\r');
  assert.deepStrictEqual(crlf, lf);
  assert.deepStrictEqual(cr, lf);
  for (const row of crlf) for (const f of row.fields) assert.ok(!f.includes('\r'));
});

test('AC-14 trailing LF or CRLF adds no row', () => {
  const without = parseCsv('a,b\n1,2');
  assert.deepStrictEqual(parseCsv('a,b\n1,2\n'), without);
  assert.deepStrictEqual(parseCsv('a,b\r\n1,2\r\n'), without);
  assert.deepStrictEqual(parseCsv('a,b\n'), [{ fields: ['a', 'b'], line: 1 }]);
});

test('OQ-5 extra blank line is a record with one empty field', () => {
  assert.deepStrictEqual(parseCsv('a,b\n\n'), [
    { fields: ['a', 'b'], line: 1 },
    { fields: [''], line: 2 },
  ]);
});

test('AC-15 quoted header names are unquoted', () => {
  assert.deepStrictEqual(parseCsv('"first, name","x"\n1,2'), [
    { fields: ['first, name', 'x'], line: 1 },
    { fields: ['1', '2'], line: 2 },
  ]);
});

test('AC-8 / A6 empty input, BOM-only input and BOM stripping', () => {
  assert.deepStrictEqual(parseCsv(''), []);
  assert.deepStrictEqual(parseCsv('﻿'), []);
  assert.deepStrictEqual(parseCsv('﻿a,b\n1,2'), [
    { fields: ['a', 'b'], line: 1 },
    { fields: ['1', '2'], line: 2 },
  ]);
  // Only one leading BOM is stripped; a BOM elsewhere is data.
  assert.deepStrictEqual(parseCsv('a,﻿b'), [{ fields: ['a', '﻿b'], line: 1 }]);
});

test('AC-17 unterminated quote reports the line of the opening quote', () => {
  assert.throws(() => parseCsv('"abc'), isCsvError('UNTERMINATED_QUOTE', 1));
  assert.throws(() => parseCsv('a,b\n1,2\nx,"open\nmore\n'), isCsvError('UNTERMINATED_QUOTE', 3));
  // Line breaks inside an earlier quoted field are counted.
  assert.throws(
    () => parseCsv('a,b\r\n"x\r\ny",1\r\n2,"oops'),
    isCsvError('UNTERMINATED_QUOTE', 4),
  );
});

test('OQ-3 character after closing quote is an error; inner quote is literal', () => {
  assert.throws(() => parseCsv('"ab"x'), isCsvError('CHAR_AFTER_QUOTE', 1));
  assert.throws(() => parseCsv('h\n"multi\nline" ,x'), isCsvError('CHAR_AFTER_QUOTE', 3));
  assert.deepStrictEqual(parseCsv('ab"c'), [{ fields: ['ab"c'], line: 1 }]);
  assert.deepStrictEqual(parseCsv(' "a"'), [{ fields: [' "a"'], line: 1 }]);
});

test('AC-9 empty fields, including trailing commas', () => {
  assert.deepStrictEqual(parseCsv('a,,'), [{ fields: ['a', '', ''], line: 1 }]);
  assert.deepStrictEqual(parseCsv(','), [{ fields: ['', ''], line: 1 }]);
  assert.deepStrictEqual(parseCsv('a,\nb,'), [
    { fields: ['a', ''], line: 1 },
    { fields: ['b', ''], line: 2 },
  ]);
  assert.deepStrictEqual(parseCsv('"",x'), [{ fields: ['', 'x'], line: 1 }]);
});

test('AC-16 non-ASCII, backslash and tab are preserved exactly', () => {
  assert.deepStrictEqual(parseCsv('Zoë,東京\nback\\slash,tab\there'), [
    { fields: ['Zoë', '東京'], line: 1 },
    { fields: ['back\\slash', 'tab\there'], line: 2 },
  ]);
});

test('linear time on large inputs (no quadratic blow-up)', () => {
  const big = 'a,"b ""q"" c",d\n'.repeat(200_000);
  const t0 = Date.now();
  const rows = parseCsv(big);
  assert.equal(rows.length, 200_000);
  assert.deepStrictEqual(rows[199_999], { fields: ['a', 'b "q" c', 'd'], line: 200_000 });
  assert.ok(Date.now() - t0 < 5000);
});
