// QA regression tests for BUG-1 (AC-6: integer-like header names must keep header column order).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cli, tmpFile } from './qa-helpers.js';

function keyOrder(text, keys) {
  const idx = keys.map((k) => text.indexOf(JSON.stringify(k)));
  assert.ok(idx.every((i) => i >= 0), `missing key in: ${text}`);
  for (let i = 1; i < idx.length; i++) assert.ok(idx[i - 1] < idx[i], `key order wrong in: ${text}`);
}

test('AC-6 (BUG-1 regression): integer-like headers keep column order, compact', () => {
  const r = cli([], 'b,2,1\nx,y,z\n');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '[{"b":"x","2":"y","1":"z"}]\n');
});

test('AC-6 (BUG-1 regression): integer-like headers keep column order with --pretty (file input)', () => {
  const p = tmpFile('region,2023,2024\nEU,10,12\nUS,11,13\n');
  const r = cli(['--pretty', p]);
  assert.equal(r.status, 0);
  const lines = r.stdout.split('\n').filter((l) => l.includes(':'));
  assert.deepEqual(lines.map((l) => l.trim().split(':')[0]), ['"region"', '"2023"', '"2024"', '"region"', '"2023"', '"2024"']);
  keyOrder(r.stdout, ['region', '2023', '2024']);
  // AC-20: pretty parses equal to compact
  assert.deepEqual(JSON.parse(r.stdout), JSON.parse(cli([p]).stdout));
});

test('AC-6/AC-9 (BUG-1 regression): values stay paired with their own keys', () => {
  const r = cli([], '10,a,0\nten,A,zero\n');
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), [{ 10: 'ten', a: 'A', 0: 'zero' }]);
  keyOrder(r.stdout, ['10', 'a', '0']);
});
