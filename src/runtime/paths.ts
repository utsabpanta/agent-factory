import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function insideRel(root: string, abs: string): string | null {
  const rel = path.relative(root, abs);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel;
}

/**
 * Resolves `target` against the workspace `root` (which must be a real path)
 * and returns its workspace-relative form with forward slashes, or null when
 * it is not safely inside.
 *
 * "Safely" means no component below the root is a symbolic link, live or
 * dangling. A lexical check alone is not enough: an agent with a shell can
 * plant `docs/prd.md -> ~/somewhere` and then ask to write `docs/prd.md`.
 * `lstat` sees a dangling link where `existsSync` does not.
 */
export function containedPath(root: string, target: string): string | null {
  let abs = path.resolve(root, target);
  let rel = insideRel(root, abs);
  if (rel === null) {
    // The same directory can be named two ways (/var and /private/var on macOS):
    // resolve the deepest existing ancestor and try again.
    let probe = abs;
    let tail = '';
    while (!lstatOrNull(probe) && path.dirname(probe) !== probe) {
      tail = path.join(path.basename(probe), tail);
      probe = path.dirname(probe);
    }
    try {
      abs = path.join(realpathSync(probe), tail);
    } catch {
      return null;
    }
    rel = insideRel(root, abs);
    if (rel === null) return null;
  }
  let cursor = root;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    const st = lstatOrNull(cursor);
    if (!st) break;
    if (st.isSymbolicLink()) return null;
  }
  return rel.split(path.sep).join('/');
}
