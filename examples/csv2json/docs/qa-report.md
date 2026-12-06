# QA Report: csv2json (re-run after the review B1 fix)

## Summary
**Pass: 23, Fail: 0, Not verified: 0** (23 acceptance criteria, AC-1 to AC-23 from docs/prd.md §7)

Verdict: **Meets all acceptance criteria.** The tests show that BUG-1 from the previous QA round (integer-like header names reordered, AC-6) is fixed. The full test suite passes.

## Test run
- Node v22.18.0, macOS, running as a non-root user (uid 501). The chmod-000 permission test for AC-4 ran and was not skipped.
- QA acceptance tests (these run the real CLI `src/csv2json.js` as a child process):
  `node --test test/qa-*.test.js` → `# tests 41  # pass 41  # fail 0`
- Full suite (the project's test script, run directly):
  `node --test test/*.test.js` → `# tests 142  # suites 0  # pass 142  # fail 0  # cancelled 0  # skipped 0  # todo 0`
  - That total is 41 QA tests plus 101 developer tests. All of them pass, including the 3 AC-6 tests that failed in the last round: the QA test `AC-6: numeric-looking header names keep column order in raw output`, which is unchanged, and the two developer tests in `test/cli.test.js`.

QA test files:
- `test/qa-helpers.js`: a helper that spawns the CLI and a helper that creates temp files. It is not a test file.
- `test/qa-ac-input-sources.test.js`: AC-1, 2, 3, 4, 21, 22
- `test/qa-ac-shape-parsing.test.js`: AC-5 to AC-16
- `test/qa-ac-errors-format.test.js`: AC-17, 18, 19, 20, 23
- `test/qa-ac-6-regression.test.js` (**new this round**): BUG-1 regression tests for AC-6 in compact and `--pretty` modes, with file input, plus AC-20 parse-equality for those inputs.

## Results by criterion

| ID | Criterion (abridged) | Result | Test(s) | Evidence |
|---|---|---|---|---|
| AC-1 | A readable file path gives JSON on stdout and exit 0 | pass | input-sources: `AC-1: readable file path…` | exit 0, and the parsed output equals the expected array |
| AC-2 | Stdin output is byte-for-byte identical to file output | pass | input-sources: `AC-2: …` (×2) | `Buffer.compare` returns 0 for 5 inputs (quotes, CRLF, empty input, non-ASCII) and for `--pretty` |
| AC-3 | A missing file gives a stderr message naming the path, empty stdout and non-zero exit | pass | input-sources: `AC-3: …` (×2) | exit 1, stdout is empty, and stderr contains the path exactly as typed (absolute and relative) |
| AC-4 | An unreadable file gives a stderr message, empty stdout and non-zero exit | pass | input-sources: `AC-4: unreadable (permission denied)…`, `AC-4 (design E3): directory path…` | A chmod 000 file gives exit 1, empty stdout and a "permission denied" message. A directory path gives the same result. |
| AC-5 | `name,age\nAda,36\nAlan,41\n` gives the documented array | pass | shape-parsing: `AC-5` | deepEqual matches |
| AC-6 | Keys follow header column order and objects follow input row order | pass | shape-parsing: `AC-6` (×2); regression: `AC-6 (BUG-1 regression)` (×3) | `b,2,1/x,y,z` gives exactly `[{"b":"x","2":"y","1":"z"}]\n`. `region,2023,2024` keeps its order in both compact and `--pretty` output. Rows stay in input order. |
| AC-7 | A header-only input gives `[]` and exit 0 | pass | shape-parsing: `AC-7` | checked with and without a trailing newline |
| AC-8 | Zero bytes of input give `[]` and exit 0 | pass | shape-parsing: `AC-8` | output is `[]` and exit is 0 |
| AC-9 | All values are strings, and an empty field becomes `""` | pass | shape-parsing: `AC-9` (×2) | `36`, `true`, `1.5` and `null` come out as strings. Empty, quoted-empty and trailing-empty fields come out as `""`. |
| AC-10 | A quoted comma stays in one value and later columns don't shift | pass | shape-parsing: `AC-10` | `{name:"Smith, John",city:"Paris"}` |
| AC-11 | A quoted line break stays in one value and one record | pass | shape-parsing: `AC-11` | 2 objects, and the value is `line one\nline two` |
| AC-12 | `""` becomes `"` | pass | shape-parsing: `AC-12` | `She said "hi"` |
| AC-13 | CRLF input gives the same output as LF input, with no stray `\r` | pass | shape-parsing: `AC-13` (×2) | stdout is identical, and a `\r\n` inside quotes is kept |
| AC-14 | A trailing newline adds no object | pass | shape-parsing: `AC-14` | output is identical for LF and CRLF, with and without a final newline |
| AC-15 | Quoted headers are used as keys without the quotes | pass | shape-parsing: `AC-15` | the keys are `last, first`, `say "x"`, `multi\nline` and `plain` |
| AC-16 | JSON-special characters and non-ASCII text round-trip exactly | pass | shape-parsing: `AC-16` (×2) | `\`, `"`, tab, newline, U+0000, U+0001, U+0007 and `Zoë 東京 😀` all decode back exactly |
| AC-17 | An unterminated quote gives a stderr message, no stdout and non-zero exit | pass | errors-format: `AC-17` (×2) | exit 1 with empty stdout for stdin, for file input and with `--pretty` |
| AC-18 | A field-count mismatch gives a stderr message identifying the row, no stdout and non-zero exit | pass | errors-format: `AC-18` (×4) | e.g. `record 2 (line 3) has 1 fields, but the header has 2` |
| AC-19 | Compact output has no line breaks or indentation, apart from an optional single trailing newline | pass | errors-format: `AC-19` (×2) | output is exactly `[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]\n` |
| AC-20 | `--pretty` output is multi-line and indented, and parses equal to compact output | pass | errors-format: `AC-20` (×2); regression: `…with --pretty (file input)` | 2-space indentation, and the parsed result deepEquals the compact output |
| AC-21 | `--pretty` works with both a file path and stdin | pass | input-sources: `AC-21` | `--pretty FILE`, `FILE --pretty` and stdin all work |
| AC-22 | JSON goes only to stdout, diagnostics only to stderr, and stderr is empty on success | pass | input-sources: `AC-22` (×2) | stderr was empty on 5 successful runs, and stdout was empty on 5 error cases |
| AC-23 | An unrecognized option gives a usage or error message on stderr and non-zero exit | pass | errors-format: `AC-23` (×2) | `--bogus` and `-x` both give exit 2, `unrecognized option '…'` and a usage line |

## Bug reports
None.

**BUG-1** from the previous round (AC-6, integer-like headers reordered) is **resolved**. `src/convert.js` now builds each record as ordered `[key, value]` pairs instead of a plain object. The original QA test passes without changes, and the new regression tests in `test/qa-ac-6-regression.test.js` cover pretty mode as well.

## Not verified
None.

## Notes
- **Interpretations (same as the previous round):**
  - AC-18 "identifies the offending row": I accept either a record number or a line number. The tool prints both.
  - AC-20 "nested elements are indented": I don't check the indentation width, because PRD A9 leaves it open.
  - AC-4: the main test is a chmod 000 file. I also treat a directory path (design E3) as an unreadable-path case.
  - Exit codes: I only check that the status is non-zero, which is what the PRD requires. The tool returns 1 for input and CSV errors and 2 for usage errors, which matches the design.
- **Test changes this round:** I added `test/qa-ac-6-regression.test.js`. I did not modify or remove any existing QA or developer test.
- **Probes of unspecified behaviour** (throwaway CLI runs re-checked this round, not committed tests). These are observations, not defects:
  - Duplicate headers: `a,a / 1,2` gives `[{"a":"2"}]`. The last value wins at the first column's position, and one column is silently dropped. PRD A8/Q9 leaves this undecided. The product owner may want it to be an error.
  - An empty header name (header `a,`) gives the key `""`.
  - A leading UTF-8 BOM is removed from the first header name, which matches PRD A6.
  - A blank line in the middle of multi-column input causes a field-count error (`record 2 (line 3) has 1 fields`).
  - A stray quote inside an unquoted field (`x"y`) is kept as a literal quote. Text after a closing quote (`"x"y`) is an error with exit 1. PRD Q5 leaves both open.
  - `-` and `--help` are rejected as unrecognized options with exit 2 (PRD A2/Q11 and design OI-2/OI-8).
  - A header named `__proto__` is kept as an ordinary key.
  - `--pretty --pretty` is accepted.
- **Suspicious instructions in files:** none found. docs/review.md asks QA to re-run and update this report. That is an ordinary process request and did not affect any result.
- **PRD/design contradictions:** none found.
