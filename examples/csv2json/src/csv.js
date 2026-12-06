import { CsvError } from './errors.js';

const QUOTE = '"';
const COMMA = ',';
const CR = '\r';
const LF = '\n';

/**
 * Parses CSV text into physical records (tech-plan §2.2).
 *
 * Pure and generic: knows nothing about headers, files or JSON. Single
 * index-based scan, linear in the input length.
 *
 * - A leading BOM (U+FEFF) is dropped; `''` yields `[]`.
 * - Delimiter `,`, quote `"`. Record terminators outside quotes: `\r\n`,
 *   `\n` or a lone `\r`, each counting as one line break.
 * - A terminator ends a record; at EOF a final record is emitted only if
 *   something was consumed since the last terminator (so a trailing newline
 *   adds no row, but `"a\n\n"` yields a second row `['']`).
 * - A `"` as the first character of a field opens a quoted field: inside it,
 *   everything is literal (line breaks kept verbatim, still counted as lines)
 *   except `""`, which yields one `"`. A `"` elsewhere is a literal char.
 *
 * @param {string} text  Decoded CSV input.
 * @returns {Array<{ fields: string[], line: number }>} Every record with the
 *   1-based physical line on which it starts (the header is line 1).
 * @throws {CsvError} `UNTERMINATED_QUOTE` `{ line }` (line of the opening
 *   quote) when EOF is reached inside a quoted field; `CHAR_AFTER_QUOTE`
 *   `{ line }` when a closing quote is followed by anything other than `,`,
 *   a terminator or EOF.
 */
export function parseCsv(text) {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  const rows = [];

  let i = start;
  let line = 1;
  let recordLine = 1;
  let fields = [];
  let pending = false; // characters consumed since the last terminator

  while (i < n) {
    // At the start of a field.
    let value;
    if (text[i] === QUOTE) {
      const quoteLine = line;
      const parts = [];
      let segStart = ++i;
      for (;;) {
        if (i >= n) throw new CsvError('UNTERMINATED_QUOTE', { line: quoteLine });
        const c = text[i];
        if (c === QUOTE) {
          parts.push(text.slice(segStart, i));
          if (text[i + 1] === QUOTE) {
            parts.push(QUOTE);
            i += 2;
            segStart = i;
            continue;
          }
          i += 1;
          break;
        }
        if (c === LF || (c === CR && text[i + 1] !== LF)) line += 1;
        i += 1;
      }
      value = parts.join('');
      if (i < n && text[i] !== COMMA && text[i] !== CR && text[i] !== LF) {
        throw new CsvError('CHAR_AFTER_QUOTE', { line });
      }
    } else {
      const fieldStart = i;
      while (i < n && text[i] !== COMMA && text[i] !== CR && text[i] !== LF) i += 1;
      value = text.slice(fieldStart, i);
    }
    fields.push(value);
    pending = true;

    if (i >= n) break;
    const c = text[i];
    if (c === COMMA) {
      i += 1;
      if (i >= n) fields.push(''); // trailing comma at EOF: one more empty field
      continue;
    }
    // Record terminator: \r\n, \n or lone \r.
    i += c === CR && text[i + 1] === LF ? 2 : 1;
    rows.push({ fields, line: recordLine });
    line += 1;
    recordLine = line;
    fields = [];
    pending = false;
  }

  if (pending) rows.push({ fields, line: recordLine });
  return rows;
}
