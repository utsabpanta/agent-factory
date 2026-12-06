import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../src/cli.js';

const SAMPLE = 'name,age\nAda,36\nAlan,41\n';
const SAMPLE_JSON = '[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]\n';
const USAGE = 'Usage: csv2json [--pretty] [FILE]\n';

/** Injectable stdin yielding the given chunks; records whether it was read. */
function fakeStdin(...chunks) {
  const stdin = {
    read: false,
    async *[Symbol.asyncIterator]() {
      stdin.read = true;
      for (const c of chunks) yield typeof c === 'string' ? Buffer.from(c, 'utf8') : c;
    },
  };
  return stdin;
}

/** Injectable readFile: resolves `files[path]` as a Buffer or rejects with an ENOENT-like error. */
function fakeReadFile(files = {}) {
  const calls = [];
  const readFile = async (path) => {
    calls.push(path);
    if (path in files) {
      const v = files[path];
      if (v instanceof Error) throw v;
      return Buffer.from(v, 'utf8');
    }
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  };
  readFile.calls = calls;
  return readFile;
}

const osError = (code) => Object.assign(new Error(code), { code });

test('AC-5 / AC-22 success via stdin', async () => {
  const r = await run([], { stdin: fakeStdin(SAMPLE) });
  assert.deepStrictEqual(r, { exitCode: 0, stdout: SAMPLE_JSON, stderr: '' });
});

test('AC-2 / AC-21 stdin and file give identical stdout, compact and pretty', async () => {
  const content = 'a,"b, c"\r\n1,"multi\nline"\r\nZoë,東京\r\n';
  for (const flags of [[], ['--pretty']]) {
    const viaStdin = await run(flags, { stdin: fakeStdin(content) });
    const viaFile = await run([...flags, 'in.csv'], { readFile: fakeReadFile({ 'in.csv': content }) });
    const viaFileFirst = await run(['in.csv', ...flags], { readFile: fakeReadFile({ 'in.csv': content }) });
    assert.strictEqual(viaStdin.exitCode, 0);
    assert.strictEqual(viaStdin.stderr, '');
    assert.deepStrictEqual(viaFile, viaStdin);
    assert.deepStrictEqual(viaFileFirst, viaStdin);
  }
});

test('AC-20 pretty output is multi-line and parses equal to compact', async () => {
  const compact = await run([], { stdin: fakeStdin(SAMPLE) });
  const pretty = await run(['--pretty'], { stdin: fakeStdin(SAMPLE) });
  assert.strictEqual(pretty.exitCode, 0);
  assert.strictEqual(pretty.stderr, '');
  assert.ok(pretty.stdout.split('\n').length > 3);
  assert.deepStrictEqual(JSON.parse(pretty.stdout), JSON.parse(compact.stdout));
});

// Review B1: raw stdout must list keys in header column order, even for
// integer-like header names (which plain JS objects would enumerate first).
// The fix lives in src/convert.js (T3); this pins the end-to-end contract.
test('AC-6 (review B1) integer-like headers keep column order in raw stdout, compact', async () => {
  const r = await run([], { stdin: fakeStdin('region,2023,2024\nEU,10,12\n') });
  assert.deepStrictEqual(r, {
    exitCode: 0,
    stdout: '[{"region":"EU","2023":"10","2024":"12"}]\n',
    stderr: '',
  });
});

test('AC-6 (review B1) integer-like headers keep column order in raw stdout, pretty', async () => {
  const r = await run(['--pretty'], { stdin: fakeStdin('b,2,1\nx,y,z\n') });
  assert.deepStrictEqual(r, {
    exitCode: 0,
    stdout: '[\n  {\n    "b": "x",\n    "2": "y",\n    "1": "z"\n  }\n]\n',
    stderr: '',
  });
});

test('AC-20 (review B1) pretty stdout is byte-identical to JSON.stringify(_, null, 2) for ordinary headers', async () => {
  const r = await run(['--pretty'], { stdin: fakeStdin(SAMPLE) });
  const expected = [{ name: 'Ada', age: '36' }, { name: 'Alan', age: '41' }];
  assert.deepStrictEqual(r, { exitCode: 0, stdout: JSON.stringify(expected, null, 2) + '\n', stderr: '' });
});

test('AC-7 header only and AC-8 empty input give []', async () => {
  for (const input of ['name,age\n', 'name,age', '']) {
    for (const flags of [[], ['--pretty']]) {
      const r = await run(flags, { stdin: fakeStdin(...(input ? [input] : [])) });
      assert.deepStrictEqual(r, { exitCode: 0, stdout: '[]\n', stderr: '' }, JSON.stringify(input));
    }
  }
});

test('AC-17 unterminated quote → M4 with standard input and line', async () => {
  const r = await run([], { stdin: fakeStdin('a,b\n"x\ny",1\n2,"open\n') });
  assert.deepStrictEqual(r, {
    exitCode: 1,
    stdout: '',
    stderr:
      'csv2json: error: standard input: unterminated quoted field starting at line 4. Add the missing closing double quote (") or check the input for a stray quote.\n',
  });
});

test('AC-18 field count mismatch → M5 (design worked example)', async () => {
  const r = await run([], { stdin: fakeStdin('name,age\nAda,36\nAlan\n') });
  assert.deepStrictEqual(r, {
    exitCode: 1,
    stdout: '',
    stderr:
      'csv2json: error: standard input: record 2 (line 3) has 1 fields, but the header has 2. Make every row have the same number of fields as the header.\n',
  });
});

test('AC-18 CSV errors from a file name the file path as source', async () => {
  const r = await run(['data.csv'], { readFile: fakeReadFile({ 'data.csv': 'a,b\n1,2,3\n' }) });
  assert.deepStrictEqual(r, {
    exitCode: 1,
    stdout: '',
    stderr:
      'csv2json: error: data.csv: record 1 (line 2) has 3 fields, but the header has 2. Make every row have the same number of fields as the header.\n',
  });
});

test('AC-3 missing file → M1 naming the path', async () => {
  const r = await run(['missing.csv'], { readFile: fakeReadFile() });
  assert.deepStrictEqual(r, {
    exitCode: 1,
    stdout: '',
    stderr:
      "csv2json: error: cannot open 'missing.csv': no such file or directory. Check the path and try again.\n",
  });
});

test('AC-4 EACCES → M2', async () => {
  const r = await run(['secret.csv'], { readFile: fakeReadFile({ 'secret.csv': osError('EACCES') }) });
  assert.deepStrictEqual(r, {
    exitCode: 1,
    stdout: '',
    stderr:
      "csv2json: error: cannot open 'secret.csv': permission denied. Check the file's permissions or run as a user who can read it.\n",
  });
});

test('AC-4 plain Error without code → M3 UNREADABLE', async () => {
  const r = await run(['x.csv'], { readFile: fakeReadFile({ 'x.csv': new Error('disk on fire') }) });
  assert.strictEqual(r.exitCode, 1);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /^csv2json: error: cannot read 'x\.csv': .+\. Make sure the path is a readable CSV file\.\n$/);
});

test('AC-23 --bogus → U1, exit 2, and no input is read', async () => {
  const stdin = fakeStdin(SAMPLE);
  const readFile = fakeReadFile({ 'data.csv': SAMPLE });
  for (const argv of [['--bogus'], ['--bogus', 'data.csv'], ['data.csv', '--bogus']]) {
    const r = await run(argv, { stdin, readFile });
    assert.deepStrictEqual(r, {
      exitCode: 2,
      stdout: '',
      stderr: "csv2json: error: unrecognized option '--bogus'.\n" + USAGE,
    });
  }
  assert.strictEqual(stdin.read, false);
  assert.deepStrictEqual(readFile.calls, []);
});

test('AC-23 two positionals → U2, exit 2, no input read', async () => {
  const readFile = fakeReadFile({ a: SAMPLE, b: SAMPLE });
  const r = await run(['a', 'b'], { readFile, stdin: fakeStdin() });
  assert.deepStrictEqual(r, {
    exitCode: 2,
    stdout: '',
    stderr: 'csv2json: error: too many arguments; expected at most one FILE but got 2.\n' + USAGE,
  });
  assert.deepStrictEqual(readFile.calls, []);
});

test('AC-21 --pretty does not change errors', async () => {
  const input = 'name,age\nAda,36\nAlan\n';
  const plain = await run([], { stdin: fakeStdin(input) });
  const pretty = await run(['--pretty'], { stdin: fakeStdin(input) });
  assert.deepStrictEqual(pretty, plain);
  const missingPlain = await run(['m.csv'], { readFile: fakeReadFile() });
  const missingPretty = await run(['--pretty', 'm.csv'], { readFile: fakeReadFile() });
  assert.deepStrictEqual(missingPretty, missingPlain);
});

test('AC-16 multi-byte characters split across stdin chunks survive', async () => {
  const bytes = Buffer.from('k\nZoë\n', 'utf8');
  const split = bytes.indexOf(0xc3) + 1; // between 0xC3 and 0xAB
  const r = await run([], { stdin: fakeStdin(bytes.subarray(0, split), bytes.subarray(split)) });
  assert.deepStrictEqual(r, { exitCode: 0, stdout: '[{"k":"Zoë"}]\n', stderr: '' });
});
