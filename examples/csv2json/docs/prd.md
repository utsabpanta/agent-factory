# PRD: csv2json — CSV to JSON command-line converter

## 1. Summary
`csv2json` is a command-line tool that converts CSV data to JSON. It reads CSV from a file path or from standard input and uses the first row as headers. It parses quoted fields correctly, including fields that contain commas and line breaks, and writes JSON to standard output. By default the output is compact. A `--pretty` flag produces indented output. This document defines what the tool must do and how to verify it. It does not say how to build it.

## 2. Problem
The request asks for a single, dedicated command that reliably turns a CSV file into JSON. Simple ad-hoc approaches, such as splitting each line on commas, break on quoted fields that contain commas or newlines. The request names these cases explicitly, so correct quoting is a core requirement and not an edge case.

Evidence: the only source is the feature request. The workspace was empty when this PRD was written. No existing code, docs or user research was available.

## 3. Users
- **Developers and data or ops practitioners working in a terminal.** They have a CSV file, such as an export from a spreadsheet or another system, and need JSON for another tool, an API or a script.
- **Shell pipelines and scripts.** Another command's output is piped into `csv2json` through standard input, and the JSON is piped onward. This user needs predictable output on stdout, errors kept off stdout, and meaningful exit codes.

## 4. Goals
- G1: A user can convert a well-formed CSV file to JSON with one command.
- G2: Quoted fields that contain commas, newlines or escaped quotes come through with their exact content.
- G3: The tool works the same way whether input comes from a file path or from standard input, so it fits in pipelines.
- G4: A user can choose between compact (machine-oriented) and indented (human-readable) output.
- G5: Failures are clear. When input can't be processed, the user gets a diagnostic and a failing exit status rather than silently wrong JSON.

## 5. Scope (in scope)
- S1. **Input from a file path:** the user passes a file path as an argument.
- S2. **Input from standard input:** if no file path is given, the tool reads CSV from stdin. *(See A2.)*
- S3. **Header row:** the first row supplies the field names. Each later row becomes one JSON object whose keys are the header names and whose values are that row's fields.
- S4. **Output shape:** the output is one JSON array of objects, one object per data row, in input order. Keys within each object follow header column order. *(See A1.)*
- S5. **Quoted-field handling:** fields enclosed in double quotes may contain commas, line breaks and doubled double-quotes (`""`, which means a literal `"`). These are parsed as part of the field value. *(See A3.)*
- S6. **Line endings:** both LF and CRLF row terminators are accepted. A trailing newline at end of input doesn't create an extra empty record.
- S7. **Output destination:** JSON is written to standard output.
- S8. **`--pretty` flag:** produces indented, multi-line JSON. Without the flag, output is compact. Both forms carry the same data.
- S9. **Error handling:** problems such as an unreadable file or malformed CSV produce a message on standard error and a non-zero exit status.
- S10. **Valid JSON escaping:** any field content, including quotes, backslashes, control characters such as embedded newlines, and non-ASCII text, appears in the output as valid JSON that decodes to the original text.

## 6. Non-goals / out of scope
- Converting JSON back to CSV.
- Delimiters other than comma, such as tabs, semicolons or pipes, and options to configure the delimiter or quote character.
- Type inference. Numbers, booleans and empty values are **not** converted to JSON numbers, booleans or null. All values are strings. *(See A4.)*
- A "no header" mode, custom header names, or selecting, renaming or filtering columns.
- Other output formats, such as JSON Lines/NDJSON, nested objects, or keying output by a column.
- Writing output to a file through a flag. Users can redirect stdout instead.
- Processing several input files in one invocation.
- Detecting or converting character encodings other than UTF-8. *(See A6.)*
- Configuring indentation width or style.
- Spreadsheet formats such as .xlsx, a GUI, or a library/API for programmatic use.
- Performance or size targets. None were given. *(See Q7.)*

## 7. Acceptance criteria
Unless stated otherwise, "the output" means what is written to stdout, parsed as JSON.

**Input sources**
- **AC-1:** Given a readable CSV file passed as a path argument, the tool writes the corresponding JSON to stdout and exits with status 0.
- **AC-2:** Given the same CSV content piped through stdin with no path argument, the output is identical, byte for byte, to the output of AC-1.
- **AC-3:** Given a path to a file that does not exist, the tool writes an error message to stderr that identifies the path, writes nothing to stdout, and exits with a non-zero status.
- **AC-4:** Given a path the user does not have permission to read, the tool writes an error message to stderr, writes nothing to stdout, and exits with a non-zero status.

**Headers and output shape**
- **AC-5:** Given the input `name,age\nAda,36\nAlan,41\n`, the output equals `[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]` when parsed as JSON.
- **AC-6:** Within each output object, keys appear in the same order as the header columns, and the objects appear in the same order as the input rows.
- **AC-7:** Given input that has only a header row and no data rows, the output is an empty JSON array `[]` and the exit status is 0.
- **AC-8:** Given completely empty input (zero bytes), the output is an empty JSON array `[]` and the exit status is 0. *(Assumption A5; see Q4.)*
- **AC-9:** All field values in the output are JSON strings, including values that look like numbers or booleans. An empty field becomes `""`.

**Quoting and parsing**
- **AC-10:** A quoted field that contains a comma, such as `"Smith, John"`, produces a single value `Smith, John` and does not shift later columns.
- **AC-11:** A quoted field that contains a line break produces a single value containing that line break. The record it belongs to is not split into several output objects.
- **AC-12:** A quoted field containing a doubled quote (`"She said ""hi"""`) produces the value `She said "hi"`.
- **AC-13:** Input with CRLF row endings produces the same output as the same input with LF row endings. No `\r` characters appear in values unless they were inside a quoted field.
- **AC-14:** A trailing newline at the end of input does not produce an extra object. Input with and without a final newline produces the same output.
- **AC-15:** Header names that are quoted, or that contain commas, are used as keys with the quotes removed, following the same rules as AC-10 to AC-12.
- **AC-16:** Field values that contain JSON-special characters (`"`, `\`, control characters) or non-ASCII UTF-8 text produce output that is valid JSON and decodes back to the exact original value.

**Malformed input**
- **AC-17:** Given input with an unterminated quoted field (an opening quote with no closing quote before end of input), the tool writes an error message to stderr, writes no JSON to stdout, and exits with a non-zero status.
- **AC-18:** Given a data row with a different number of fields than the header row, the tool writes an error message to stderr that identifies the offending row (for example by line or record number), writes no JSON to stdout, and exits with a non-zero status. *(Assumption A7; see Q3.)*

**Output formatting**
- **AC-19:** Without `--pretty`, the JSON output contains no line breaks or indentation between tokens. The only newline allowed is an optional single trailing newline.
- **AC-20:** With `--pretty`, the output is spread over several lines and nested elements are indented. Parsed as JSON, it is equal to the output without `--pretty` for the same input.
- **AC-21:** `--pretty` works with both a file path argument and stdin input.
- **AC-22:** All JSON output goes to stdout and all error and diagnostic messages go to stderr. A successful run writes nothing to stderr.

**Usage errors**
- **AC-23:** Given an unrecognized option, such as `--bogus`, the tool writes a usage or error message to stderr and exits with a non-zero status.

## 8. Assumptions and open questions
| # | Assumption (used in this PRD) | Open question it stands in for |
|---|---|---|
| A1 | Output is a single JSON array of objects keyed by header name. | Q1: Is an array of objects the expected shape, or would some users want another shape, such as an array of arrays or NDJSON? |
| A2 | Stdin is read when no path argument is given. Whether `-` also means stdin is left to engineering. | Q2: Should `-` explicitly mean stdin? What happens when stdin is an interactive terminal with nothing piped in (wait, or print usage)? |
| A3 | Quoting follows common CSV conventions: double-quote enclosure, with `""` as an escaped quote. | Q5: How strict should parsing be about stray quotes inside unquoted fields, or text after a closing quote? Error out or tolerate? |
| A4 | All values are emitted as strings, with no type inference. | Q6: Do users need numbers, booleans or nulls inferred? If so, it would be a future opt-in flag. |
| A5 | Empty input (0 bytes) produces `[]` with exit 0. | Q4: Should empty input be treated as an error instead? |
| A6 | Input is UTF-8. A leading UTF-8 byte-order mark should not end up in the first header name. | Q8: Must other encodings be supported? |
| A7 | Rows whose field count doesn't match the header count are an error. | Q3: Should short or long rows be tolerated instead, for example by padding missing fields with `""` or dropping/collecting extras? |
| A8 | Duplicate header names are not defined by the request. | Q9: What should happen with duplicate or empty header names: an error, last value wins, or automatic renaming? No acceptance criterion covers this until it is decided. |
| A9 | Indentation width for `--pretty` is left open. Only "indented, multi-line" is required. | Q10: Is a specific indentation width (for example 2 spaces) required? |
| — | — | Q7: Are there file-size or performance expectations, such as streaming very large files with bounded memory? None were given, so no criterion is set. |
| — | — | Q11: Should the tool offer `--help` / `--version`? Not requested, so not required. |

## 9. Constraints and references
- **Constraint (from the request):** the tool is a command-line program named `csv2json`.
- **Constraint (from the request):** input is a file path or standard input, the first row is headers, quoted fields with commas and newlines must be handled, and `--pretty` produces indented output.
- **References:** none. The workspace contained no files when this PRD was written, so there were no existing docs, code or conventions to align with.
- **Not decided here (owned by engineering):** implementation language, libraries, packaging and distribution.
