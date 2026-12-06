import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSource } from '../src/input.js';
import { InputError } from '../src/errors.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'csv2json-input-'));
const osError = (code) => Object.assign(new Error(code), { code });
const rejecting = (err) => async () => { throw err; };
const isInput = (code, details) => (e) =>
  e instanceof InputError && e.code === code &&
  Object.entries(details).every(([k, v]) => e.details[k] === v);

async function* gen(...chunks) { for (const c of chunks) yield c; }

test('AC-1 reads a real file; sourceName is the path as given', async () => {
  const dir = tmpDir();
  try {
    const p = path.join(dir, 'a.csv');
    fs.writeFileSync(p, 'name,age\r\nZoë,36\r\n');
    const r = await readSource(p);
    assert.deepEqual(r, { text: 'name,age\r\nZoë,36\r\n', sourceName: p });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-3 missing path → NOT_FOUND with path', async () => {
  const dir = tmpDir();
  try {
    const p = path.join(dir, 'missing.csv');
    await assert.rejects(readSource(p), isInput('NOT_FOUND', { path: p }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-4 injected EACCES / EPERM → PERMISSION', async () => {
  for (const code of ['EACCES', 'EPERM']) {
    await assert.rejects(readSource('x.csv', { readFile: rejecting(osError(code)) }),
      isInput('PERMISSION', { path: 'x.csv' }));
  }
});

test('AC-4 real directory → UNREADABLE "is a directory"', async () => {
  const dir = tmpDir();
  try {
    await assert.rejects(readSource(dir), isInput('UNREADABLE', { path: dir, reason: 'is a directory' }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('known OS codes map to fixed reasons', async () => {
  const table = {
    EISDIR: 'is a directory',
    ENOTDIR: 'not a directory',
    ELOOP: 'too many levels of symbolic links',
    ENAMETOOLONG: 'file name too long',
    EIO: 'input/output error',
  };
  for (const [code, reason] of Object.entries(table)) {
    await assert.rejects(readSource('f', { readFile: rejecting(osError(code)) }),
      isInput('UNREADABLE', { path: 'f', reason }));
  }
});

test('unknown code → lowercased code; no code → lowercased message', async () => {
  await assert.rejects(readSource('f', { readFile: rejecting(osError('EWEIRD')) }),
    isInput('UNREADABLE', { reason: 'eweird' }));
  await assert.rejects(readSource('f', { readFile: rejecting(new Error('Disk ON Fire')) }),
    isInput('UNREADABLE', { reason: 'disk on fire' }));
});

test('EMFILE / EBUSY map to readable reasons', async () => {
  await assert.rejects(readSource('f', { readFile: rejecting(osError('EMFILE')) }),
    isInput('UNREADABLE', { path: 'f', reason: 'too many open files' }));
  await assert.rejects(readSource('f', { readFile: rejecting(osError('EBUSY')) }),
    isInput('UNREADABLE', { path: 'f', reason: 'resource busy or locked' }));
});

test('AC-2 / AC-16 stdin: multi-byte char split across chunks decodes correctly', async () => {
  const bytes = Buffer.from('a\nZoë\n', 'utf8');
  const i = bytes.indexOf(0xc3);
  const r = await readSource(null, { stdin: gen(bytes.subarray(0, i + 1), bytes.subarray(i + 1)) });
  assert.deepEqual(r, { text: 'a\nZoë\n', sourceName: 'standard input' });
});

test('stdin: string chunks are accepted', async () => {
  const r = await readSource(null, { stdin: gen('a,b\n', '東京,x\n') });
  assert.equal(r.text, 'a,b\n東京,x\n');
});

test('stdin: empty → ""', async () => {
  const r = await readSource(null, { stdin: gen() });
  assert.deepEqual(r, { text: '', sourceName: 'standard input' });
});

test('stdin: read error → UNREADABLE for standard input', async () => {
  async function* broken() { yield Buffer.from('a'); throw osError('EIO'); }
  await assert.rejects(readSource(null, { stdin: broken() }),
    isInput('UNREADABLE', { path: 'standard input', reason: 'input/output error' }));
});

test('BOM is preserved (the parser strips it)', async () => {
  const bom = Buffer.from([0xef, 0xbb, 0xbf, 0x61]);
  assert.equal((await readSource('f', { readFile: async () => bom })).text, '﻿a');
  assert.equal((await readSource(null, { stdin: gen(bom) })).text, '﻿a');
});

test('invalid UTF-8 becomes U+FFFD', async () => {
  const r = await readSource('f', { readFile: async () => Buffer.from([0x61, 0xff, 0x62]) });
  assert.equal(r.text, 'a�b');
});
