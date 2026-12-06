# Engineering notes

## Senior pass 1 (T1, T5)

No `docs/review.md` existed, so this pass implements the [senior] tasks from `docs/tech-plan.md`.

### Done
- **T1** `src/errors.js`, `src/csv.js`, `test/csv.test.js`: implemented exactly per tech-plan §2.1/§2.2. Each bullet in T1's "Done" list has a test, plus extra tests for lone-CR line counting, BOM only stripped at the start, blank-line rows (OQ-5), trailing commas, and a 200k-row linear-time check.
- **T5** `src/messages.js`, `src/cli.js`, `test/messages.test.js`, `test/cli.test.js`: implemented per §2.6/§2.7. `messages.js` also exports `PREFIX` and `USAGE` constants (additive; signatures unchanged).

### State of the test suite (important for the SWE)
- `npm test` currently reports **27 pass, 1 fail**. The single failure is `test/cli.test.js` failing to load because `src/cli.js` imports `./args.js`, `./input.js`, `./convert.js`, which are [swe] tasks T2, T3, T4 and are not written yet. It goes green once those modules exist and match §2.3–§2.5.
- I checked `cli.js` and `cli.test.js` against throwaway reference versions of args/input/convert in a temp directory outside the workspace: 41/41 passed. Those stand-ins were deleted. They are not in the workspace and are not the T2–T4 implementation.

### Decisions / refinements
- `package.json`: I wrote only `"type": "module"` and the `test` script, because the senior tests can't run without them. The rest of **T0** (`name`, `version`, `bin`, `engines`) is still for the SWE. Keep the existing two keys.
- `CsvError`/`UsageError`/`InputError.message` is a developer string (`CODE {details-json}`); never shown to users, per §2.1.
- `formatError` for an unknown `code` on a known error class falls through to the `internal error:` message instead of producing an `undefined` copy.
- `run()` passes `deps` through to `readSource(file, deps)` unchanged. T4 must therefore accept a `deps` object whose `readFile`/`stdin` may be absent (use defaults then).
- The parser treats a trailing `,` at EOF (`"a,"`) as ending with one empty field, the same as `"a,\n"`.

### Contracts the [swe] tasks must satisfy for `test/cli.test.js`
- `readSource` must map an injected `readFile` rejection: `{code:'ENOENT'}` → NOT_FOUND, `EACCES` → PERMISSION, a plain `Error` with no code → UNREADABLE (any non-empty reason).
- `readSource` must iterate `deps.stdin` with `for await` and decode once after `Buffer.concat` (the test splits `ë` across chunks).
- `parseArgs` must throw before any I/O. The cli tests assert that neither `readFile` nor `stdin` is touched for usage errors.

### Gaps / open questions (unchanged from plan, still need owner confirmation)
- The CHAR_AFTER_QUOTE copy (OQ-3) is not in the design. It was implemented as the plan's §2.6 wording.
- OQ-5 blank lines produce a `['']` record, which then fails FIELD_COUNT for multi-column headers. This is tested at the parser level.

## Senior pass 2 (review response)

The task message asked me to make the changes requested in `docs/review.md`. I did the parts that belong to the [senior] tasks (T1, T5) and handed the rest over as described below.

### Review items
- **B1 (blocking, AC-6 integer-like header order): declined for implementation and handed to the software engineer.** The fix belongs in `src/convert.js` and `test/convert.test.js`. The tech plan gives both files, and the §2.3 `toRecords`/`formatJson` contract, to **T3 [swe]**. The review confirms that `src/cli.js` (T5, mine) needs no change. I checked: `cli.js` only passes `toRecords(...)` straight to `formatJson(...)` and never reads properties from the records, and no other `src/` module imports `convert.js`. So the fix doesn't have to happen in an interface I own. Rewriting a [swe] module would cross the role boundary, even though the task message asked for all review changes.
  - **Done within T5:** I added three tests to `test/cli.test.js` that pin the end-to-end stdout contract through `run()`:
    1. compact `region,2023,2024 / EU,10,12` → `'[{"region":"EU","2023":"10","2024":"12"}]\n'`
    2. pretty `b,2,1 / x,y,z` → `'[\n  {\n    "b": "x",\n    "2": "y",\n    "1": "z"\n  }\n]\n'`
    3. pretty output for ordinary headers is byte-identical to `JSON.stringify(obj, null, 2) + '\n'`. This guards the hand-written pretty printer. It passes today.
    Tests 1 and 2 **fail until T3 lands the fix**, and that's intentional. They join the QA test `test/qa-ac-shape-parsing.test.js:22`.
  - **Handoff to the software engineer (T3):** follow review B1 steps 1–2. `toRecords(rows)` → `Array<Array<[key, value]>>` in header order. Keep `FIELD_COUNT` and its details unchanged. Collapse duplicate keys to the first position with the last value (`a,a / 1,2` → `[{"a":"2"}]`). `formatJson` builds the text itself and calls `JSON.stringify` only on individual key and value strings, so AC-16 escaping stays the same. Keep exactly one trailing `\n`, and keep `[]\n` for empty input in both modes. Update the JSDoc in `convert.js` to the new return type. `cli.js` keeps working unchanged. Its JSDoc doesn't mention the record shape.
- **Non-blocking 1 (`name`/`bin` in package.json): left for the software engineer.** This is T0 [swe]. Keep the existing `type` and `scripts.test` keys.
- **Non-blocking 2, 3, 4 (CHAR_AFTER_QUOTE copy, blank lines, duplicate headers): questions for the PRD and design owners.** No code change is needed. The `CHAR_AFTER_QUOTE` behaviour in `src/csv.js` (T1) and its copy in `src/messages.js` (T5) are unchanged until the owners decide.
- **Non-blocking 5 (`reasonFor` mappings in `src/input.js`): left for the software engineer** (T4 [swe]). Suggested additions: `EMFILE → 'too many open files'`, `EBUSY → 'resource busy or locked'`.
- **Non-blocking 6 (unit-test gap):** covered by the new cli tests above. The T3 unit tests should also assert on the serialized text, not only on `Object.keys`.

### Declined requests
- Implementing B1 in `src/convert.js` and `test/convert.test.js`: this is [swe] task T3 and belongs to the software engineer (see above).
- "QA re-run with docs/qa-report.md updated" (review checklist item 3): QA owns that file. I don't write to it.

### Test state after this pass
`npm test`: 135 tests, 132 pass, 3 fail. All 3 failures are AC-6 integer-like header order: two new cli tests and the QA test. They need the T3 fix in `src/convert.js`.
