import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { globToRegExp } from './glob.js';
import { containedPath } from './paths.js';
import { runShell } from './sandbox.js';

/**
 * The tool set for agents on OpenAI-compatible models. Names and argument
 * names match the Claude tool set, so one brief and one permission policy
 * describe an agent whichever model runs it.
 */
export interface LocalTool {
  description: string;
  parameters: Record<string, unknown>;
  run: (input: Record<string, unknown>, root: string) => Promise<string>;
}

const READ_LINE_CAP = 2000;
const OUTPUT_CAP = 30_000;
const SKIP = new Set(['node_modules', '.git']);

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });

function resolveIn(root: string, p: unknown): string {
  if (typeof p !== 'string' || p === '') throw new Error('a path is required');
  // The policy has already checked this path. Check again here, at the point of
  // use, so the tool is safe on its own: lexical containment and no symlinks.
  const rel = containedPath(root, p);
  if (rel === null) throw new Error(`${p} is outside the workspace or reached through a symbolic link`);
  return path.join(root, rel);
}

function walk(dir: string, root: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, root, out);
    else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join('/'));
  }
  return out;
}

/** Cuts long output and says so, so the model knows it is not seeing everything. */
function capped(text: string, what: string): string {
  if (text.length <= OUTPUT_CAP) return text;
  return `${text.slice(0, OUTPUT_CAP)}\n[${what} truncated: showing the first ${OUTPUT_CAP} of ${text.length} characters]`;
}

export const LOCAL_TOOLS: Record<string, LocalTool> = {
  Read: {
    description: 'Read a text file from the workspace. Returns numbered lines.',
    parameters: obj({ file_path: str('Path relative to the workspace root'), offset: { type: 'integer', description: 'First line to return, from 1' }, limit: { type: 'integer', description: 'Number of lines' } }, ['file_path']),
    run: async (input, root) => {
      const lines = readFileSync(resolveIn(root, input['file_path']), 'utf8').split('\n');
      const start = Math.max(1, Number(input['offset'] ?? 1));
      const limit = Math.min(READ_LINE_CAP, Number(input['limit'] ?? READ_LINE_CAP));
      const slice = lines.slice(start - 1, start - 1 + limit);
      const body = slice.map((l, i) => `${start + i}\t${l}`).join('\n');
      const end = start - 1 + slice.length;
      return end < lines.length ? `${body}\n[showing lines ${start}-${end} of ${lines.length}; pass offset to read more]` : body;
    },
  },
  Write: {
    description: 'Create or overwrite a file in the workspace with the given content.',
    parameters: obj({ file_path: str('Path relative to the workspace root'), content: str('Full file content') }, ['file_path', 'content']),
    run: async (input, root) => {
      const abs = resolveIn(root, input['file_path']);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, String(input['content'] ?? ''));
      return `wrote ${path.relative(root, abs)}`;
    },
  },
  Edit: {
    description: 'Replace an exact string in a file. old_string must occur exactly once unless replace_all is true.',
    parameters: obj({ file_path: str('Path relative to the workspace root'), old_string: str('Exact text to replace'), new_string: str('Replacement text'), replace_all: { type: 'boolean' } }, ['file_path', 'old_string', 'new_string']),
    run: async (input, root) => {
      const abs = resolveIn(root, input['file_path']);
      const before = readFileSync(abs, 'utf8');
      const oldStr = String(input['old_string']);
      const count = oldStr ? before.split(oldStr).length - 1 : 0;
      if (count === 0) throw new Error('old_string not found in file');
      if (count > 1 && input['replace_all'] !== true) throw new Error(`old_string occurs ${count} times; add context to make it unique or set replace_all`);
      writeFileSync(abs, before.split(oldStr).join(String(input['new_string'])));
      return `edited ${path.relative(root, abs)} (${count} replacement${count > 1 ? 's' : ''})`;
    },
  },
  Glob: {
    description: 'List workspace files matching a glob such as src/**/*.js.',
    parameters: obj({ pattern: str('Glob relative to the workspace root'), path: str('Directory to search in, default the workspace root') }, ['pattern']),
    run: async (input, root) => {
      const base = input['path'] ? resolveIn(root, input['path']) : root;
      if (!existsSync(base)) return 'no matches';
      const re = globToRegExp(String(input['pattern']));
      const prefix = path.relative(root, base).split(path.sep).join('/');
      const hits = walk(base, root).filter((f) => re.test(f) || re.test(prefix ? f.slice(prefix.length + 1) : f));
      if (hits.length === 0) return 'no matches';
      return hits.length > 500 ? `${hits.slice(0, 500).join('\n')}\n[showing 500 of ${hits.length} matches]` : hits.join('\n');
    },
  },
  Grep: {
    description: 'Search workspace files for a JavaScript regular expression. Returns file:line: text.',
    parameters: obj({ pattern: str('Regular expression'), path: str('File or directory to search, default the workspace root'), glob: str('Only search files matching this glob') }, ['pattern']),
    run: async (input, root) => {
      const base = input['path'] ? resolveIn(root, input['path']) : root;
      if (!existsSync(base)) return 'no matches';
      const re = new RegExp(String(input['pattern']), 'i');
      const only = input['glob'] ? globToRegExp(String(input['glob'])) : null;
      const files = statSync(base).isFile() ? [path.relative(root, base)] : walk(base, root);
      const hits: string[] = [];
      let total = 0;
      for (const f of files) {
        if (only && !only.test(f) && !only.test(path.basename(f))) continue;
        const abs = path.join(root, f);
        if (statSync(abs).size > 1_000_000) continue;
        readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
          if (!re.test(line)) return;
          total += 1;
          if (hits.length < 200) hits.push(`${f}:${i + 1}: ${line.slice(0, 300)}`);
        });
      }
      if (total === 0) return 'no matches';
      return total > hits.length ? `${hits.join('\n')}\n[showing 200 of ${total} matching lines]` : hits.join('\n');
    },
  },
  Bash: {
    description: 'Run a shell command in the workspace. No network. Writes are limited to the workspace.',
    parameters: obj({ command: str('The command to run'), timeout: { type: 'integer', description: 'Seconds, default 120' } }, ['command']),
    run: async (input, root) => {
      const seconds = Math.min(600, Math.max(1, Number(input['timeout'] ?? 120)));
      const res = await runShell(String(input['command'] ?? ''), root, seconds * 1000);
      return capped(`exit code ${res.exitCode}\n${res.output}`, 'output');
    },
  },
};
