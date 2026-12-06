// QA acceptance tests: AC-5 .. AC-16 (shape, quoting, parsing, escaping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conv } from './qa-helpers.js';

test('AC-5: documented example produces the documented array', () => {
  const r = conv('name,age\nAda,36\nAlan,41\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ name: 'Ada', age: '36' }, { name: 'Alan', age: '41' }]);
});

test('AC-6: keys follow header column order; objects follow input row order', () => {
  const r = conv('z,a,m\n3,1,2\nc,a,b\nlast,x,y\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json.map((o) => Object.keys(o)), [['z', 'a', 'm'], ['z', 'a', 'm'], ['z', 'a', 'm']]);
  assert.deepEqual(r.json.map((o) => o.z), ['3', 'c', 'last']);
  // Raw text order as well (not only parsed-object order).
  assert.ok(r.stdout.indexOf('"z"') < r.stdout.indexOf('"a"'));
  assert.ok(r.stdout.indexOf('"a"') < r.stdout.indexOf('"m"'));
});

test('AC-6: numeric-looking header names keep column order in raw output', () => {
  // JS objects reorder integer-like keys; the raw output text must still follow header order.
  // e.g. a spreadsheet export with year columns.
  const r = conv('region,2023,2024\nEU,10,12\n');
  assert.equal(r.status, 0);
  const s = r.stdout;
  assert.ok(s.indexOf('"region"') < s.indexOf('"2023"') && s.indexOf('"2023"') < s.indexOf('"2024"'), `raw output: ${s}`);
});

test('AC-7: header only -> [] and exit 0 (with and without trailing newline)', () => {
  for (const input of ['name,age\n', 'name,age']) {
    const r = conv(input);
    assert.equal(r.status, 0);
    assert.deepEqual(r.json, []);
  }
});

test('AC-8: zero-byte input -> [] and exit 0', () => {
  const r = conv('');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, []);
});

test('AC-9: all values are strings; empty field -> ""', () => {
  const r = conv('n,b,e,f,z\n36,true,,1.5,null\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ n: '36', b: 'true', e: '', f: '1.5', z: 'null' }]);
  for (const v of Object.values(r.json[0])) assert.equal(typeof v, 'string');
});

test('AC-9: trailing empty field and quoted empty field are ""', () => {
  const r = conv('a,b,c\n1,"",\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ a: '1', b: '', c: '' }]);
});

test('AC-10: quoted comma stays in one value, columns do not shift', () => {
  const r = conv('name,city\n"Smith, John",Paris\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ name: 'Smith, John', city: 'Paris' }]);
});

test('AC-11: quoted line break kept in one value, record not split', () => {
  const r = conv('id,note\n1,"line one\nline two"\n2,x\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ id: '1', note: 'line one\nline two' }, { id: '2', note: 'x' }]);
});

test('AC-12: doubled quotes become a literal quote', () => {
  const r = conv('q\n"She said ""hi"""\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ q: 'She said "hi"' }]);
});

test('AC-13: CRLF input equals LF input; no stray \\r', () => {
  const lf = 'name,age\nAda,36\nAlan,41\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  const a = conv(lf);
  const b = conv(crlf);
  assert.equal(b.status, 0);
  assert.equal(b.stdout, a.stdout);
  for (const o of b.json) for (const [k, v] of Object.entries(o)) {
    assert.ok(!k.includes('\r') && !v.includes('\r'));
  }
});

test('AC-13: \\r inside a quoted field is preserved', () => {
  const r = conv('a,b\r\n"x\r\ny",z\r\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ a: 'x\r\ny', b: 'z' }]);
});

test('AC-14: trailing newline does not add an object (LF and CRLF)', () => {
  const pairs = [['a,b\n1,2', 'a,b\n1,2\n'], ['a,b\r\n1,2', 'a,b\r\n1,2\r\n']];
  for (const [without, withNl] of pairs) {
    const x = conv(without);
    const y = conv(withNl);
    assert.equal(x.status, 0);
    assert.equal(y.status, 0);
    assert.equal(x.stdout, y.stdout);
    assert.equal(y.json.length, 1);
  }
});

test('AC-15: quoted headers (with commas, newlines, doubled quotes) used as keys without quotes', () => {
  const r = conv('"last, first","say ""x""","multi\nline",plain\n1,2,3,4\n');
  assert.equal(r.status, 0);
  assert.deepEqual(Object.keys(r.json[0]), ['last, first', 'say "x"', 'multi\nline', 'plain']);
  assert.deepEqual(Object.values(r.json[0]), ['1', '2', '3', '4']);
});

test('AC-16: JSON-special chars and non-ASCII round-trip exactly', () => {
  const values = ['back\\slash', 'quote "q"', 'tab\there', 'nl\nhere', 'bell\u0007ctl\u0001', 'Zoë 東京 😀', 'ü\u0000z'];
  const csv = 'v\n' + values.map((v) => '"' + v.replace(/"/g, '""') + '"').join('\n') + '\n';
  const r = conv(csv);
  assert.equal(r.status, 0);
  assert.deepEqual(r.json.map((o) => o.v), values);
});

test('AC-16: non-ASCII header and value from file input round-trip', () => {
  const r = conv('名前,città\nZoë,東京\n');
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, [{ 名前: 'Zoë', città: '東京' }]);
});
