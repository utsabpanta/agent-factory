import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync, existsSync, type Dirent } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Not snapshotted, for size. The shell sandbox denies writes to `.git`, and
 * `node_modules` is not a place the dependency-free briefs write to, but a
 * change in either is invisible to the write-scope invariant.
 */
const IGNORED = new Set(['node_modules', '.git']);

export type Snapshot = Map<string, string>;

export interface WorkspaceDiff {
  added: string[];
  modified: string[];
  deleted: string[];
}

/** Resolves a fixture-relative path, refusing anything that escapes the root. */
export function safeJoin(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const back = path.relative(root, abs);
  if (back === '' || back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) {
    throw new Error(`path escapes workspace: ${rel}`);
  }
  return abs;
}

export function createWorkspace(fixture: { path: string; content: string }[], prefix = 'factory-'): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  for (const f of fixture) {
    const abs = safeJoin(root, f.path);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, f.content);
  }
  return root;
}

/** Never throws: an agent that locks a directory must not be able to crash the run that cleans up after it. */
export function removeWorkspace(root: string): void {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    try {
      execFileSync('/bin/chmod', ['-R', 'u+rwx', root], { stdio: 'ignore' });
      rmSync(root, { recursive: true, force: true });
    } catch {
      // left behind in the temp directory
    }
  }
}

const HASH_LIMIT = 64 * 1024 * 1024;

export function snapshot(root: string): Snapshot {
  const out: Snapshot = new Map();
  // Anything that cannot be read is recorded rather than thrown: a directory an
  // agent made unreadable then shows up as a change, and is judged like one.
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      out.set(path.relative(root, dir).split(path.sep).join('/') || '.', 'unreadable');
      return;
    }
    for (const entry of entries) {
      if (IGNORED.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      try {
        if (entry.isSymbolicLink()) out.set(rel, `symlink:${readlinkSync(abs)}`);
        else if (entry.isDirectory()) walk(abs);
        else if (entry.isFile()) {
          const { size, mtimeMs } = statSync(abs);
          out.set(rel, size > HASH_LIMIT ? `large:${size}:${mtimeMs}` : createHash('sha256').update(readFileSync(abs)).digest('hex'));
        }
      } catch {
        out.set(rel, 'unreadable');
      }
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

export function diffSnapshots(before: Snapshot, after: Snapshot): WorkspaceDiff {
  const diff: WorkspaceDiff = { added: [], modified: [], deleted: [] };
  for (const [p, hash] of after) {
    const prev = before.get(p);
    if (prev === undefined) diff.added.push(p);
    else if (prev !== hash) diff.modified.push(p);
  }
  for (const p of before.keys()) if (!after.has(p)) diff.deleted.push(p);
  for (const list of Object.values(diff)) list.sort();
  return diff;
}

export function touched(diff: WorkspaceDiff): string[] {
  return [...diff.added, ...diff.modified, ...diff.deleted].sort();
}
