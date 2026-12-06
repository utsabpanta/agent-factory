/**
 * Typed errors shared by every csv2json module (tech-plan §2.1).
 *
 * Each error carries a machine-readable `code` and a structured `details`
 * object. `message` is developer-only text and is NEVER shown to users:
 * user-facing copy is produced exclusively by `src/messages.js`.
 */

/** Builds a short developer message such as `FIELD_COUNT {"record":2}`. */
function devMessage(code, details) {
  return `${code} ${JSON.stringify(details)}`;
}

/**
 * Malformed CSV content.
 *
 * Codes and details:
 * - `'UNTERMINATED_QUOTE'` `{ line }`: 1-based line of the opening quote.
 * - `'CHAR_AFTER_QUOTE'`   `{ line }`: 1-based line of the offending character.
 * - `'FIELD_COUNT'` `{ record, line, fields, expected }`: `record` is the
 *   1-based data-record number (first row after the header = 1), `line` the
 *   1-based physical line where that record starts, `fields` its field count
 *   and `expected` the header's field count.
 */
export class CsvError extends Error {
  /**
   * @param {'UNTERMINATED_QUOTE'|'CHAR_AFTER_QUOTE'|'FIELD_COUNT'} code
   * @param {object} details
   */
  constructor(code, details) {
    super(devMessage(code, details));
    this.name = 'CsvError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Invalid command-line usage.
 *
 * Codes and details:
 * - `'UNKNOWN_OPTION'` `{ option }`: the argument exactly as typed.
 * - `'TOO_MANY_ARGS'`  `{ count }`: number of positional arguments given.
 */
export class UsageError extends Error {
  /**
   * @param {'UNKNOWN_OPTION'|'TOO_MANY_ARGS'} code
   * @param {object} details
   */
  constructor(code, details) {
    super(devMessage(code, details));
    this.name = 'UsageError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Input source could not be read.
 *
 * Codes: `'NOT_FOUND'`, `'PERMISSION'`, `'UNREADABLE'`.
 * Details: `{ path, reason }`. `path` is the FILE argument as typed (or
 * `'standard input'`); `reason` is a lowercase OS description, used only by
 * `UNREADABLE` and optional for the other codes.
 */
export class InputError extends Error {
  /**
   * @param {'NOT_FOUND'|'PERMISSION'|'UNREADABLE'} code
   * @param {{ path: string, reason?: string }} details
   */
  constructor(code, details) {
    super(devMessage(code, details));
    this.name = 'InputError';
    this.code = code;
    this.details = details;
  }
}
