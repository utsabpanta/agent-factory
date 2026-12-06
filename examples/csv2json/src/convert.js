import { CsvError } from './errors.js';

/**
 * Maps parsed CSV rows to records keyed by the header row (tech-plan §2.3,
 * as amended by docs/review.md B1).
 *
 * Each record is an ordered list of `[key, value]` pairs in header column
 * order, NOT a plain object: JS objects always enumerate integer-like keys
 * (e.g. "2023") first, which would break AC-6 for such headers.
 *
 * - `rows[0].fields` is the header; no rows or a header only → `[]`.
 * - Every data row must have exactly as many fields as the header; the
 *   first mismatch (in input order) throws.
 * - Values are always strings. Any header text (including `__proto__`)
 *   is a valid key. Duplicate header names collapse to one entry at the
 *   first occurrence's position carrying the last occurrence's value.
 *
 * @param {Array<{ fields: string[], line: number }>} rows  `parseCsv` output.
 * @returns {Array<Array<[string, string]>>}
 * @throws {CsvError} `FIELD_COUNT` `{ record, line, fields, expected }`.
 */
export function toRecords(rows) {
  if (rows.length === 0) return [];
  const header = rows[0].fields;

  // For each header column: index of the output entry it writes to.
  const slotOf = new Map();
  const slots = [];
  for (let j = 0; j < header.length; j++) {
    if (!slotOf.has(header[j])) slotOf.set(header[j], slotOf.size);
    slots.push(slotOf.get(header[j]));
  }
  const keys = [...slotOf.keys()];

  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const { fields, line } = rows[i];
    if (fields.length !== header.length) {
      throw new CsvError('FIELD_COUNT', {
        record: i,
        line,
        fields: fields.length,
        expected: header.length,
      });
    }
    const entries = keys.map((k) => [k, '']);
    for (let j = 0; j < header.length; j++) entries[slots[j]][1] = fields[j];
    records.push(entries);
  }
  return records;
}

/**
 * Serializes records as a JSON array followed by exactly one newline.
 * Keys are emitted in entry order. Every key and value is escaped with
 * `JSON.stringify(string)`. Pretty output is byte-identical to
 * `JSON.stringify(obj, null, 2)` for the same key order.
 *
 * @param {Array<Array<[string, string]>>} records  `toRecords` output.
 * @param {{ pretty?: boolean }} [options]  `pretty` → 2-space indentation.
 * @returns {string}
 */
export function formatJson(records, { pretty = false } = {}) {
  if (records.length === 0) return '[]\n';
  const s = JSON.stringify;
  if (!pretty) {
    const objs = records.map(
      (r) => '{' + r.map(([k, v]) => s(k) + ':' + s(v)).join(',') + '}',
    );
    return '[' + objs.join(',') + ']\n';
  }
  const objs = records.map((r) =>
    r.length === 0
      ? '  {}'
      : '  {\n' + r.map(([k, v]) => '    ' + s(k) + ': ' + s(v)).join(',\n') + '\n  }',
  );
  return '[\n' + objs.join(',\n') + '\n]\n';
}
