import { readFile as fsReadFile } from 'node:fs/promises';
import { InputError } from './errors.js';

/** Name used for stdin in messages. */
export const STDIN_NAME = 'standard input';

/** Lowercase descriptions for OS error codes that map to UNREADABLE. */
const REASONS = {
  EISDIR: 'is a directory',
  ENOTDIR: 'not a directory',
  ELOOP: 'too many levels of symbolic links',
  ENAMETOOLONG: 'file name too long',
  EIO: 'input/output error',
  EMFILE: 'too many open files',
  EBUSY: 'resource busy or locked',
};

function reasonFor(err) {
  if (err && REASONS[err.code]) return REASONS[err.code];
  return String(err?.code || err?.message || 'unknown error').toLowerCase();
}

function mapFileError(err, path) {
  switch (err?.code) {
    case 'ENOENT':
      return new InputError('NOT_FOUND', { path });
    case 'EACCES':
    case 'EPERM':
      return new InputError('PERMISSION', { path });
    default:
      return new InputError('UNREADABLE', { path, reason: reasonFor(err) });
  }
}

/**
 * Reads the whole input as UTF-8 text (tech-plan §2.5).
 *
 * The BOM is NOT stripped here (the parser does it). Invalid UTF-8 becomes
 * U+FFFD. Stdin chunks are concatenated and decoded once, so multi-byte
 * characters split across chunks survive.
 *
 * @param {string|null} file  FILE argument as typed, or null for stdin.
 * @param {{ readFile?: (path: string) => Promise<Buffer>,
 *           stdin?: AsyncIterable<Buffer|string> }} [deps]
 * @returns {Promise<{ text: string, sourceName: string }>}
 * @throws {InputError} `NOT_FOUND`, `PERMISSION` or `UNREADABLE`.
 */
export async function readSource(file, deps = {}) {
  const readFile = deps?.readFile ?? fsReadFile;
  const stdin = deps?.stdin ?? process.stdin;

  if (file !== null && file !== undefined) {
    let buf;
    try {
      buf = await readFile(file);
    } catch (err) {
      throw mapFileError(err, file);
    }
    return { text: Buffer.from(buf).toString('utf8'), sourceName: file };
  }

  const chunks = [];
  try {
    for await (const chunk of stdin) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
    }
  } catch (err) {
    throw new InputError('UNREADABLE', { path: STDIN_NAME, reason: reasonFor(err) });
  }
  return { text: Buffer.concat(chunks).toString('utf8'), sourceName: STDIN_NAME };
}
