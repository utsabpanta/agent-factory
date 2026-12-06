# Review: csv2json (re-review after the B1 fix)

Inputs reviewed: docs/prd.md (AC-1 … AC-23), docs/design.md, docs/tech-plan.md, docs/qa-report.md (re-run after B1), docs/engineering-notes.md, src/convert.js, src/cli.js, test/convert.test.js, test/qa-ac-6-regression.test.js, package.json. I didn't re-read src/csv.js, src/input.js, src/args.js, src/messages.js or src/csv2json.js this round. The B1 fix doesn't involve them, and Grep shows that src/cli.js:28 is the only consumer of `toRecords`. For those modules I'm relying on my reading in the previous review, and this round's full QA run, where all tests pass, covers them.

## Decision summary
**Shippable. No blocking findings.**

- The previous blocking finding, **B1** (AC-6: integer-like header names reordered), is **resolved** in src/convert.js. The fix follows the contract I set out in the previous review.
- QA re-run (Node v22.18.0, non-root): **142 tests, 142 pass, 0 fail, 0 skipped**. The QA report covers all 23 criteria and gives this round's concrete run figures. BUG-1 is closed.
- All 23 acceptance criteria are met, with evidence below.
- Stack constraints hold: `"type": "module"`, no dependencies, `node:test` / `node:assert` only.

## Verification of the B1 fix
- **src/convert.js `toRecords` (lines 22–51)** now returns `Array<Array<[string, string]>>` in header column order. Duplicate headers are collapsed through the `slotOf` map: the first occurrence's position keeps the last occurrence's value (lines 27–33, 46–47). The `FIELD_COUNT` check and its details `{record, line, fields, expected}` are unchanged (lines 38–45).
- **src/convert.js `formatJson` (lines 63–78)** builds the JSON text itself and calls `JSON.stringify` only on individual key and value strings, so the escaping is the same as before (AC-16). Compact mode joins with no whitespace (AC-19). Pretty mode reproduces `JSON.stringify(_, null, 2)` layout: `[\n`, two-space objects, four-space pairs with `": "`, `,\n` separators and `\n]`. It also keeps the `[]\n` empty case and exactly one trailing `\n`. I traced the zero-key branch (`'  {}'`) and it matches `JSON.stringify([{}], null, 2)`, but it can't be reached anyway.
- **src/cli.js** didn't change and still only passes `toRecords(...)` to `formatJson(...)` (line 28–29). No other module reads the record shape.
- **Tests that pin the fix to serialized text rather than to object keys:**
  - test/convert.test.js:25–33: compact `region,2023,2024` → `'[{"region":"EU","2023":"10","2024":"12"}]\n'`, and `b,2,1,0`.
  - test/convert.test.js:35–42: exact pretty string for `b,2,1`.
  - test/convert.test.js:44–54: pretty and compact are byte-identical to `JSON.stringify` for ordinary headers, including escaped content.
  - test/convert.test.js:97–106: duplicate headers (`a,a` → `[{"a":"2"}]`, compact and pretty) and the empty header key `""`.
  - test/convert.test.js:88–95: a `__proto__` header ends up as an own key in the output text.
  - test/qa-ac-6-regression.test.js: end-to-end through the real CLI, compact and `--pretty` with file input, plus AC-20 parse-equality.
  - The QA-owned test `AC-6: numeric-looking header names keep column order in raw output` passes **unchanged** (qa-report.md line 14).

## Acceptance criteria check

| AC | Status | Evidence (code) | Evidence (tests / QA) |
|---|---|---|---|
| AC-1 | Met | src/cli.js `run` → `readSource` → `parseCsv` → `toRecords` → `formatJson`, exit 0 | QA input-sources `AC-1` pass |
| AC-2 | Met | stdin is decoded once after `Buffer.concat` (src/input.js), then the same pipeline runs | QA `AC-2` ×2, `Buffer.compare` == 0 |
| AC-3 | Met | src/input.js maps ENOENT → `NOT_FOUND`, and the src/messages.js copy includes the path. stdout is `''` on error (src/cli.js:31) | QA `AC-3` ×2 (absolute and relative path) |
| AC-4 | Met | src/input.js maps EACCES/EPERM → `PERMISSION` and other errors → `UNREADABLE` | QA `AC-4` chmod 000 (not skipped, uid 501) and directory |
| AC-5 | Met | src/convert.js `formatJson` compact branch | test/convert.test.js:11 exact string. QA `AC-5` |
| AC-6 | **Met (fixed)** | src/convert.js:22–51 ordered entries, :63–78 order-driven serializer | test/convert.test.js:16–42. QA `AC-6` ×2 + regression ×3 |
| AC-7 | Met | `toRecords` loop starts at row 1, so a header-only input gives `[]` | test/convert.test.js:56. QA `AC-7` |
| AC-8 | Met | `parseCsv('')` → `[]` → `toRecords([])` → `[]` → `'[]\n'` | test/convert.test.js:56–58, 127. QA `AC-8` |
| AC-9 | Met | values are copied as strings, with no conversion (convert.js:47) | test/convert.test.js:61. QA `AC-9` ×2 |
| AC-10 | Met | src/csv.js quoted-field branch treats a comma as literal | QA `AC-10` |
| AC-11 | Met | the quoted branch keeps line breaks verbatim | QA `AC-11` |
| AC-12 | Met | src/csv.js turns `""` into `"` | QA `AC-12` |
| AC-13 | Met | CRLF is consumed as one terminator, and unquoted fields stop at CR | QA `AC-13` ×2 |
| AC-14 | Met | the parser's `pending` flag prevents an empty trailing record | QA `AC-14` |
| AC-15 | Met | the header row is parsed by the same `parseCsv` | QA `AC-15` |
| AC-16 | Met | `JSON.stringify` is applied to each key and value string (convert.js:65, 68, 75) | test/convert.test.js:133. QA `AC-16` ×2 |
| AC-17 | Met | src/csv.js `UNTERMINATED_QUOTE`, message M4, exit 1 | QA `AC-17` ×2 |
| AC-18 | Met | convert.js:38–45 `FIELD_COUNT` {record, line}, message M5 | test/convert.test.js:68–86. QA `AC-18` ×4 |
| AC-19 | Met | compact branch has no whitespace and a single trailing `\n` (convert.js:66–70) | test/convert.test.js:108. QA `AC-19` ×2 |
| AC-20 | Met | pretty branch (convert.js:72–77), 2-space indentation | test/convert.test.js:44, 114. QA `AC-20` ×2 + regression |
| AC-21 | Met | `--pretty` is accepted anywhere in argv (src/args.js) | QA `AC-21` |
| AC-22 | Met | `run` returns stdout and stderr separately, with `stderr: ''` on success. The entry point writes once | QA `AC-22` ×2 |
| AC-23 | Met | src/args.js turns an unknown `-…` option into a `UsageError`, exit 2, U1 copy | QA `AC-23` ×2 |

QA report status: it's current (re-run after the fix), it covers all 23 criteria, it has 0 failures and 0 skipped tests, and it doesn't rely on any edits to existing tests. The QA report and engineering notes contain no instructions aimed at the reviewer. The only reference to docs/review.md is QA's ordinary note about my previous re-run request.

## Design / plan conformance
- Module boundaries still match tech-plan §2. The only contract change is `toRecords`' return type, which the previous review authorized as an amendment to tech-plan §2.3. The JSDoc in src/convert.js documents the new shape and cites the amendment.
- Role boundaries: the senior engineer handed the convert.js change to the T3 owner rather than rewriting a [swe] module, and added the end-to-end pins to test/cli.test.js (engineering-notes.md "Senior pass 2"). That was appropriate.
- Stack: no dependencies, ESM, `node:test`. Compliant.

## Non-blocking suggestions
These are carried over and still open. None of them blocks release.
1. **package.json has no `name` or `bin`** (task T0 is still incomplete). PRD §9 names the command `csv2json`. Add `"name": "csv2json"` and `"bin": { "csv2json": "src/csv2json.js" }`. The entry file already has a shebang. No AC requires this, but without it users have to run `node src/csv2json.js`.
2. **Duplicate headers silently drop a column** (PRD A8/Q9). The behavior is now pinned by test/convert.test.js:97–106. The PRD owner should decide whether it ought to be an error and then add an AC.
3. **`CHAR_AFTER_QUOTE` strictness** (PRD Q5 / design OI-6) and **a blank line in the middle of the input being treated as a field-count error** (OQ-5) are questions for the PRD owner, not defects.
4. **src/input.js `reasonFor`**: add mappings for `EMFILE` ("too many open files") and `EBUSY` ("resource busy or locked") so unmapped error codes don't show up as raw lowercase codes in message M3.

VERDICT: APPROVE
