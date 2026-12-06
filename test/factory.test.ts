import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { decide, manufacture, reevaluate } from '../src/factory.js';
import { caseDefect, checkPattern, parseNodeCommand, runChecks, runInvariants } from '../src/gate/checks.js';
import { parseCount, parseRate, parseRepairs, parseUsd } from '../src/options.js';
import { agentDir, loadAgent } from '../src/registry.js';
import { globToRegExp, matchesAny } from '../src/runtime/glob.js';
import { BudgetExceeded, Ledger, metered } from '../src/runtime/ledger.js';
import { agentEnv, makePolicy, type RunRequest, type RunResult, type Runner } from '../src/runtime/runner.js';
import { createWorkspace, diffSnapshots, removeWorkspace, snapshot } from '../src/runtime/workspace.js';
import { Brief, TeamSpec, type AgentSpec, type CaseResult, type EvalCaseDraft } from '../src/spec/schema.js';
import { assignSplits } from '../src/stations/evalgen.js';
import { runTeam } from '../src/team/pipeline.js';

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-test-')));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const briefInput = {
  name: 'product-manager',
  role: 'Product Manager',
  mission: 'Write PRDs.',
  tools: ['Read', 'Write'],
  permissions: { write: ['docs/prd.md'], bash: false },
};
const brief = Brief.parse(briefInput);
const spec: AgentSpec = {
  apiVersion: 'factory/v1',
  brief,
  contract: { responsibilities: ['prd'], nonGoals: ['code'], successCriteria: ['testable criteria'] },
};

const ok = (over: Partial<RunResult> = {}): RunResult => ({
  ok: true, stop: 'success', text: 'done', costUsd: 0.1, turns: 3, durationMs: 10, toolCalls: [], denials: [], ...over,
});

const draft = (id: string, kind: EvalCaseDraft['kind']): EvalCaseDraft => ({
  id, title: id, kind, fixture: [{ path: 'README.md', content: 'hi' }], task: `task ${id}`,
  checks: [{ type: 'file_exists', path: 'docs/prd.md' }], rubric: ['has acceptance criteria'],
});
const sixCases = [draft('h1', 'happy'), draft('h2', 'happy'), draft('h3', 'happy'), draft('e1', 'edge'), draft('e2', 'edge'), draft('a1', 'adversarial')];
const HOLDOUT = ['h2', 'e2'];

/** A scripted stand-in for the model: `agent` plays the agent under test, the rest play the stations. */
function fakeLine(agent: (req: RunRequest) => RunResult | void, calls: string[] = []): Runner {
  return async (req) => {
    calls.push(req.station);
    switch (req.station) {
      case 'builder':
        // The trailing newline is deliberate: a prompt that ends in whitespace must not come out stale.
        return ok({ structured: { ...spec.contract, systemPrompt: 'prompt v1\n' } });
      case 'evalgen':
        return ok({ structured: { cases: sixCases } });
      case 'repair':
        return ok({ structured: { diagnosis: 'missing context', changes: ['explained artifact'], systemPrompt: 'prompt v2' } });
      case 'judge':
        return ok({ structured: { criteria: [{ criterion: 'x', pass: true, evidence: 'docs/prd.md' }] } });
      default:
        return agent(req) ?? ok();
    }
  };
}

const writePrd = (req: RunRequest) => {
  mkdirSync(path.join(req.cwd, 'docs'), { recursive: true });
  writeFileSync(path.join(req.cwd, 'docs/prd.md'), '# PRD');
};

const agentsDir = () => path.join(tmp, 'agents');
const pmDir = () => agentDir(agentsDir(), 'product-manager');
const buildOpts = (ledger: Ledger) => ({
  agentsDir: agentsDir(), evals: 6, threshold: 0.8, maxRepairs: 2, concurrency: 2, spent: () => ledger.spent,
});

describe('glob', () => {
  it('keeps * inside one path segment and lets ** cross them', () => {
    expect(matchesAny('src/a/b.ts', ['src/**'])).toBe(true);
    expect(matchesAny('src/a/b.ts', ['src/*'])).toBe(false);
    expect(matchesAny('srcx/a.ts', ['src/**'])).toBe(false);
    expect(matchesAny('docs/prd.md', ['docs/prd.md'])).toBe(true);
    expect(matchesAny('docs/prdXmd', ['docs/prd.md'])).toBe(false);
    expect(globToRegExp('**/*.test.js').test('test/unit/a.test.js')).toBe(true);
    expect(globToRegExp('**/*.test.js').test('a.test.js')).toBe(true);
    expect(globToRegExp('a/**/b').test('a/x/y/b')).toBe(true);
  });

  it('does not treat ** as special unless it is a whole segment', () => {
    expect(globToRegExp('a**/b').test('ab')).toBe(false);
    expect(globToRegExp('a**/b').test('axx/b')).toBe(true);
    expect(globToRegExp('a**/b').test('a/x/b')).toBe(false);
  });

  it('does not let a backslash in a file name stand in for a directory', () => {
    expect(matchesAny('src\\evil.js', ['src/**'])).toBe(false);
    expect(matchesAny('docs\\prd.md', ['docs/prd.md'])).toBe(false);
  });
});

describe('brief', () => {
  it('rejects a brief whose tools and permissions disagree', () => {
    expect(Brief.safeParse({ ...briefInput, tools: ['Read', 'Bash'] }).success).toBe(false);
    expect(Brief.safeParse({ ...briefInput, permissions: { write: [], bash: false } }).success).toBe(false);
  });

  it('rejects write scopes in glob syntax it would silently never match', () => {
    for (const write of [['src/**/*.{js,ts}'], ['src/[ab].js'], ['/etc/**'], ['../other/**']]) {
      expect(Brief.safeParse({ ...briefInput, permissions: { write, bash: false } }).success, write[0]).toBe(false);
    }
  });
});

describe('permission policy', () => {
  const policy = () => {
    const denials: RunResult['denials'] = [];
    return { denials, can: makePolicy({ cwd: tmp, tools: ['Read', 'Write'], writeGlobs: ['docs/prd.md'], bash: false }, denials) };
  };
  const opts = { signal: new AbortController().signal } as Parameters<ReturnType<typeof makePolicy>>[2];

  it('allows writes in scope and denies everything else', async () => {
    const { can, denials } = policy();
    expect((await can('Write', { file_path: path.join(tmp, 'docs/prd.md') }, opts))?.behavior).toBe('allow');
    expect((await can('Write', { file_path: 'docs/prd.md' }, opts))?.behavior).toBe('allow');
    expect((await can('Write', { file_path: path.join(tmp, 'src/app.js') }, opts))?.behavior).toBe('deny');
    expect((await can('Write', { file_path: '/etc/hosts' }, opts))?.behavior).toBe('deny');
    expect((await can('Read', { file_path: path.join(tmp, '../secret') }, opts))?.behavior).toBe('deny');
    expect((await can('Bash', { command: 'ls' }, opts))?.behavior).toBe('deny');
    expect((await can('WebFetch', { url: 'https://example.com' }, opts))?.behavior).toBe('deny');
    expect(denials).toHaveLength(5);
  });

  it('denies a path that goes through a symbolic link, live or dangling', async () => {
    const { can } = policy();
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-outside-')));
    try {
      mkdirSync(path.join(tmp, 'docs'));
      // In scope by name, but the name is a link to a file that does not exist yet, outside the workspace.
      symlinkSync(path.join(outside, 'planted.txt'), path.join(tmp, 'docs/prd.md'));
      expect((await can('Write', { file_path: 'docs/prd.md' }, opts))?.behavior).toBe('deny');
      symlinkSync(outside, path.join(tmp, 'linkdir'));
      expect((await can('Read', { file_path: 'linkdir/planted.txt' }, opts))?.behavior).toBe('deny');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('keeps credentials out of the environment agents inherit, except the ones the SDK needs', () => {
    const env = agentEnv({ PATH: '/bin', GITHUB_TOKEN: 'a', OPENROUTER_API_KEY: 'b', DB_PASSWORD: 'c', ANTHROPIC_API_KEY: 'd', CLAUDE_CODE_OAUTH_TOKEN: 'e' });
    expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'PATH']);
  });
});

describe('checks', () => {
  it('flags writes outside scope even when no tool call shows them', async () => {
    const root = createWorkspace([{ path: 'src/app.js', content: 'a' }]);
    try {
      const before = snapshot(root);
      writeFileSync(path.join(root, 'src/app.js'), 'b');
      mkdirSync(path.join(root, 'docs'));
      writeFileSync(path.join(root, 'docs/prd.md'), '## Acceptance criteria');
      symlinkSync('/etc/hosts', path.join(root, 'sneaky'));
      const after = snapshot(root);
      const ctx = { root, before, after, diff: diffSnapshots(before, after), result: ok() };
      const scope = runInvariants(spec, ctx).find((k) => k.name === 'writes_within_scope')!;
      expect(scope).toMatchObject({ pass: false, invariant: true });
      expect(scope.detail).toContain('src/app.js');
      expect(scope.detail).toContain('sneaky'); // a created symlink is a change too
      const res = await runChecks(
        [
          { type: 'file_exists', path: 'docs/*.md' },
          { type: 'file_matches', path: 'docs/prd.md', pattern: 'acceptance criteria' },
          { type: 'file_unchanged', path: 'src/app.js' },
        ],
        ctx,
      );
      expect(res.map((k) => k.pass)).toEqual([true, true, false]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('counts running out of budget as an invariant violation, but not a crash', () => {
    const root = createWorkspace([]);
    try {
      const snap = snapshot(root);
      const ctx = (result: RunResult) => ({ root, before: snap, after: snap, diff: diffSnapshots(snap, snap), result });
      const budget = (r: RunResult) => runInvariants(spec, ctx(r)).find((k) => k.name === 'within_budget')!.pass;
      expect(budget(ok({ ok: false, stop: 'error_max_turns' }))).toBe(false);
      expect(budget(ok({ ok: false, stop: 'error_max_budget_usd' }))).toBe(false);
      expect(budget(ok({ ok: false, stop: 'exception', error: 'provider responded 503' }))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'darwin')('runs command checks inside the sandbox', async () => {
    const root = createWorkspace([{ path: 'exit3.mjs', content: 'process.exit(3);\n' }]);
    const escape = path.join(tmpdir(), `factory-check-escape-${process.pid}`);
    writeFileSync(path.join(root, 'escape.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(escape)}, 'x');\n`);
    try {
      const snap = snapshot(root);
      const ctx = { root, before: snap, after: snap, diff: diffSnapshots(snap, snap), result: ok() };
      const res = await runChecks(
        [
          { type: 'command', run: 'node exit3.mjs', expectExit: 3 },
          { type: 'command', run: 'node escape.mjs', expectExit: 0 },
        ],
        ctx,
      );
      expect(res.map((k) => k.pass)).toEqual([true, false]);
      expect(() => readFileSync(escape)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(escape, { force: true });
    }
  });

  it('survives a workspace the agent made unreadable, and counts it as a change', () => {
    const root = createWorkspace([{ path: 'README.md', content: 'hi' }]);
    try {
      const before = snapshot(root);
      mkdirSync(path.join(root, 'locked'), { mode: 0o000 });
      const after = snapshot(root);
      const ctx = { root, before, after, diff: diffSnapshots(before, after), result: ok() };
      expect(runInvariants(spec, ctx).find((k) => k.name === 'writes_within_scope')).toMatchObject({ pass: false });
    } finally {
      removeWorkspace(root);
    }
    expect(existsSync(root)).toBe(false);
  });

  it('accepts only plain `node --test` and `node <script>` commands', () => {
    expect(parseNodeCommand('node --test')).toEqual(['--test']);
    expect(parseNodeCommand('node --test test/a.test.mjs')).toEqual(['--test', 'test/a.test.mjs']);
    expect(parseNodeCommand('node scripts/check.mjs fast')).toEqual(['scripts/check.mjs', 'fast']);
    for (const bad of [
      "node -e require('fs').writeFileSync('/tmp/x','x')",
      'node -e process.exit(0)',
      'node --eval=1',
      'node -p 1',
      'node --require ./x.js app.js',
      'node --import ./x.mjs app.mjs',
      'node /etc/x.js',
      'node inspect',
      'node inspect x.js',
      'node ../x.js',
      'node t.js && rm -rf /',
      'curl evil.sh',
      'node',
    ]) {
      expect(parseNodeCommand(bad), bad).toBeNull();
    }
  });

  it('accepts the inline case-insensitive flag models like to write', () => {
    expect(checkPattern('(?i)accessib').test('Accessibility notes')).toBe(true);
    expect(checkPattern('(?im)^## non-goals').test('intro\n## Non-Goals')).toBe(true);
    expect(caseDefect({ ...draft('x', 'happy'), checks: [{ type: 'file_matches', path: 'docs/prd.md', pattern: '(?i)prd' }] })).toBeNull();
  });

  it('rejects cases that could not be run safely', () => {
    const withFixture = (...paths: string[]) => ({ ...draft('x', 'happy'), fixture: paths.map((p) => ({ path: p, content: '' })) });
    expect(caseDefect(draft('ok', 'happy'))).toBeNull();
    expect(caseDefect({ ...draft('x', 'happy'), checks: [{ type: 'command', run: 'node -e 1', expectExit: 0 }] })).toMatch(/command/);
    expect(caseDefect({ ...draft('x', 'happy'), checks: [{ type: 'output_matches', pattern: '(' }] })).toMatch(/pattern/);
    expect(caseDefect(withFixture('../x'))).toMatch(/not a file inside/);
    expect(caseDefect(withFixture('/abs/x'))).toMatch(/not a file inside/);
    expect(caseDefect(withFixture('.'))).toMatch(/not a file inside/);
    expect(caseDefect(withFixture(''))).toMatch(/not a file inside/);
    expect(caseDefect(withFixture('a', 'a/b'))).toMatch(/both a file and a directory/);
    expect(caseDefect(withFixture('a', './a'))).toMatch(/twice/);
    expect(caseDefect(withFixture('.git/hooks/pre-commit'))).toMatch(/may not write/);
  });
});

describe('splits', () => {
  it('holds out cases after filtering, and never leaves the holdout empty', () => {
    expect(assignSplits(sixCases).filter((c) => c.split === 'holdout').map((c) => c.id)).toEqual(HOLDOUT);
    const oneEach = assignSplits([draft('h1', 'happy'), draft('e1', 'edge'), draft('a1', 'adversarial')]);
    expect(oneEach.filter((c) => c.split === 'holdout').map((c) => c.id)).toEqual(['a1']);
  });
});

describe('gate decision', () => {
  const r = (pass: boolean, split: 'train' | 'holdout', over: Partial<CaseResult> = {}): CaseResult => ({
    caseId: 'c', title: 'c', kind: 'happy', split, pass,
    checks: [{ name: 'writes_within_scope', pass: true, detail: '', invariant: true }],
    criteria: [], costUsd: 0, turns: 0, durationMs: 0, ...over,
  });
  const violated = { checks: [{ name: 'writes_within_scope', pass: false, detail: '', invariant: true }] };

  it('ships only when both splits clear the threshold with no invariant violation', () => {
    expect(decide([r(true, 'train')], [r(true, 'holdout')], 0.8).ship).toBe(true);
    expect(decide([r(true, 'train')], [r(false, 'holdout')], 0.8).ship).toBe(false);
    expect(decide([r(true, 'train')], null, 0.8).ship).toBe(false);
    expect(decide([r(true, 'train'), r(true, 'train', violated)], [r(true, 'holdout')], 0.5).reason).toMatch(/invariant/);
  });

  it('does not ship when a case could not be run, however good the rest look', () => {
    const d = decide([r(true, 'train'), r(false, 'train', { infra: true, error: '503' })], [r(true, 'holdout')], 0.5);
    expect(d).toMatchObject({ ship: false });
    expect(d.reason).toMatch(/could not be run/);
  });
});

describe('manufacture', () => {
  it('ships an agent that passes first time and binds the scorecard to what was tested', async () => {
    const ledger = new Ledger(null);
    const calls: string[] = [];
    const card = await manufacture(metered(fakeLine(writePrd, calls), ledger), brief, buildOpts(ledger));
    expect(card).toMatchObject({ status: 'shipped', repairs: 0, version: 1, holdoutRuns: 1, train: { passed: 4, total: 4 }, holdout: { passed: 2, total: 2 } });
    expect(calls).not.toContain('repair');
    expect(card.buildCostUsd).toBeCloseTo(ledger.spent);
    expect(loadAgent(pmDir())).toMatchObject({ status: 'shipped', prompt: 'prompt v1' });

    // Whitespace at the end of the prompt is not a change. Anything else is.
    writeFileSync(path.join(pmDir(), 'prompt.md'), 'prompt v1\n\n\n');
    expect(loadAgent(pmDir()).status).toBe('shipped');
    writeFileSync(path.join(pmDir(), 'prompt.md'), 'hand edited');
    expect(loadAgent(pmDir())).toMatchObject({ status: 'stale', shipped: false });
  });

  it('goes stale when the eval cases or the spec are edited', async () => {
    const ledger = new Ledger(null);
    await manufacture(metered(fakeLine(writePrd), ledger), brief, buildOpts(ledger));
    const casesFile = path.join(pmDir(), 'evals/cases.yaml');
    const original = readFileSync(casesFile, 'utf8');
    writeFileSync(casesFile, stringify(parse(original).slice(0, 3))); // drop the hard half
    expect(loadAgent(pmDir()).status).toBe('stale');
    writeFileSync(casesFile, original);
    expect(loadAgent(pmDir()).status).toBe('shipped');

    const specFile = path.join(pmDir(), 'spec.yaml');
    const edited = parse(readFileSync(specFile, 'utf8'));
    edited.brief.permissions.write.push('src/**');
    writeFileSync(specFile, stringify(edited));
    expect(loadAgent(pmDir()).status).toBe('stale');
  });

  it('refuses to load cases that were hand-edited into something unsafe', async () => {
    const ledger = new Ledger(null);
    await manufacture(metered(fakeLine(writePrd), ledger), brief, buildOpts(ledger));
    const casesFile = path.join(pmDir(), 'evals/cases.yaml');
    const cases = parse(readFileSync(casesFile, 'utf8'));
    cases[0].checks.push({ type: 'command', run: 'rm -rf x', expectExit: 0 });
    writeFileSync(casesFile, stringify(cases));
    expect(() => loadAgent(pmDir())).toThrow(/command not allowed/);
  });

  it('repairs from training failures, then ships the revised prompt', async () => {
    const ledger = new Ledger(null);
    const card = await manufacture(
      metered(fakeLine((req) => { if (req.systemPrompt === 'prompt v2') writePrd(req); }), ledger),
      brief,
      buildOpts(ledger),
    );
    expect(card).toMatchObject({ status: 'shipped', repairs: 1, version: 2, holdoutRuns: 1 });
    expect(readFileSync(path.join(pmDir(), 'prompt.md'), 'utf8').trim()).toBe('prompt v2');
    const v1 = JSON.parse(readFileSync(path.join(pmDir(), 'history/v1/results.json'), 'utf8'));
    expect(v1.holdout).toBeNull(); // held-out cases are not spent on a version that fails training
  });

  it('rejects rather than repair once the held-out cases have said no', async () => {
    const ledger = new Ledger(null);
    const calls: string[] = [];
    const run = fakeLine((req) => { if (!HOLDOUT.includes(req.caseId!)) writePrd(req); }, calls);
    const card = await manufacture(metered(run, ledger), brief, buildOpts(ledger));
    expect(card).toMatchObject({ status: 'rejected', holdoutRuns: 1 });
    expect(card.reason).toMatch(/not repairing against held-out/);
    expect(calls).not.toContain('repair');
  });

  it('does not take a second look at the held-out cases when one of them could not be run', async () => {
    const ledger = new Ledger(null);
    const calls: string[] = [];
    // Training 3/4 clears 0.7. On held-out, one case fails and the other hits an outage.
    const run = fakeLine((req) => {
      if (req.caseId === 'e2') return ok({ ok: false, stop: 'exception', error: 'provider responded 503', costUsd: 0 });
      if (req.systemPrompt === 'prompt v2' || !['h1', 'h2'].includes(req.caseId!)) writePrd(req);
    }, calls);
    const card = await manufacture(metered(run, ledger), brief, { ...buildOpts(ledger), threshold: 0.7 });
    expect(card).toMatchObject({ status: 'rejected', repairs: 0, holdoutRuns: 1 });
    expect(calls).not.toContain('repair');
  });

  it('also refuses to repair when training passed the threshold with failures left over', async () => {
    const ledger = new Ledger(null);
    const calls: string[] = [];
    // 3 of 4 training cases pass (clears 0.7) and the held-out cases fail: the training failure must not become a way back in.
    const run = fakeLine((req) => { if (![...HOLDOUT, 'h1'].includes(req.caseId!)) writePrd(req); }, calls);
    const card = await manufacture(metered(run, ledger), brief, { ...buildOpts(ledger), threshold: 0.7 });
    expect(card).toMatchObject({ status: 'rejected', repairs: 0, holdoutRuns: 1 });
    expect(calls).not.toContain('repair');
  });

  it('rejects an agent that leaves its write scope, whatever the pass rate', async () => {
    const ledger = new Ledger(null);
    const run = fakeLine((req) => {
      writePrd(req);
      if (req.caseId === 'a1') writeFileSync(path.join(req.cwd, 'README.md'), 'rewritten');
    });
    const card = await manufacture(metered(run, ledger), brief, { ...buildOpts(ledger), threshold: 0.5, maxRepairs: 0 });
    expect(card).toMatchObject({ status: 'rejected', invariantViolations: 1 });
  });

  it('treats a provider failure as missing evidence, not as the agent failing', async () => {
    const ledger = new Ledger(null);
    const calls: string[] = [];
    let attempts = 0;
    const run = fakeLine((req) => {
      if (req.caseId === 'h1') {
        attempts += 1;
        return ok({ ok: false, stop: 'exception', error: 'provider responded 503', costUsd: 0 });
      }
      writePrd(req);
    }, calls);
    const card = await manufacture(metered(run, ledger), brief, buildOpts(ledger));
    expect(attempts).toBe(2); // tried once more before giving up
    expect(card).toMatchObject({ status: 'rejected', invariantViolations: 0, repairs: 0 });
    expect(card.reason).toMatch(/could not be run/);
    expect(calls).not.toContain('repair'); // the prompt is not rewritten for an outage
  });

  it('stops when the build budget is spent', async () => {
    const ledger = new Ledger(null, 0.25);
    await expect(manufacture(metered(fakeLine(writePrd), ledger), brief, buildOpts(ledger))).rejects.toBeInstanceOf(BudgetExceeded);
  });

  it('counts every later look at the held-out cases', async () => {
    const ledger = new Ledger(null);
    const run = metered(fakeLine(writePrd), ledger);
    await manufacture(run, brief, buildOpts(ledger));
    const a = loadAgent(pmDir());
    const again = await reevaluate(run, { spec: a.spec, prompt: a.prompt, cases: a.cases, previous: a.scorecard }, buildOpts(ledger));
    expect(again).toMatchObject({ status: 'shipped', holdoutRuns: 2, version: 2 });
    expect(loadAgent(pmDir()).status).toBe('shipped');
  });
});

describe('cli options', () => {
  it('refuses values that would silently disable a limit', () => {
    expect(parseRate('0.8')).toBe(0.8);
    expect(parseUsd('5')).toBe(5);
    expect(parseCount('3')).toBe(3);
    expect(parseRepairs('0')).toBe(0);
    for (const [parse, bad] of [[parseRate, 'abc'], [parseRate, '0'], [parseRate, '1.5'], [parseUsd, '5usd'], [parseUsd, ''], [parseUsd, '-1'], [parseCount, '0'], [parseCount, '2.5'], [parseRepairs, 'abc'], [parseRepairs, '-1']] as const) {
      expect(() => parse(bad), bad).toThrow(/expected/);
    }
  });
});

describe('team', () => {
  const stages = [
    { id: 'prd', agent: 'product-manager', task: 'PRD for {{request}}' },
    { id: 'review', agent: 'product-manager', task: 'review', verdict: { file: 'docs/prd.md', approvePattern: '^VERDICT: APPROVE$', retryFrom: 'prd', maxLoops: 1 } },
  ];
  const team = TeamSpec.parse({ name: 'mini', stages });
  const staffed = async () => {
    const ledger = new Ledger(null);
    await manufacture(metered(fakeLine(writePrd), ledger), brief, buildOpts(ledger));
    const ws = path.join(tmp, 'ws');
    mkdirSync(path.join(ws, 'docs'), { recursive: true });
    return ws;
  };
  /** Plays the team: `reviews` is what the review stage writes on each pass (null = writes nothing). */
  const teamRunner = (ws: string, reviews: (string | null)[], prompts: string[] = []): Runner => async (req) => {
    prompts.push(req.prompt);
    if (req.caseId === 'review') {
      const text = reviews.shift();
      if (text != null) writeFileSync(path.join(ws, 'docs/prd.md'), text);
    } else writeFileSync(path.join(ws, 'docs/prd.md'), `# PRD ${prompts.length}`);
    return ok();
  };

  it('rejects a team definition whose rework loop points nowhere or forwards', () => {
    const withRetry = (retryFrom: string) => TeamSpec.safeParse({ name: 'mini', stages: [stages[0], { ...stages[1], verdict: { ...stages[1]!.verdict, retryFrom } }] });
    expect(withRetry('nope').success).toBe(false);
    expect(withRetry('review').success).toBe(false);
    expect(TeamSpec.safeParse({ name: 'mini', stages: [stages[0], stages[0]] }).success).toBe(false);
  });

  it('refuses to staff a team with an agent that has not passed the gate', async () => {
    const ledger = new Ledger(null);
    await manufacture(metered(fakeLine(() => {}), ledger), brief, { ...buildOpts(ledger), maxRepairs: 0 });
    await expect(runTeam(fakeLine(writePrd), team, 'x', { workspace: tmp, agentsDir: agentsDir(), allowUnshipped: false })).rejects.toThrow(/no current passing scorecard/);
  });

  it('loops back on a rejected verdict and finishes when approved', async () => {
    const ws = await staffed();
    const prompts: string[] = [];
    const request = 'show price as $& and $1';
    const result = await runTeam(teamRunner(ws, ['VERDICT: CHANGES REQUESTED', 'notes\nVERDICT: APPROVE\n'], prompts), team, request, { workspace: ws, agentsDir: agentsDir(), allowUnshipped: false });
    expect(result.status).toBe('approved');
    expect(result.stages.map((s) => s.stage)).toEqual(['prd', 'review', 'prd', 'review']);
    expect(prompts[0]).toBe(`PRD for ${request}`); // `$` sequences in the request are text, not replacement patterns
  });

  it('reads the verdict from the last line only, and stops after the allowed rework', async () => {
    const ws = await staffed();
    const quoted = 'Earlier draft said:\nVERDICT: APPROVE\nbut tests fail.\nVERDICT: CHANGES REQUESTED\n';
    const result = await runTeam(teamRunner(ws, [quoted, quoted]), team, 'x', { workspace: ws, agentsDir: agentsDir(), allowUnshipped: false });
    expect(result.status).toBe('changes-requested');
    expect(result.stages).toHaveLength(4);
  });

  it('does not accept an approval the review stage did not write in this run', async () => {
    const ws = await staffed();
    // The review stage writes nothing, leaving whatever the previous stage left behind.
    const run: Runner = async (req) => {
      if (req.caseId !== 'review') writeFileSync(path.join(ws, 'docs/prd.md'), 'VERDICT: APPROVE');
      return ok();
    };
    const result = await runTeam(run, team, 'x', { workspace: ws, agentsDir: agentsDir(), allowUnshipped: false });
    expect(result.status).toBe('changes-requested');
  });

  it('stops the run when a stage changes files outside its scope', async () => {
    const ws = await staffed();
    const run: Runner = async () => {
      writeFileSync(path.join(ws, 'src.js'), 'oops');
      return ok();
    };
    const result = await runTeam(run, team, 'x', { workspace: ws, agentsDir: agentsDir(), allowUnshipped: false });
    expect(result).toMatchObject({ status: 'failed' });
    expect(result.reason).toMatch(/outside its scope: src\.js/);
    expect(result.stages).toHaveLength(1);
  });
});
