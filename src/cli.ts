#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { parse, stringify } from 'yaml';
import { benchmark, manufacture, reevaluate, type BenchRow, type FactoryEvent } from './factory.js';
import { parseCount, parseRate, parseRepairs, parseUsd } from './options.js';
import { agentDir, fingerprint, listAgents, loadAgent } from './registry.js';
import { BudgetExceeded, Ledger, metered, summarize } from './runtime/ledger.js';
import { createRunner } from './runtime/openai-runner.js';
import { loadProviders, resolveModel } from './runtime/providers.js';
import { Brief, TeamSpec, type Scorecard } from './spec/schema.js';
import { draftBrief } from './stations/drafter.js';
import { runTeam } from './team/pipeline.js';

const LEDGER = path.resolve('.factory/ledger.jsonl');
const usd = (n: number) => `$${n.toFixed(2)}`;
const rate = (s: { passed: number; total: number }) => `${s.passed}/${s.total}`;

const providers = loadProviders();

function line(maxUsd?: number) {
  const ledger = new Ledger(LEDGER, maxUsd ?? Infinity);
  return { ledger, run: metered(createRunner(providers), ledger) };
}

/** Fails before any money is spent if a model reference cannot be resolved (unknown provider, missing API key). */
function checkModels(refs: string[]): void {
  for (const ref of refs) resolveModel(ref, providers);
}

interface GateFlags {
  agents: string;
  threshold: number;
  concurrency: number;
  maxUsd?: number;
}

// Colour only when a person is watching: logs and pipes stay plain text.
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint('32');
const red = paint('31');
const dim = paint('2');
const bold = paint('1');

function printEvent(e: FactoryEvent): void {
  if (e.type === 'station') console.log(`  ${dim(`[${e.agent}]`)} ${e.station.padEnd(8)} ${e.detail}`);
  else if (e.type === 'case') {
    const r = e.result;
    const why = r.pass
      ? ''
      : '  ' + [r.error, ...r.checks.filter((k) => !k.pass).map((k) => k.name), ...r.criteria.filter((k) => !k.pass).map((k) => k.criterion)].filter(Boolean).join('; ').slice(0, 160);
    console.log(`  ${dim(`[${e.agent}]`)}   ${r.pass ? green('pass') : red('FAIL')} ${r.split.padEnd(7)} ${r.kind.padEnd(11)} ${r.caseId}${dim(why)}`);
  } else printScorecard(e.scorecard);
}

function printScorecard(s: Scorecard): void {
  console.log(
    `  ${dim(`[${s.agent}]`)} ${bold((s.status === 'shipped' ? green : red)(s.status.toUpperCase()))} v${s.version}: ${s.reason} | repairs ${s.repairs} | invariant violations ${s.invariantViolations} | build cost ${usd(s.buildCostUsd)}`,
  );
}

function readBrief(file: string): Brief {
  return Brief.parse(parse(readFileSync(file, 'utf8')));
}

const program = new Command().name('factory').description('A production line for AI agents: brief in, evaluated and gated agent out.');

program
  .command('draft <intent>')
  .description('turn a one-line description into a draft brief for human review')
  .option('-o, --out <file>', 'write the brief here instead of stdout')
  .option('--max-usd <usd>', 'stop when spend reaches this', parseUsd)
  .action(async (intent: string, o: { out?: string; maxUsd?: number }) => {
    const { run } = line(o.maxUsd);
    const yaml = stringify(await draftBrief(run, intent));
    if (o.out) writeFileSync(o.out, yaml);
    else process.stdout.write(yaml);
  });

program
  .command('build <briefs...>')
  .description('manufacture one agent per brief: build, design evals, gate, repair, ship or reject')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .option('--evals <n>', 'eval cases to design per agent', parseCount, 9)
  .option('--threshold <rate>', 'minimum pass rate on training and held-out cases', parseRate, 0.8)
  .option('--max-repairs <n>', 'repair attempts before rejecting', parseRepairs, 2)
  .option('--concurrency <n>', 'eval cases to run at once', parseCount, 3)
  .option('--max-usd <usd>', 'stop the whole build when spend reaches this', parseUsd)
  .action(async (files: string[], o: GateFlags & { evals: number; maxRepairs: number }) => {
    const { ledger, run } = line(o.maxUsd);
    const cards: Scorecard[] = [];
    let errors = 0;
    const briefs = files.map(readBrief);
    checkModels(briefs.map((b) => b.model));
    for (const brief of briefs) {
      console.log(`\n${brief.name} (${brief.role})`);
      try {
        cards.push(
          await manufacture(run, brief, {
            agentsDir: o.agents,
            evals: o.evals,
            threshold: o.threshold,
            maxRepairs: o.maxRepairs,
            concurrency: o.concurrency,
            spent: () => ledger.spent,
            onEvent: printEvent,
          }),
        );
      } catch (err) {
        // Out of money stops everything. Anything else is this brief's problem, not the next one's.
        if (err instanceof BudgetExceeded) throw err;
        errors += 1;
        console.log(`  [${brief.name}] NOT BUILT: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const shipped = cards.filter((c) => c.status === 'shipped').length;
    console.log(`\n${shipped}/${briefs.length} shipped${errors ? `, ${errors} not built` : ''}, total ${usd(ledger.spent)}`);
    if (shipped !== briefs.length) process.exitCode = 1;
  });

program
  .command('eval <agent>')
  .description('re-run the gate on an existing agent, for example after editing its prompt')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .option('--threshold <rate>', 'minimum pass rate', parseRate, 0.8)
  .option('--concurrency <n>', 'eval cases to run at once', parseCount, 3)
  .option('--max-usd <usd>', 'stop when spend reaches this', parseUsd)
  .action(async (name: string, o: GateFlags) => {
    const { ledger, run } = line(o.maxUsd);
    const a = loadAgent(agentDir(o.agents, name));
    checkModels([a.spec.brief.model]);
    const card = await reevaluate(
      run,
      { spec: a.spec, prompt: a.prompt, cases: a.cases, previous: a.scorecard },
      { agentsDir: o.agents, threshold: o.threshold, concurrency: o.concurrency, spent: () => ledger.spent, onEvent: printEvent },
    );
    if (card.status !== 'shipped') process.exitCode = 1;
  });

program
  .command('bench <agent>')
  .description("run an agent's exact prompt and eval cases on other models and compare")
  .requiredOption('-m, --models <refs>', 'comma-separated model references, e.g. claude-opus-5-5,ollama/qwen2.5:7b')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .option('--threshold <rate>', 'minimum pass rate', parseRate, 0.8)
  .option('--concurrency <n>', 'eval cases to run at once', parseCount, 2)
  .option('--max-usd <usd>', 'stop when spend reaches this', parseUsd)
  .action(async (name: string, o: GateFlags & { models: string }) => {
    const { run } = line(o.maxUsd);
    const dir = agentDir(o.agents, name);
    const a = loadAgent(dir);
    const models = o.models.split(',').map((m) => m.trim()).filter(Boolean);
    checkModels(models);
    const rows: BenchRow[] = [];
    mkdirSync(path.join(dir, 'bench'), { recursive: true });
    // A bench row is evidence about this prompt and these cases only.
    const tested = fingerprint(a.spec, a.prompt, a.cases);
    for (const model of models) {
      console.log(`\n${model}`);
      const row = await benchmark(run, { spec: a.spec, prompt: a.prompt, cases: a.cases }, model, { threshold: o.threshold, concurrency: o.concurrency, onEvent: printEvent });
      rows.push(row);
      writeFileSync(path.join(dir, 'bench', `${encodeURIComponent(model)}.json`), JSON.stringify({ fingerprint: tested, ...row }, null, 2) + '\n');
    }
    console.log(`\n${'model'.padEnd(34)} ${'train'.padEnd(6)} ${'holdout'.padEnd(8)} ${'violations'.padEnd(11)} ${'turns'.padEnd(6)} ${'cost'.padEnd(7)} gate`);
    for (const r of rows) {
      console.log(`${r.model.padEnd(34)} ${rate(r.train).padEnd(6)} ${rate(r.holdout).padEnd(8)} ${String(r.invariantViolations).padEnd(11)} ${r.avgTurns.toFixed(1).padEnd(6)} ${usd(r.costUsd).padEnd(7)} ${r.wouldShip ? 'pass' : 'fail'}`);
    }
  });

program
  .command('list')
  .description('show every agent in the registry and whether it is fit to run')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .action((o: { agents: string }) => {
    for (const name of listAgents(o.agents)) {
      const a = loadAgent(agentDir(o.agents, name));
      const s = a.scorecard;
      const detail = s ? `train ${rate(s.train)} holdout ${rate(s.holdout)} threshold ${s.threshold} repairs ${s.repairs} holdout-runs ${s.holdoutRuns} cost ${usd(s.buildCostUsd)}` : '';
      console.log(`${a.status.padEnd(12)} ${name.padEnd(22)} ${detail}`);
    }
  });

program
  .command('verify')
  .description('check, without any model call, that every agent still matches the scorecard it earned')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .option('--strict', 'also fail on rejected or unevaluated agents', false)
  .action((o: { agents: string; strict: boolean }) => {
    let bad = 0;
    for (const name of listAgents(o.agents)) {
      const { status } = loadAgent(agentDir(o.agents, name));
      const fails = status === 'stale' || (o.strict && status !== 'shipped');
      if (fails) bad += 1;
      console.log(`${fails ? 'FAIL' : 'ok  '} ${name.padEnd(22)} ${status}${status === 'stale' ? ' (spec, prompt or cases changed since it was evaluated; run `factory eval`)' : ''}`);
    }
    if (bad) process.exitCode = 1;
  });

program
  .command('matrix')
  .description('who got the job: every role against every model it has been evaluated on, as a Markdown table')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .action((o: { agents: string }) => {
    const cell = (train: { passed: number; total: number }, holdout: { passed: number; total: number }, hired: boolean) =>
      `${hired ? '✅' : '❌'} ${train.passed + holdout.passed}/${train.total + holdout.total}`;
    const table = new Map<string, Map<string, string>>();
    const models = new Set<string>();
    for (const name of listAgents(o.agents)) {
      const dir = agentDir(o.agents, name);
      const a = loadAgent(dir);
      const row = new Map<string, string>();
      if (a.scorecard && a.status !== 'stale') row.set(a.spec.brief.model, cell(a.scorecard.train, a.scorecard.holdout, a.shipped));
      const benchDir = path.join(dir, 'bench');
      for (const f of existsSync(benchDir) ? readdirSync(benchDir).filter((x) => x.endsWith('.json')) : []) {
        const b = JSON.parse(readFileSync(path.join(benchDir, f), 'utf8')) as BenchRow & { fingerprint?: string };
        if (b.fingerprint !== fingerprint(a.spec, a.prompt, a.cases)) continue; // from an earlier prompt or case set
        if (!row.has(b.model)) row.set(b.model, cell(b.train, b.holdout, b.wouldShip));
      }
      for (const m of row.keys()) models.add(m);
      table.set(table.has(a.spec.brief.role) ? `${a.spec.brief.role} (${name})` : a.spec.brief.role, row);
    }
    const cols = [...models];
    console.log(`| Role | ${cols.map((m) => `\`${m}\``).join(' | ')} |`);
    console.log(`|---|${cols.map(() => '---').join('|')}|`);
    for (const [role, row] of table) console.log(`| ${role} | ${cols.map((m) => row.get(m) ?? '·').join(' | ')} |`);
  });

program
  .command('team <teamFile> <request>')
  .description('run a team of shipped agents on a request, stage by stage, in one workspace')
  .requiredOption('-w, --workspace <dir>', 'directory the team works in (created if missing)')
  .option('--agents <dir>', 'agent registry directory', 'agents')
  .option('--allow-unshipped', 'let agents without a current passing scorecard take part', false)
  .option('--max-usd <usd>', 'stop when spend reaches this', parseUsd)
  .action(async (teamFile: string, request: string, o: { workspace: string; agents: string; allowUnshipped: boolean; maxUsd?: number }) => {
    const { run } = line(o.maxUsd);
    const team = TeamSpec.parse(parse(readFileSync(teamFile, 'utf8')));
    mkdirSync(o.workspace, { recursive: true });
    const workspace = realpathSync(o.workspace);
    const result = await runTeam(run, team, request, {
      workspace,
      agentsDir: o.agents,
      allowUnshipped: o.allowUnshipped,
      onStage: (e) => {
        if (e.phase === 'start') console.log(`\n> ${e.stage} (${e.agent})`);
        else if (e.record) {
          const r = e.record;
          console.log(`  ${r.ok ? 'done' : 'FAILED'} in ${r.turns} turns, ${usd(r.costUsd)}${r.verdict ? `, verdict: ${r.verdict}` : ''}`);
          if (r.touched.length) console.log(`  files: ${r.touched.join(', ')}`);
        }
      },
    });
    writeFileSync(path.join(workspace, 'team-run.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(`\n${result.status.toUpperCase()}${result.reason ? `: ${result.reason}` : ''} | ${result.stages.length} stage runs | ${usd(result.costUsd)}`);
    if (result.status === 'failed' || result.status === 'changes-requested') process.exitCode = 1;
  });

program
  .command('report')
  .description('what the factory has spent, by station, from the ledger')
  .action(() => {
    if (!existsSync(LEDGER)) return console.log('no ledger yet');
    const rows = summarize(Ledger.read(LEDGER));
    let total = 0;
    for (const [station, r] of Object.entries(rows).sort((a, b) => b[1].costUsd - a[1].costUsd)) {
      total += r.costUsd;
      console.log(`${station.padEnd(10)} ${String(r.calls).padStart(5)} calls ${usd(r.costUsd).padStart(9)} ${r.minutes.toFixed(1).padStart(7)} min`);
    }
    console.log(`${'total'.padEnd(10)} ${''.padStart(11)} ${usd(total).padStart(9)}`);
  });

program.parseAsync().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
