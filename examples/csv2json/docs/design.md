# Interaction Design: csv2json

Source: `docs/prd.md` (PRD: csv2json — CSV to JSON command-line converter). Every element below cites the PRD acceptance criterion (AC-1 … AC-23) it satisfies. Items marked **Assumption** need PRD-owner confirmation and are also listed in §8. Engineering should not treat them as settled requirements until the owner confirms them.

---

## 1. Overview and interface type

- **Interface type:** command-line interface (CLI). It is a single command, `csv2json`, with no subcommands. (PRD §9 constraint; AC-1)
- **Users:** people at a terminal and shell pipelines or scripts (PRD §3). The pipeline user drives the stdout/stderr split and the exit-code rules (AC-22, AC-3, AC-17, AC-23).
- **What the user observes:** CSV goes in from a file path or stdin. JSON comes out on stdout as an array of objects with string values. Diagnostics go to stderr. The exit status reports success or failure.

### 1.1 Command synopsis

```
csv2json [--pretty] [FILE]
```

| Element | Meaning | Trace |
|---|---|---|
| `FILE` (optional, positional, at most one) | Path to a CSV file to read. | AC-1, AC-3, AC-4 |
| *(no FILE)* | Read CSV from standard input. | AC-2 |
| `--pretty` (optional flag) | Write indented, multi-line JSON instead of compact JSON. | AC-19, AC-20, AC-21 |

- `--pretty` may come before or after `FILE`. `csv2json --pretty data.csv` and `csv2json data.csv --pretty` behave the same. (AC-21: `--pretty` works with a file argument and with stdin.)
- These are the only options. Any other argument that starts with `-` is an unrecognized option (§3.4). (AC-23)
- More than one positional argument is a usage error (§3.5). This is the error state of the file-input command that AC-1 defines; processing several files is a PRD non-goal. (AC-1, AC-23)

### 1.2 Exit statuses

| Status | When | Trace |
|---|---|---|
| `0` | Conversion succeeded. This includes header-only input and empty input. | AC-1, AC-2, AC-7, AC-8 |
| `1` | Input problem: the file is missing or unreadable, or the CSV is malformed (unterminated quote, field-count mismatch). | AC-3, AC-4, AC-17, AC-18 |
| `2` | Usage problem: unrecognized option or too many arguments. | AC-23 |

**Assumption (exit codes):** The PRD requires only "non-zero" for failures. Using `1` for input errors and `2` for usage errors lets scripts tell them apart. This is pending PRD-owner confirmation. If the owner prefers it, a single non-zero value such as `1` for every failure also satisfies AC-3, AC-4, AC-17, AC-18 and AC-23. See §8, OI-1.

---

## 2. Flows

### Flow F1: Convert a file (happy path) — AC-1, AC-5, AC-6, AC-9, AC-19, AC-22
1. The user runs `csv2json data.csv`. (AC-1)
2. The tool reads `data.csv` and treats the first record as the header row. (AC-5)
3. Each following record becomes one object. Keys are the header names in column order, and values are that record's fields as JSON strings. Objects keep the input order. (AC-5, AC-6, AC-9)
4. The tool writes one compact JSON array plus a single trailing newline to stdout. (AC-19)
5. The tool writes nothing to stderr and exits `0`. (AC-1, AC-22)
   - **Branch 2a: the file does not exist** → §3.2 state E1, exit `1`, nothing on stdout. (AC-3)
   - **Branch 2b: the file cannot be read (permission denied, a directory, or another read failure)** → §3.2 state E2/E3, exit `1`, nothing on stdout. (AC-4)
   - **Branch 3a: unterminated quoted field** → §3.2 state E4, exit `1`, no JSON on stdout. (AC-17)
   - **Branch 3b: a data record's field count differs from the header's** → §3.2 state E5, exit `1`, no JSON on stdout. (AC-18)
   - **Branch 2c: the file contains only a header row** → `[]`, exit `0`. (AC-7)
   - **Branch 2d: the file is zero bytes** → `[]`, exit `0`. (AC-8)

### Flow F2: Convert from standard input (pipeline) — AC-2, AC-22
1. The user pipes data in, for example `some-export | csv2json | next-tool`, or redirects it with `csv2json < data.csv`. (AC-2)
2. Because no `FILE` is given, the tool reads CSV from stdin until end of input. (AC-2)
3. Steps 2–5 of F1 apply unchanged. Stdout is byte-for-byte identical to `csv2json data.csv` for the same content. (AC-2)
   - **Branch: malformed CSV on stdin** → same states as F1 3a/3b. The error message uses the source name `standard input` instead of a path (§5). (AC-17, AC-18, AC-2)
   - **Branch: empty stdin (zero bytes)** → `[]`, exit `0`. (AC-8)
   - **Note:** if stdin is an interactive terminal with nothing piped in, the tool waits for input until end-of-file (Ctrl-D on Unix-like systems). This follows from AC-2 and is not a separately designed behavior. Whether to print usage instead is an open PRD question (§8, OI-3). (AC-2)

### Flow F3: Pretty output — AC-20, AC-21
1. The user adds `--pretty`, for example `csv2json --pretty data.csv` or `cat data.csv | csv2json --pretty`. (AC-20, AC-21)
2. Parsing and error behavior are identical to F1/F2. (AC-20, AC-21)
3. Stdout contains the same data as compact mode, spread over several lines with nested elements indented (§4.2). (AC-20)
4. The tool exits `0` and writes nothing to stderr. (AC-20, AC-22)
   - **Branch: any error from F1/F2** → same stderr message and exit status as without `--pretty`. Nothing goes to stdout. (AC-21, AC-17, AC-18, AC-3, AC-4)

### Flow F4: Quoted and special content — AC-10 … AC-16
1. The user converts CSV whose fields (including header fields) are wrapped in double quotes and contain commas, line breaks or doubled quotes `""`. (AC-10, AC-11, AC-12, AC-15)
2. Each quoted field becomes exactly one value. The enclosing quotes are removed, `""` becomes `"`, and embedded commas and line breaks are kept. Later columns don't shift, and a record with an embedded line break stays one object. (AC-10, AC-11, AC-12, AC-15)
3. CRLF and LF row endings produce identical output. A `\r` appears in a value only if it was inside a quoted field. (AC-13)
4. A final newline at the end of input doesn't add an object. (AC-14)
5. Values containing `"`, `\`, control characters or non-ASCII UTF-8 are written as valid JSON that decodes to the exact original text. (AC-16)
   - **Branch: a quote is opened and never closed before end of input** → state E4. (AC-17)

### Flow F5: Usage errors — AC-23
1. The user runs `csv2json --bogus data.csv`. (AC-23)
2. The tool reads no input. It writes the unrecognized-option message and the usage line to stderr (§5, U1). (AC-23)
3. The tool writes nothing to stdout and exits `2` (see the exit-code assumption in §1.2). (AC-23, AC-22)
   - **Branch: two or more positional arguments**, for example `csv2json a.csv b.csv` → message U2, exit `2`, nothing on stdout. (AC-23; error state of the file-input command, AC-1)

---

## 3. States for the `csv2json` command

The command has one surface, so all states are listed here.

### 3.1 Success and empty states

| ID | State | Trigger | stdout | stderr | Exit | Trace |
|---|---|---|---|---|---|---|
| S1 | Success (compact) | Valid CSV with ≥1 data record, no `--pretty` | One-line JSON array + `\n` | *(empty)* | 0 | AC-1, AC-2, AC-5, AC-19, AC-22 |
| S2 | Success (pretty) | Valid CSV with ≥1 data record, `--pretty` | Multi-line indented JSON array + `\n` | *(empty)* | 0 | AC-20, AC-21, AC-22 |
| S3 | Empty: header only | Header row and no data records, with or without a trailing newline | `[]` + `\n` | *(empty)* | 0 | AC-7, AC-14 |
| S4 | Empty: zero-byte input | File or stdin with 0 bytes | `[]` + `\n` | *(empty)* | 0 | AC-8 |

- In `--pretty` mode, S3 and S4 also print `[]` on one line, because there are no nested elements to indent. Parsed as JSON, this equals the compact output. (AC-20, AC-7, AC-8)

### 3.2 Error states

In every error state, **nothing is written to stdout**, not even partial JSON or JSON produced before the error was found. The message goes to stderr. (AC-3, AC-4, AC-17, AC-18, AC-22)

| ID | State | Trigger | stderr (see §5 for exact copy) | Exit | Trace |
|---|---|---|---|---|---|
| E1 | File not found | `FILE` does not exist | M1 | 1 | AC-3 |
| E2 | Permission denied | `FILE` exists but the user may not read it | M2 | 1 | AC-4 |
| E3 | Other unreadable path | `FILE` is a directory or reading fails for another reason | M3 | 1 | AC-4 (error state of unreadable input, which AC-4 defines) |
| E4 | Unterminated quoted field | An opening `"` has no closing `"` before end of input | M4 | 1 | AC-17 |
| E5 | Field-count mismatch | A data record has more or fewer fields than the header | M5 | 1 | AC-18 |
| E6 | Unrecognized option | Any argument starting with `-` other than `--pretty` | U1 | 2 | AC-23 |
| E7 | Too many arguments | More than one positional `FILE` | U2 | 2 | AC-23; AC-1 (error state of file input) |

- **Precedence:** usage errors (E6, E7) are checked before any input is read. If several input problems exist, only the first one found in input order is reported, as one message. (AC-23, AC-17, AC-18)
- **Errors in `--pretty` mode** are identical to errors in compact mode. (AC-21)

### 3.3 In-progress / loading state
**Not applicable.** No progress indicator, spinner or status line is shown. A successful run must write nothing to stderr (AC-22), and stdout must contain only the JSON (AC-19, AC-20). The tool stays silent until it finishes. (AC-22)

### 3.4 Edge states the ACs imply

| Edge | Behavior | Trace |
|---|---|---|
| Field contains a comma inside quotes | One value, and columns don't shift | AC-10 |
| Field contains a line break inside quotes | One value with the line break, in one object. JSON shows it as `\n` (or `\r\n` if CRLF was inside the quotes). | AC-11, AC-16 |
| Field contains `""` | Becomes a literal `"` and is written in JSON as `\"` | AC-12, AC-16 |
| Quoted header names | Quotes removed, and the same rules as values apply | AC-15 |
| CRLF input | Same output as LF input | AC-13 |
| Input with no final newline | Same output as with a final newline | AC-14 |
| Values like `36`, `true`, empty | Always strings: `"36"`, `"true"`, `""` | AC-9 |
| Non-ASCII UTF-8 text | Decodes to the exact original text | AC-16 |

---

## 4. Output specification (stdout)

### 4.1 Compact (default) — AC-5, AC-19
- One JSON array on one line, with no spaces, line breaks or indentation between tokens, followed by exactly one `\n`. (AC-19)
- Example for the input `name,age\nAda,36\nAlan,41\n` (AC-5):
```
[{"name":"Ada","age":"36"},{"name":"Alan","age":"41"}]
```
- The trailing `\n` is a design choice within AC-19, which allows an optional single trailing newline. It keeps the shell prompt on its own line. (AC-19)

### 4.2 Pretty (`--pretty`) — AC-20
- The array brackets each sit on their own line. Each object starts on its own line and is indented one level inside the array. Each key/value pair sits on its own line, indented one level inside its object. Output ends with exactly one `\n`. (AC-20)
- Parsed as JSON, the output equals the compact output for the same input. (AC-20)
- Illustrative example (indentation width shown as 2 spaces **for illustration only**. The PRD leaves the width open; see §8, OI-4):
```
[
  {
    "name": "Ada",
    "age": "36"
  },
  {
    "name": "Alan",
    "age": "41"
  }
]
```

### 4.3 Shape rules (both modes)
- The top level is always an array, even for zero records. (AC-5, AC-7, AC-8)
- Keys follow header column order, and objects follow input record order. (AC-6)
- All values are JSON strings. (AC-9)
- Escaping is valid JSON that round-trips to the original text, including `"`, `\`, control characters and non-ASCII. (AC-16)
- Output is identical for file input and stdin input. (AC-2, AC-21)

---

## 5. Copy reference (stderr)

General format for every message: one line that starts with `csv2json: error: `, ends with a newline, and is written to stderr. Usage errors add a second line with the synopsis. Text is plain ASCII with no color or styling. (AC-22, AC-23)

`<path>` is the `FILE` argument exactly as the user typed it. `<source>` is `<path>` for file input or the literal text `standard input` for stdin. `<reason>` is the operating system's description of the failure, in lowercase. (AC-3, AC-4, AC-17, AC-18)

| ID | Exact text (stderr) | When | Trace |
|---|---|---|---|
| M1 | `csv2json: error: cannot open '<path>': no such file or directory. Check the path and try again.` | E1 | AC-3 (identifies the path) |
| M2 | `csv2json: error: cannot open '<path>': permission denied. Check the file's permissions or run as a user who can read it.` | E2 | AC-4 |
| M3 | `csv2json: error: cannot read '<path>': <reason>. Make sure the path is a readable CSV file.` | E3 (for example, `<reason>` = `is a directory`) | AC-4 (error state of unreadable input) |
| M4 | `csv2json: error: <source>: unterminated quoted field starting at line <L>. Add the missing closing double quote (") or check the input for a stray quote.` | E4 | AC-17 |
| M5 | `csv2json: error: <source>: record <R> (line <L>) has <N> fields, but the header has <H>. Make every row have the same number of fields as the header.` | E5 | AC-18 (identifies the offending row by record and line number) |
| U1 | `csv2json: error: unrecognized option '<option>'.`<br>`Usage: csv2json [--pretty] [FILE]` | E6 | AC-23 |
| U2 | `csv2json: error: too many arguments; expected at most one FILE but got <K>.`<br>`Usage: csv2json [--pretty] [FILE]` | E7 | AC-23; AC-1 (error state of file input) |

Placeholder definitions (AC-17, AC-18):
- `<L>` is a **1-based physical line number** in the input, counting the header row as line 1. For M4 it is the line where the unterminated opening quote appears. For M5 it is the line where the offending record **starts**. Line breaks inside earlier quoted fields count as lines. (AC-17, AC-18)
- `<R>` is the **1-based data-record number**. The first record after the header is record 1. (AC-18)
- `<N>` is the field count of the offending record, and `<H>` is the header's field count. (AC-18)
- `<option>` is the unrecognized argument exactly as typed, for example `--bogus`. (AC-23)
- `<K>` is the number of positional arguments given. (AC-23)

Worked examples:
```
$ csv2json missing.csv
csv2json: error: cannot open 'missing.csv': no such file or directory. Check the path and try again.
$ echo $?
1
```
```
$ printf 'name,age\nAda,36\nAlan\n' | csv2json
csv2json: error: standard input: record 2 (line 3) has 1 fields, but the header has 2. Make every row have the same number of fields as the header.
```
```
$ csv2json --bogus data.csv
csv2json: error: unrecognized option '--bogus'.
Usage: csv2json [--pretty] [FILE]
$ echo $?
2
```
(Traces: AC-3; AC-18 and AC-2; AC-23)

**Assumption (copy wording):** The PRD requires the messages' content (path identified, row identified) but not their wording. The wording above is the designed copy, pending PRD-owner confirmation (§8, OI-1). (AC-3, AC-18, AC-23)

---

## 6. Accessibility and scriptability requirements

Each item is checkable.

| ID | Requirement | How to check | Trace |
|---|---|---|---|
| A11Y-1 | No ANSI color, bold or other escape sequences appear on stdout or stderr in any state. The output reads the same with or without color support, so `NO_COLOR` is satisfied trivially. | Run each state with stdout and stderr captured, and confirm there are no `ESC` (0x1B) bytes. | AC-19, AC-22 |
| A11Y-2 | Output is byte-for-byte identical whether stdout or stderr is a TTY, a pipe or a file. | Compare `csv2json f.csv` in a terminal (captured with `script`) against `csv2json f.csv > out`. | AC-2, AC-19, AC-22 |
| A11Y-3 | Every error message is self-contained plain text that states the problem and the next step, without relying on symbols or color. This makes it usable with screen readers and in logs. | Inspect M1–M5 and U1–U2 against §5. | AC-3, AC-4, AC-17, AC-18, AC-23 |
| A11Y-4 | Every error line starts with the fixed prefix `csv2json: error: ` so scripts and log filters can match it. | `grep '^csv2json: error: '` on stderr for every error state. | AC-22, AC-23 |
| A11Y-5 | Stdout carries only valid JSON on success and is empty on any failure, so a pipeline never receives partial or wrong data. | For E1–E7, confirm stdout is 0 bytes. For S1–S4, confirm stdout parses as JSON. | AC-3, AC-4, AC-17, AC-18, AC-22 |
| A11Y-6 | Exit status is `0` only on success and non-zero on every failure (§1.2). | Check `$?` for each state in §3. | AC-1, AC-3, AC-4, AC-17, AC-18, AC-23 |
| A11Y-7 | `--pretty` output is readable line by line: one key/value pair per line, with consistent indentation using spaces only (no tabs). | Inspect S2 output. | AC-20 |
| A11Y-8 | Error messages and JSON output keep non-ASCII text intact in UTF-8 and never replace or drop it. | Convert a file containing `Zoë,東京` and decode the output. | AC-16 |

---

## 7. Traceability / coverage matrix

| AC | Summary | Design sections |
|---|---|---|
| AC-1 | File path → JSON on stdout, exit 0 | §1.1, §1.2, F1, S1, A11Y-6 |
| AC-2 | Stdin output identical to file | F2, S1, §4.3, A11Y-2 |
| AC-3 | Missing file → stderr names the path, empty stdout, non-zero | F1 2a, E1, M1, A11Y-3/5/6 |
| AC-4 | Unreadable file → stderr, empty stdout, non-zero | F1 2b, E2, E3, M2, M3, A11Y-3/5/6 |
| AC-5 | Example input → exact array | F1, §4.1, §4.3 |
| AC-6 | Key and row order preserved | F1 step 3, §4.3 |
| AC-7 | Header only → `[]`, exit 0 | F1 2c, S3 |
| AC-8 | Zero bytes → `[]`, exit 0 | F1 2d, F2, S4 |
| AC-9 | All values are strings; empty field → `""` | F1 step 3, §3.4, §4.3 |
| AC-10 | Quoted comma | F4, §3.4 |
| AC-11 | Quoted line break | F4, §3.4 |
| AC-12 | Doubled quote | F4, §3.4 |
| AC-13 | CRLF = LF | F4 step 3, §3.4 |
| AC-14 | Trailing newline adds no object | F4 step 4, S3, §3.4 |
| AC-15 | Quoted headers | F4, §3.4 |
| AC-16 | Valid JSON escaping, non-ASCII | F4 step 5, §3.4, §4.3, A11Y-8 |
| AC-17 | Unterminated quote → error | F1 3a, F4, E4, M4, A11Y-3/5/6 |
| AC-18 | Field-count mismatch → error identifying the row | F1 3b, E5, M5, A11Y-3/5/6 |
| AC-19 | Compact output has no line breaks | §4.1, S1, A11Y-1/2 |
| AC-20 | Pretty output is multi-line, indented, equal data | F3, S2, §4.2, A11Y-7 |
| AC-21 | `--pretty` works with file and stdin | §1.1, F3, §3.2 |
| AC-22 | stdout/stderr separation; success has empty stderr | §3.1, §3.3, §5, A11Y-1/4/5 |
| AC-23 | Unrecognized option → usage on stderr, non-zero | F5, E6, E7, U1, U2, A11Y-4/6 |

**Coverage:** 23 of 23 acceptance criteria are designed for. None are uncovered.

---

## 8. Open issues / PRD gaps

None of the items below are requirements, and engineering should not implement them as such. They are questions or recommendations for the PRD owner.

| ID | Issue | Affects | Trace |
|---|---|---|---|
| OI-1 | **Assumption, pending confirmation:** exit codes `1` (input errors) and `2` (usage errors), and the exact wording of M1–M5 and U1–U2. The PRD requires only "non-zero" and the content of the messages. | §1.2, §5 | AC-3, AC-4, AC-17, AC-18, AC-23 |
| OI-2 | PRD A2/Q2: should `-` explicitly mean stdin? The PRD leaves this to engineering, but users can observe it. This design gives `-` no special meaning. The owner should decide whether it does. | §1.1 | AC-2 |
| OI-3 | PRD Q2: when stdin is an interactive terminal with nothing piped in, should the tool wait for input (the current design, following AC-2) or print usage? | F2 | AC-2 |
| OI-4 | PRD A9/Q10: the indentation width for `--pretty` is not specified. §4.2 uses 2 spaces only as an illustration. Engineering needs the owner to decide, or an explicit statement that any consistent width is acceptable. | §4.2 | AC-20 |
| OI-5 | PRD A8/Q9: duplicate or empty header names have no defined behavior and are not designed. | §3.4 | AC-5, AC-6 |
| OI-6 | PRD A3/Q5: stray quotes inside unquoted fields, or text after a closing quote, are not designed (error or tolerate). Only the unterminated-quote case (AC-17) is designed. | §3.2 | AC-17 |
| OI-7 | PRD A6/Q8: a leading UTF-8 byte-order mark "should not end up in the first header name" according to an assumption with no AC. The behavior for input that isn't valid UTF-8 (error or pass-through) is undefined. Both are user-observable. Recommend that the owner add criteria or confirm they are out of scope. | §3.4 | AC-15, AC-16 |
| OI-8 | PRD Q11: `--help` / `--version` are not requested, so they are not designed. With this design, `--help` gets the unrecognized-option message U1, which includes the usage line. Recommendation for the owner, not a requirement: decide whether to add them. | E6 | AC-23 |
| OI-9 | A conventional `--` "end of options" marker, which would let users pass a file whose name starts with `-`, is not in the PRD and is not designed. With this design such a file can be read only through a path like `./-file.csv`. Question for the owner. | §1.1 | AC-1, AC-23 |
| OI-10 | Behavior when stdout is closed early (for example `csv2json big.csv \| head -c 10`) and any size or performance expectations (PRD Q7) are not specified and not designed. | §3.2 | AC-22 |
