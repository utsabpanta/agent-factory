# Technical Plan: csv2json

Inputs: `docs/prd.md` (AC-1 … AC-23) and `docs/design.md` (flows F1–F5, states S1–S4/E1–E7, copy M1–M5/U1–U2, A11Y-1…8).
Stack: dependency-free Node.js (>= 20), ES modules (`"type": "module"`), tests use `node:test` and `node:assert/strict` only. Engineers write only `src/**`, `test/**` and `package.json`. Nothing in this plan needs a file outside those paths or any npm package.

---

## 1. Architecture overview

```
argv ──► args.js ──► {pretty, file}
                        │
                        ▼
              input.js  readSource()  ──► {text, sourceName}      (file or stdin, UTF-8)
                        │
                        ▼
              csv.js    parseCsv(text) ──► rows[] {fields, line}   (pure, quoting/line endings/BOM)
                        │
                        ▼
              convert.js toRecords(rows) ──► objects[]             (header mapping, field-count check)
                         formatJson(objects, {pretty}) ──► string
                        │
                        ▼
              cli.js    run(argv, deps) ──► {exitCode, stdout, stderr}   (orchestration + error→message mapping via messages.js)
                        │
                        ▼
              csv2json.js (bin entry) writes stdout/stderr once, sets process.exitCode
```

Key design decisions:
- **Buffer everything, write once.** `run()` never writes to a stream. It returns the complete stdout and stderr strings. The bin entry writes them only after processing has finished. This guarantees that nothing reaches stdout on any error (AC-3, AC-4, AC-17, AC-18, A11Y-5), and it makes almost all behavior unit-testable without spawning processes. PRD Q7 gives no size target, so whole-input buffering is acceptable (see Risks R6).
- **Errors carry data, messages.js owns wording.** Modules throw typed errors (`src/errors.js`) with structured fields such as line numbers and paths. Only `src/messages.js` turns them into the exact design copy (§5 of the design). Copy changes then touch one file.
- **Parser is pure and generic.** `csv.js` knows nothing about headers, files or JSON. It returns every physical record with its starting line number.
- **Use `JSON.stringify` for output.** It already produces valid escaping for `"`, `\`, control chars and non-ASCII (AC-16). Compact = `JSON.stringify(v)`, pretty = `JSON.stringify(v, null, 2)`. Both are followed by exactly one `"\n"`.
- **Exit codes:** 0 success, 1 input error (E1–E5), 2 usage error (E6–E7). This is design §1.2.

### File layout

```
package.json
src/errors.js        typed error classes (shared contract)
src/csv.js           CSV parser
src/convert.js       rows → objects, objects → JSON text
src/args.js          argv parsing
src/input.js         reading file / stdin, OS error mapping
src/messages.js      exact stderr copy (M1–M5, U1–U2)
src/cli.js           run() orchestration
src/csv2json.js      executable entry (#!/usr/bin/env node)
test/csv.test.js
test/convert.test.js
test/args.test.js
test/input.test.js
test/messages.test.js
test/cli.test.js
test/e2e.test.js
```

Tests must not put non-test `.js` helper files under `test/`. The test script uses an explicit glob (see T0), but keep helpers inside each test file anyway. Do not commit CSV fixtures. Tests build input strings and Buffers inline, or write temp files with `fs.mkdtemp(os.tmpdir())`, so that CRLF bytes and BOMs stay exact.

---

## 2. Module interfaces (contracts)

### 2.1 `src/errors.js` (owned by T1)

```js
export class CsvError extends Error {
  // code: 'UNTERMINATED_QUOTE' | 'CHAR_AFTER_QUOTE' | 'FIELD_COUNT'
  // details:
  //   UNTERMINATED_QUOTE: { line }                      line = 1-based line of the opening quote
  //   CHAR_AFTER_QUOTE:   { line }                      line = 1-based line of the offending char
  //   FIELD_COUNT:        { record, line, fields, expected }
  //                       record = 1-based data-record number (first row after header = 1)
  //                       line   = 1-based physical line where that record STARTS
  //                       fields = the record's field count, expected = header's field count
  constructor(code, details)   // sets this.code, this.details, this.name = 'CsvError'
}
export class UsageError extends Error {
  // code: 'UNKNOWN_OPTION' (details: { option }) | 'TOO_MANY_ARGS' (details: { count })
  constructor(code, details)   // name = 'UsageError'
}
export class InputError extends Error {
  // code: 'NOT_FOUND' | 'PERMISSION' | 'UNREADABLE'
  // details: { path, reason }   reason = lowercase OS description (used only by UNREADABLE)
  constructor(code, details)   // name = 'InputError'
}
```
`message` may hold any developer-readable text. It is **never** shown to users. Only `messages.js` produces user copy.

### 2.2 `src/csv.js` (T1)

```js
export function parseCsv(text: string): Array<{ fields: string[], line: number }>
```
Rules. These are the normative spec. T1 tests every bullet.
1. If `text` starts with U+FEFF (BOM), drop that one character first (PRD A6).
2. `text === ''` (after the BOM strip) → return `[]` (AC-8).
3. Delimiter is `,` only. Quote char is `"` only.
4. **Record terminators outside quotes:** `\r\n`, `\n`, or a lone `\r`. Each counts as one physical line break. Terminators are never part of a value (AC-13).
5. **End of input:** a terminator *ends* a record and does not start a new one. At EOF, a final record is emitted only if at least one character was consumed since the last terminator. So `"a,b\n"` and `"a,b"` both yield one row (AC-14). `"a,b\n\n"` yields two rows, the second being `{fields:[''], line:2}` (see OQ-5).
6. **Quoted field:** a `"` as the *first character of a field* opens a quoted field. Inside it, everything is literal, including `,`, `\r`, `\n` and `\r\n`, which are kept byte-for-byte (AC-10, AC-11). The exception is `""`, which yields one `"` (AC-12). Line breaks inside quotes still advance the line counter.
7. A `"` that closes a quoted field must be followed by `,`, a terminator, or EOF. Any other character → `throw new CsvError('CHAR_AFTER_QUOTE', { line })`. This is a decision on PRD Q5 / design OI-6; see OQ-3.
8. EOF while inside a quoted field → `throw new CsvError('UNTERMINATED_QUOTE', { line: <line of the opening quote> })` (AC-17).
9. A `"` that appears *inside* an unquoted field (not first char) is a literal character (lenient, OQ-3).
10. An empty field (`a,,b`, a trailing `,`, `""`) is `''` (AC-9).
11. `line` of each row = 1-based physical line on which the record starts. The header is line 1.
12. Linear time. No regex backtracking over the whole input. A single index-based scan is expected.

### 2.3 `src/convert.js` (T3)

```js
export function toRecords(rows): object[]
```
- `rows` is `parseCsv` output. `rows.length === 0` → `[]` (AC-8). `rows[0].fields` is the header (AC-15). Header-only → `[]` (AC-7).
- For each data row `i` (1-based record number), if `fields.length !== header.length` → `throw new CsvError('FIELD_COUNT', { record: i, line: row.line, fields: fields.length, expected: header.length })`. Check rows in order and throw on the first mismatch (AC-18, design precedence rule).
- Each object maps `header[j] → fields[j]`. Keys are inserted in header order and objects keep input order (AC-5, AC-6). Values are always strings (AC-9).
- **Objects must be safe for any header text**, including `__proto__`, `constructor` and `toString`. Use `Object.create(null)` or `Object.defineProperty(obj, key, {value, enumerable:true, writable:true, configurable:true})`. **Do not** use plain `obj[key] = v` on `{}`, because a `__proto__` header would be silently dropped. Test this.
- **Duplicate header names** (no AC, OQ-2): the key keeps its first position and the last value wins. This is natural JS property semantics. Empty header names produce the key `""`.

```js
export function formatJson(records: object[], { pretty = false } = {}): string
```
- Returns `JSON.stringify(records) + '\n'` or, when pretty, `JSON.stringify(records, null, 2) + '\n'` (AC-19, AC-20, design §4.1/4.2; 2-space indent per OQ-1). Empty array → `"[]\n"` in both modes (design §3.1).

### 2.4 `src/args.js` (T2)

```js
export function parseArgs(argv: string[]): { pretty: boolean, file: string | null }
```
- `argv` excludes `node` and the script path.
- `--pretty` sets `pretty: true`. It may appear anywhere and may be repeated (idempotent).
- Any other argument whose first char is `-` (including `-`, `--`, `-p`, `--help`, `--pretty=1`) → `throw new UsageError('UNKNOWN_OPTION', { option: arg })`. Report the **first** such argument in argv order. This follows design §1.1 and OI-2/OI-8/OI-9: `-` and `--` have no special meaning.
- Other arguments are positionals. More than one → `throw new UsageError('TOO_MANY_ARGS', { count: <number of positionals> })`.
- When argv has both an unknown option and too many positionals, report UNKNOWN_OPTION (design doesn't specify; chosen for determinism).
- The empty-string argument `''` is a positional (and will fail as NOT_FOUND later).

### 2.5 `src/input.js` (T4)

```js
export async function readSource(file: string | null, deps?: {
  readFile?: (path) => Promise<Buffer>,          // default: fs.promises.readFile
  stdin?: AsyncIterable<Buffer|string>,          // default: process.stdin
}): Promise<{ text: string, sourceName: string }>
```
- `file !== null` → `buf = await readFile(file)`. Return `{ text: buf.toString('utf8'), sourceName: file }`. Use `buf.toString('utf8')`, which does **not** strip the BOM. The parser strips it. Invalid UTF-8 becomes U+FFFD (OQ-6).
- Error mapping (by `err.code`):
  - `ENOENT` → `InputError('NOT_FOUND', { path: file })` (E1, AC-3)
  - `EACCES`, `EPERM` → `InputError('PERMISSION', { path: file })` (E2, AC-4)
  - anything else → `InputError('UNREADABLE', { path: file, reason })` (E3, AC-4). `reason` comes from this table: `EISDIR → 'is a directory'`, `ENOTDIR → 'not a directory'`, `ELOOP → 'too many levels of symbolic links'`, `ENAMETOOLONG → 'file name too long'`, `EIO → 'input/output error'`. Otherwise `String(err.code || err.message || 'unknown error').toLowerCase()`.
- `file === null` → concatenate every chunk from `stdin` (Buffer.concat, converting string chunks with `Buffer.from(chunk, 'utf8')`), then decode as UTF-8. `sourceName: 'standard input'`. Errors while reading stdin → `InputError('UNREADABLE', { path: 'standard input', reason })`.
- Decoding must happen once, on the concatenated buffer, and never per chunk. Otherwise multi-byte characters split across chunks get corrupted (AC-16, AC-2).

### 2.6 `src/messages.js` (T5)

```js
export function formatError(err, sourceName: string | null): string   // returns full stderr text incl. trailing '\n'
```
The output must match design §5 **exactly**. Every line starts with `csv2json: error: ` (A11Y-4). There is no ANSI styling (A11Y-1).

| err | Output |
|---|---|
| InputError NOT_FOUND | `csv2json: error: cannot open '<path>': no such file or directory. Check the path and try again.\n` |
| InputError PERMISSION | `csv2json: error: cannot open '<path>': permission denied. Check the file's permissions or run as a user who can read it.\n` |
| InputError UNREADABLE | `csv2json: error: cannot read '<path>': <reason>. Make sure the path is a readable CSV file.\n` |
| CsvError UNTERMINATED_QUOTE | `csv2json: error: <source>: unterminated quoted field starting at line <L>. Add the missing closing double quote (") or check the input for a stray quote.\n` |
| CsvError CHAR_AFTER_QUOTE | `csv2json: error: <source>: unexpected character after closing quote at line <L>. Put the whole field in quotes and write any literal quote as "".\n` *(new copy, OQ-3)* |
| CsvError FIELD_COUNT | `csv2json: error: <source>: record <R> (line <L>) has <N> fields, but the header has <H>. Make every row have the same number of fields as the header.\n` (literal "fields", even when N = 1, per the design example) |
| UsageError UNKNOWN_OPTION | `csv2json: error: unrecognized option '<option>'.\nUsage: csv2json [--pretty] [FILE]\n` |
| UsageError TOO_MANY_ARGS | `csv2json: error: too many arguments; expected at most one FILE but got <K>.\nUsage: csv2json [--pretty] [FILE]\n` |
| any other Error (bug) | `csv2json: error: internal error: <err.message>\n` |

```js
export function exitCodeFor(err): 1 | 2   // UsageError → 2, everything else → 1
```

### 2.7 `src/cli.js` (T5)

```js
export async function run(argv: string[], deps?: { readFile?, stdin? }):
  Promise<{ exitCode: number, stdout: string, stderr: string }>
```
- Sequence: `parseArgs` → `readSource(file, deps)` → `parseCsv` → `toRecords` → `formatJson`. Usage errors are therefore detected before any input is read (design §3.2 precedence).
- Success: `{ exitCode: 0, stdout: json, stderr: '' }` (AC-22).
- Any thrown error: `{ exitCode: exitCodeFor(err), stdout: '', stderr: formatError(err, sourceName) }`. `run` **never throws** and **never** writes to process streams.

### 2.8 `src/csv2json.js` (T6)

```js
#!/usr/bin/env node
import { run } from './cli.js';
const { exitCode, stdout, stderr } = await run(process.argv.slice(2));
```
- If `stdout` is non-empty, write it with `process.stdout.write`. If `stderr` is non-empty, write it with `process.stderr.write`. Set `process.exitCode = exitCode`. **Do not call `process.exit()`**, because it can truncate piped output.
- Add `process.stdout.on('error', e => { if (e.code === 'EPIPE') process.exitCode = process.exitCode || 0; else throw e; })` so that `| head` doesn't crash the process with a stack trace (design OI-10, best effort).
- The bin file can't be marked executable through the Write tool. `npm install`/`npm link` sets the bit for `bin` entries, and tests run it as `node src/csv2json.js`.

---

## 3. Task list

### T0 [swe] Project scaffold
- **Owns:** `package.json`
- **Content:** `"name": "csv2json"`, `"version": "0.1.0"`, `"type": "module"`, `"bin": { "csv2json": "src/csv2json.js" }`, `"engines": { "node": ">=20" }`, `"scripts": { "test": "node --test test/*.test.js" }`, and **no** `dependencies` or `devDependencies`.
- **Done:** `npm test` discovers the test files. No dependencies are declared.
- **Deps:** none. Do this first. It is tiny and all ESM tests need it.

### T1 [senior] Error types and CSV parser
- **Owns:** `src/errors.js`, `src/csv.js`, `test/csv.test.js`
- **Why senior:** `errors.js` is the shared contract for T2–T5. The parser is the core algorithm and carries the most design risk (quoting, line counting, EOF rules).
- **Done:** implements §2.1 and §2.2 exactly. `test/csv.test.js` covers each of the following with `assert.deepStrictEqual` on the full return value:
  - AC-5 sample `name,age\nAda,36\nAlan,41\n` → 3 rows with lines 1, 2, 3
  - quoted comma `a,"Smith, John",c` → 3 fields (AC-10)
  - quoted LF and quoted CRLF kept verbatim in the value, the next record's `line` accounts for the embedded break, and the record isn't split (AC-11)
  - `"She said ""hi"""` → `She said "hi"` (AC-12); `""` alone → `''`
  - the same content in CRLF, LF and lone CR yields identical `fields`, and no value contains `\r` (AC-13)
  - with and without a trailing newline → identical (AC-14); also a trailing CRLF
  - quoted header `"first, name","x"` (AC-15)
  - `''` → `[]`, `'﻿'` → `[]`, and BOM + `a,b\n1,2` → first field `'a'` (AC-8, A6)
  - unterminated quote → throws CsvError `UNTERMINATED_QUOTE` with the correct line, including when the opening quote is on line 3 of a multi-line input (AC-17). Use `assert.throws(fn, e => e instanceof CsvError && e.code === ... && e.details.line === N)`
  - `"ab"x` → `CHAR_AFTER_QUOTE` with line; `ab"c` → literal `ab"c`
  - empty fields `a,,` → `['a','','']` (AC-9)
  - non-ASCII `Zoë,東京` and a backslash and tab inside a value preserved exactly (AC-16)
- **Deps:** T0.

### T2 [swe] Argument parsing
- **Owns:** `src/args.js`, `test/args.test.js`
- **Done:** implements §2.4. Tests cover: `[]` → `{pretty:false,file:null}`; `['f.csv']`; `['--pretty','f.csv']` and `['f.csv','--pretty']` give equal results (AC-21); `['--pretty']` → stdin; `['--bogus','f.csv']` → UsageError UNKNOWN_OPTION option `--bogus` (AC-23); `['-']`, `['--']`, `['--help']` → UNKNOWN_OPTION; `['a','b']` → TOO_MANY_ARGS count 2; `['--bogus','a','b']` → UNKNOWN_OPTION.
- **Deps:** T1 (`errors.js`). The `UsageError` contract is fixed in §2.1, so T2 can start in parallel against it.

### T3 [swe] Record building and JSON formatting
- **Owns:** `src/convert.js`, `test/convert.test.js`
- **Done:** implements §2.3. Tests (build `rows` inline, without depending on the parser):
  - AC-5 exact: `formatJson(toRecords(rows))` `===` `'[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]\n'`
  - key order equals header order: `Object.keys` deep-equals the header, including a header order that isn't alphabetical such as `z,a,m` (AC-6)
  - header-only → `[]` (AC-7); `[]` rows → `[]` (AC-8)
  - `36`, `true`, `''` stay strings (AC-9: `typeof` check on every value)
  - FIELD_COUNT error for a short row and a long row, with `record`, `line` (use a row whose `line` ≠ record+1 to prove it is passed through), `fields` and `expected` (AC-18); only the first mismatch is reported
  - the `__proto__`, `constructor` headers appear as own keys in the output JSON
  - duplicate header behavior per §2.3
  - compact output: the only `\n` is the final char, and no `' '` appears between tokens when values contain no spaces (AC-19)
  - pretty output contains several lines, has lines starting with two spaces, contains no `\t`, ends with exactly one `\n`, and `JSON.parse(pretty)` deep-equals `JSON.parse(compact)` (AC-20); an empty array is `'[]\n'` in both modes
  - values with `"`, `\`, `\n`, `\u0001`, `東京` round-trip: `JSON.parse(output)[0].k === original` (AC-16)
- **Deps:** T1 (`errors.js` only).

### T4 [swe] Input reading
- **Owns:** `src/input.js`, `test/input.test.js`
- **Done:** implements §2.5. Tests:
  - a real temp file is read and `sourceName` equals the path as given (AC-1)
  - missing path → InputError NOT_FOUND carrying the path (AC-3)
  - an injected `readFile` rejecting with `{code:'EACCES'}` and with `{code:'EPERM'}` → PERMISSION (AC-4, deterministic and root-safe)
  - a real directory path → UNREADABLE with reason `'is a directory'` (AC-4/E3)
  - an unknown code `{code:'EWEIRD'}` → reason `'eweird'`
  - stdin from an async generator yielding Buffers, where a multi-byte char (`ë` = `0xC3 0xAB`) is split across two chunks, is decoded correctly (AC-2, AC-16); string chunks are also accepted; `sourceName === 'standard input'`
  - an empty stdin → `text === ''`
  - a BOM is preserved in `text` (the parser strips it)
- **Deps:** T1 (`errors.js`).

### T5 [senior] CLI orchestration and user-facing copy
- **Owns:** `src/messages.js`, `src/cli.js`, `test/messages.test.js`, `test/cli.test.js`
- **Why senior:** this task owns the exit-code and stdout/stderr contract that every AC in the "Input sources", "Malformed input" and "Usage errors" groups depends on, plus the exact copy. It integrates all modules.
- **Done:** implements §2.6 and §2.7.
  - `test/messages.test.js`: one `assert.strictEqual` per row of the §2.6 table against the full exact string, including the design worked examples (record 2 line 3 with 1 field and header 2; `missing.csv`; `--bogus`). Every message starts with `csv2json: error: ` and contains no `\x1b`. `exitCodeFor` returns 2 for UsageError and 1 for the others.
  - `test/cli.test.js`, using `run()` with injected `stdin` and `readFile`. Every case asserts all three of `exitCode`, `stdout` and `stderr`:
    - success via stdin: AC-5 sample → exact stdout, `stderr === ''`, code 0 (AC-5, AC-22)
    - stdin vs injected file: same content → `stdout` strictly equal (AC-2), in both compact and `--pretty` (AC-21)
    - header only → `'[]\n'`; empty → `'[]\n'` with code 0 (AC-7, AC-8)
    - unterminated quote → code 1, `stdout === ''`, stderr equals M4 with `standard input` and the correct line (AC-17)
    - field count mismatch → code 1, `stdout === ''`, M5 (AC-18)
    - NOT_FOUND → stderr contains the path, code 1, stdout empty (AC-3); EACCES via injected readFile → M2, code 1 (AC-4)
    - `--bogus` → code 2, U1, stdout empty, and **readFile/stdin were never called** (assert with a spy) (AC-23, precedence)
    - two positionals → code 2, U2
    - `--pretty` with an error → same stderr and code as without (AC-21)
    - an injected `readFile` that rejects with a plain `Error` that has no `code` → UNREADABLE (M3), code 1
    - the internal-error message (`internal error: <msg>`) is unit-tested in `test/messages.test.js` by calling `formatError(new Error('boom'), null)`. T4 wraps every I/O failure, so `run` has no clean injection point for an untyped error, and a cli-level test for it isn't required. `run` must still wrap its whole body in try/catch.
- **Deps:** T1, T2, T3, T4. It can start against the §2 contracts with stubs, but merge it last among src modules.

### T6 [swe] Executable entry and end-to-end tests
- **Owns:** `src/csv2json.js`, `test/e2e.test.js`
- **Done:** implements §2.8. `test/e2e.test.js` uses `child_process.spawnSync(process.execPath, [path.resolve('src/csv2json.js'), ...args], { input, encoding: 'utf8' })` with temp files from `fs.mkdtemp`:
  - file path → exact JSON on stdout, empty stderr, status 0 (AC-1, AC-22)
  - the same bytes via `input` (stdin) → stdout `===` file stdout (AC-2), with and without `--pretty` (AC-21)
  - nonexistent path → status 1, stdout `''`, stderr includes the path (AC-3)
  - permission: write a temp file, `fs.chmodSync(p, 0o000)`, run → status 1, stdout `''`, stderr matches M2 (AC-4). Skip with `t.skip()` **only** when `process.platform === 'win32'` or `process.getuid?.() === 0`, because root can read anything. T4/T5 cover AC-4 deterministically. Restore the mode in `finally`.
  - a directory as the path → status 1, M3 `is a directory`
  - a file containing CRLF and a quoted multi-line field → same stdout as the LF version (AC-11, AC-13)
  - an unterminated quote file → status 1, stdout `''` (AC-17); a mismatch → status 1, stdout `''`, stderr names record/line (AC-18)
  - zero-byte file → `[]\n`, status 0 (AC-8)
  - `--bogus` → status 2 (non-zero), stderr has the usage line, stdout `''` (AC-23)
  - compact stdout matches `/^[^\n]*\n$/` (AC-19); pretty stdout has more than 2 lines and parses equal (AC-20)
  - non-ASCII round-trip through a real process: `Zoë,東京` (AC-16, A11Y-8)
  - no `\x1b` in any stdout/stderr captured above (A11Y-1)
- **Deps:** T0, T5.

**Split:** 7 tasks: 2 [senior] (T1, T5), 5 [swe] (T0, T2, T3, T4, T6). No file is owned by two tasks.

Suggested order: T0 → T1 → (T2, T3, T4 in parallel) → T5 → T6.

---

## 4. Acceptance criteria traceability

| AC | Implemented in (task / module) | Verified by |
|---|---|---|
| AC-1 file → stdout, exit 0 | T4 `readSource`, T5 `run`, T6 bin | test/input.test.js (real file), test/e2e.test.js (file path happy path) |
| AC-2 stdin byte-identical | T4 stdin read (decode once), T5 | test/input.test.js (split multibyte chunks), test/cli.test.js (stdin vs file equal), test/e2e.test.js (spawn file vs stdin) |
| AC-3 missing file, path in stderr | T4 NOT_FOUND, T5 M1 | test/input.test.js, test/messages.test.js, test/cli.test.js, test/e2e.test.js |
| AC-4 unreadable file | T4 PERMISSION/UNREADABLE, T5 M2/M3 | test/input.test.js (injected EACCES/EPERM, directory), test/cli.test.js, test/e2e.test.js (chmod 000, skipped as root; directory case always runs) |
| AC-5 exact sample | T1 parse, T3 toRecords/formatJson | test/convert.test.js (exact string), test/cli.test.js, test/csv.test.js |
| AC-6 key and row order | T3 toRecords | test/convert.test.js (non-alphabetical header, `Object.keys`) |
| AC-7 header only → [] | T3 | test/convert.test.js, test/cli.test.js |
| AC-8 zero bytes → [] | T1 (`''` → []), T3, T4 | test/csv.test.js, test/convert.test.js, test/cli.test.js, test/e2e.test.js |
| AC-9 all strings, empty → "" | T1 (empty fields), T3 | test/csv.test.js, test/convert.test.js (`typeof` check) |
| AC-10 quoted comma | T1 | test/csv.test.js |
| AC-11 quoted line break | T1 | test/csv.test.js, test/e2e.test.js |
| AC-12 doubled quote | T1 | test/csv.test.js |
| AC-13 CRLF = LF | T1 | test/csv.test.js, test/e2e.test.js |
| AC-14 trailing newline | T1 EOF rule | test/csv.test.js |
| AC-15 quoted headers | T1 (header parsed like any row), T3 | test/csv.test.js, test/convert.test.js |
| AC-16 JSON escaping / non-ASCII | T3 `JSON.stringify`, T4 UTF-8 decode | test/convert.test.js (round-trip), test/input.test.js, test/e2e.test.js |
| AC-17 unterminated quote → error | T1 throws, T5 M4 + empty stdout | test/csv.test.js, test/messages.test.js, test/cli.test.js, test/e2e.test.js |
| AC-18 field count mismatch, identifies row | T3 throws FIELD_COUNT, T5 M5 | test/convert.test.js, test/messages.test.js, test/cli.test.js, test/e2e.test.js |
| AC-19 compact single line | T3 formatJson | test/convert.test.js, test/e2e.test.js |
| AC-20 pretty indented, equal data | T3 formatJson | test/convert.test.js, test/e2e.test.js |
| AC-21 --pretty with file and stdin | T2 (position-independent), T5 | test/args.test.js, test/cli.test.js, test/e2e.test.js |
| AC-22 stdout/stderr separation | T5 `run` buffering, T6 single write | test/cli.test.js (every case asserts all three outputs), test/e2e.test.js |
| AC-23 unrecognized option | T2 UsageError, T5 U1 + exit 2 | test/args.test.js, test/messages.test.js, test/cli.test.js (no input read), test/e2e.test.js |

Every AC has at least one implementing task and one test. Design A11Y-1 (no ANSI), A11Y-4 (prefix), A11Y-5 (empty stdout on failure), A11Y-7 (spaces, no tabs) and A11Y-8 (non-ASCII) are covered in T3, T5 and T6 as listed. A11Y-2 (TTY vs pipe identical) holds by construction, because the code never inspects `isTTY`. Reviewers should check with grep that no `isTTY` reference exists. There is no automated TTY test, since that would need a pty.

---

## 5. Open questions, assumptions and risks

Assumptions made so work can proceed. They should be confirmed by the PRD owner but don't block implementation:

- **OQ-1 Pretty indent width (PRD Q10, design OI-4):** 2 spaces via `JSON.stringify(v, null, 2)`. AC-20 is satisfied by any consistent width.
- **OQ-2 Duplicate or empty header names (PRD Q9, design OI-5):** no AC covers this. The plan uses last value wins, with the key at its first position, and allows `""` as a key. It doesn't error. If the owner later chooses "error", add a CsvError code and message.
- **OQ-3 Stray quotes (PRD Q5, design OI-6):** a quote inside an unquoted field is literal (lenient). Text after a closing quote is an **error** (`CHAR_AFTER_QUOTE`, exit 1), following G5 ("no silently wrong JSON"). That message is **new copy not in the design** (§2.6) and needs designer/PRD-owner confirmation.
- **OQ-4 Exit codes 1/2 and exact copy (design OI-1):** implemented as designed. The PRD only requires non-zero.
- **OQ-5 Blank lines:** not addressed by the PRD. A blank line in the middle, or extra blank lines at the end (`a,b\n1,2\n\n`), is a record with one empty field. With a multi-column header this fails AC-18's mismatch check (exit 1). Only a single final terminator is ignored (AC-14). This is strict but consistent with A7. The owner may prefer skipping blank lines.
- **OQ-6 Encoding (PRD A6/Q8, design OI-7):** a leading BOM is stripped (no AC). Invalid UTF-8 is replaced with U+FFFD rather than erroring. Neither is covered by an AC.
- **OQ-7 `-`, `--`, `--help`, `--version` (design OI-2, OI-8, OI-9):** none of these is special, and each yields U1 with exit 2, per the design.
- **OQ-8 Interactive stdin (design OI-3):** the tool waits for EOF, per the design. No TTY detection.
- **Lone CR:** treated as a record terminator (classic Mac line endings) so no stray `\r` appears in unquoted values (AC-13 spirit). Not specified by the PRD.

Risks:
- **R1 Parser line counting** (T1): M4/M5 line numbers must count line breaks inside quoted fields, and CRLF counts as one. Tests in T1 and T3 must use multi-line quoted fields before the error row.
- **R2 Prototype keys** (T3): `__proto__` headers silently vanish with naive assignment. This is called out in §2.3 and tested.
- **R3 Chunked UTF-8 on stdin** (T4): decoding per chunk corrupts characters and breaks AC-2's byte-identical guarantee. Concatenate first.
- **R4 Permission test under root** (T6): CI containers often run as root, which makes chmod-000 tests pass vacuously or fail. The e2e test skips when root. T4/T5 cover AC-4 with injected EACCES. QA should report whether the e2e permission test ran or was skipped.
- **R5 Truncated output** (T6): `process.exit()` after `write()` can truncate large piped output. Use `process.exitCode`.
- **R6 Memory** (PRD Q7): the whole input and output are held in memory. This is acceptable because there's no size target, but a very large file costs roughly 3–5× its size in memory. Streaming would conflict with the "nothing on stdout on error" requirement for late errors anyway.
