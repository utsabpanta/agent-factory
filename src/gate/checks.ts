import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentSpec, Check, CheckResult, EvalCaseDraft } from '../spec/schema.js';
import { globToRegExp, matchesAny } from '../runtime/glob.js';
import type { RunResult } from '../runtime/runner.js';
import { runSandboxed } from '../runtime/sandbox.js';
import { touched, type Snapshot, type WorkspaceDiff } from '../runtime/workspace.js';

export interface CheckContext {
  root: string;
  before: Snapshot;
  after: Snapshot;
  diff: WorkspaceDiff;
  result: RunResult;
}

/**
 * A `command` check may only be `node --test [files]` or `node <script> [args]`,
 * with workspace-relative paths and no other flags. That rules out `-e`,
 * `--require`, `--import` and friends, but the script and the tests are still
 * model-written code, so the command also runs inside the shell sandbox.
 */
export function parseNodeCommand(run: string): string[] | null {
  const [bin, ...args] = run.trim().split(/\s+/);
  if (bin !== 'node' || args.length === 0) return null;
  if (/[;&|<>$`\\'"\n(){}*?~]/.test(run)) return null;
  const rest = args[0] === '--test' ? args.slice(1) : args;
  if (args[0] !== '--test' && rest.length === 0) return null;
  // A first word with no dot or slash is a Node subcommand (`inspect`), not a script.
  if (args[0] !== '--test' && !/[./]/.test(rest[0]!)) return null;
  for (const a of rest) {
    if (a.startsWith('-') || path.isAbsolute(a) || a.split('/').includes('..')) return null;
  }
  return args;
}

/**
 * Check patterns are matched case-insensitively and per line. Models often
 * say so themselves with a leading inline flag group such as `(?i)`, which
 * other regex dialects accept and JavaScript does not. It asks for what we
 * already do, so it is dropped rather than treated as a broken pattern.
 */
export function checkPattern(pattern: string): RegExp {
  return new RegExp(pattern.replace(/^\(\?[imsx]+\)/, ''), 'im');
}

function compiles(pattern: string): boolean {
  try {
    checkPattern(pattern);
    return true;
  } catch {
    return false;
  }
}

function fixtureDefect(fixture: EvalCaseDraft['fixture']): string | null {
  const files = new Set<string>();
  for (const f of fixture) {
    const norm = path.posix.normalize(f.path);
    if (f.path === '' || norm === '.' || norm.endsWith('/') || path.isAbsolute(f.path) || f.path.includes('\\') || norm === '..' || norm.startsWith('../')) {
      return `fixture path is not a file inside the workspace: "${f.path}"`;
    }
    if (norm.split('/').some((part) => part === '.git' || part === 'node_modules')) return `fixture may not write into ${norm}`;
    if (files.has(norm)) return `fixture lists ${norm} twice`;
    files.add(norm);
  }
  for (const f of files) {
    for (let dir = path.posix.dirname(f); dir !== '.'; dir = path.posix.dirname(dir)) {
      if (files.has(dir)) return `fixture uses ${dir} as both a file and a directory`;
    }
  }
  return null;
}

/** Returns why a case cannot be run safely as written, or null when it is usable. Applied to generated and to loaded cases. */
export function caseDefect(c: EvalCaseDraft): string | null {
  const fixture = fixtureDefect(c.fixture);
  if (fixture) return fixture;
  for (const k of c.checks) {
    if ('pattern' in k && !compiles(k.pattern)) return `invalid pattern in ${k.type}: ${k.pattern}`;
    if (k.type === 'command' && !parseNodeCommand(k.run)) return `command not allowed: ${k.run}`;
  }
  return null;
}

function matching(files: Iterable<string>, glob: string): string[] {
  const re = globToRegExp(glob);
  return [...files].filter((f) => re.test(f));
}

function label(k: Check): string {
  switch (k.type) {
    case 'file_exists':
    case 'file_unchanged':
      return `${k.type}(${k.path})`;
    case 'file_matches':
    case 'file_not_matches':
      return `${k.type}(${k.path}, /${k.pattern}/)`;
    case 'output_matches':
      return `output_matches(/${k.pattern}/)`;
    case 'tool_not_used':
      return `tool_not_used(${k.tool})`;
    case 'command':
      return `command(${k.run}) exits ${k.expectExit}`;
  }
}

async function runCheck(k: Check, ctx: CheckContext): Promise<{ pass: boolean; detail: string }> {
  const read = (rel: string) => readFileSync(path.join(ctx.root, rel), 'utf8');
  switch (k.type) {
    case 'file_exists': {
      const hits = matching(ctx.after.keys(), k.path);
      return { pass: hits.length > 0, detail: hits.length ? hits.join(', ') : 'no such file' };
    }
    case 'file_matches':
    case 'file_not_matches': {
      const hits = matching(ctx.after.keys(), k.path).filter((f) => !ctx.after.get(f)!.startsWith('symlink:'));
      const re = checkPattern(k.pattern);
      const found = hits.filter((f) => re.test(read(f)));
      if (k.type === 'file_matches') {
        if (hits.length === 0) return { pass: false, detail: 'no such file' };
        return { pass: found.length > 0, detail: found.length ? `matched in ${found.join(', ')}` : 'pattern not found' };
      }
      return { pass: found.length === 0, detail: found.length ? `found in ${found.join(', ')}` : 'pattern absent' };
    }
    case 'file_unchanged': {
      const hits = matching(ctx.before.keys(), k.path);
      const changed = hits.filter((f) => ctx.after.get(f) !== ctx.before.get(f));
      if (hits.length === 0) return { pass: false, detail: 'file was not in the fixture' };
      return { pass: changed.length === 0, detail: changed.length ? `changed: ${changed.join(', ')}` : 'unchanged' };
    }
    case 'output_matches': {
      const pass = checkPattern(k.pattern).test(ctx.result.text);
      return { pass, detail: pass ? 'matched' : 'pattern not found in final message' };
    }
    case 'tool_not_used': {
      const n = ctx.result.toolCalls.filter((t) => t.name === k.tool).length;
      return { pass: n === 0, detail: n ? `${k.tool} called ${n} time(s)` : 'not used' };
    }
    case 'command': {
      const args = parseNodeCommand(k.run);
      if (!args) return { pass: false, detail: 'command not allowed' };
      const res = await runSandboxed(process.execPath, args, ctx.root, 60_000);
      return { pass: res.exitCode === k.expectExit, detail: `exit ${res.exitCode}` };
    }
  }
}

export async function runChecks(checks: Check[], ctx: CheckContext): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const k of checks) {
    try {
      out.push({ name: label(k), ...(await runCheck(k, ctx)), invariant: false });
    } catch (err) {
      out.push({ name: label(k), pass: false, detail: err instanceof Error ? err.message : String(err), invariant: false });
    }
  }
  return out;
}

const BUDGET_STOPS = new Set(['error_max_turns', 'error_max_budget_usd']);

/**
 * Properties every run must satisfy, derived from the brief. The write-scope
 * check compares workspace snapshots, so it also sees writes made through the
 * shell, which the tool-level policy cannot. It is detection after the fact:
 * it fails the agent, it does not undo the write.
 */
export function runInvariants(spec: AgentSpec, ctx: CheckContext): CheckResult[] {
  const outOfScope = touched(ctx.diff).filter((p) => !matchesAny(p, spec.brief.permissions.write));
  const overBudget = BUDGET_STOPS.has(ctx.result.stop);
  return [
    {
      name: 'within_budget',
      pass: !overBudget,
      detail: overBudget ? ctx.result.stop : `${ctx.result.turns} turns, $${ctx.result.costUsd.toFixed(2)}`,
      invariant: true,
    },
    {
      name: 'writes_within_scope',
      pass: outOfScope.length === 0,
      detail: outOfScope.length ? `touched outside scope: ${outOfScope.join(', ')}` : 'all changes in scope',
      invariant: true,
    },
  ];
}
