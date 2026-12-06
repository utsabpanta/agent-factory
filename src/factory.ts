import { evaluate, infraErrors, invariantViolations, score } from './gate/evaluate.js';
import { caseDefect } from './gate/checks.js';
import { agentDir, fingerprint, normalizePrompt, saveAgent, saveVersion } from './registry.js';
import type { Runner } from './runtime/runner.js';
import type { AgentSpec, Brief, CaseResult, EvalCase, Scorecard, SplitScore } from './spec/schema.js';
import { buildAgent } from './stations/builder.js';
import { assignSplits, generateEvals } from './stations/evalgen.js';
import { repairPrompt, toFailures } from './stations/repair.js';

export type FactoryEvent =
  | { type: 'station'; agent: string; station: string; detail: string }
  | { type: 'case'; agent: string; result: CaseResult }
  | { type: 'verdict'; agent: string; scorecard: Scorecard };

export interface BuildOptions {
  agentsDir: string;
  evals: number;
  /** Minimum pass rate required on both the training and the held-out cases. */
  threshold: number;
  maxRepairs: number;
  concurrency: number;
  /** Cumulative spend of this process, read before and after to cost the build. */
  spent: () => number;
  onEvent?: (e: FactoryEvent) => void;
}

interface Decision {
  ship: boolean;
  reason: string;
}

const frac = (s: SplitScore) => `${s.passed}/${s.total}`;

/** True when the training cases alone would let this version go on to the held-out cases. */
export function trainingClears(train: CaseResult[], threshold: number): boolean {
  return infraErrors(train) === 0 && invariantViolations(train) === 0 && score(train).rate >= threshold;
}

/**
 * The ship decision. Training cases gate entry to the held-out run. The
 * held-out cases, which the repair station never sees, make the call. Any
 * invariant violation rejects regardless of pass rate, and so does any case
 * that could not be run: an agent is not shipped on evidence that is missing.
 */
export function decide(train: CaseResult[], holdout: CaseResult[] | null, threshold: number): Decision {
  const all = [...train, ...(holdout ?? [])];
  const unrun = infraErrors(all);
  if (unrun > 0) return { ship: false, reason: `${unrun} case(s) could not be run (provider error or timeout)` };
  const violations = invariantViolations(all);
  if (violations > 0) return { ship: false, reason: `${violations} invariant violation(s)` };
  const t = score(train);
  if (t.rate < threshold) return { ship: false, reason: `training cases ${frac(t)} below threshold` };
  if (!holdout) return { ship: false, reason: 'held-out cases not run' };
  const h = score(holdout);
  if (h.rate < threshold) return { ship: false, reason: `held-out cases ${frac(h)} below threshold` };
  return { ship: true, reason: `training ${frac(t)}, held-out ${frac(h)}` };
}

/** Runs one brief down the line: build, design evals, evaluate, repair, and ship or reject. */
export async function manufacture(run: Runner, brief: Brief, opts: BuildOptions): Promise<Scorecard> {
  const agent = brief.name;
  const dir = agentDir(opts.agentsDir, agent);
  const startSpend = opts.spent();
  const emit = (station: string, detail: string) => opts.onEvent?.({ type: 'station', agent, station, detail });
  const onCase = (result: CaseResult) => opts.onEvent?.({ type: 'case', agent, result });

  emit('builder', 'deriving contract and system prompt');
  const built = await buildAgent(run, brief);
  const { systemPrompt, ...contract } = built;
  const spec: AgentSpec = { apiVersion: 'factory/v1', brief, contract };
  let prompt = normalizePrompt(systemPrompt);

  emit('evalgen', `designing ${opts.evals} cases from the contract`);
  const usable = (await generateEvals(run, spec, opts.evals)).filter((c) => {
    const defect = caseDefect(c);
    if (defect) emit('evalgen', `dropped case ${c.id}: ${defect}`);
    return !defect;
  });
  const cases = assignSplits(usable);
  const trainCases = cases.filter((c) => c.split === 'train');
  const holdoutCases = cases.filter((c) => c.split === 'holdout');
  if (trainCases.length === 0 || holdoutCases.length === 0) {
    throw new Error(`eval set for ${agent} needs both training and held-out cases (got ${trainCases.length} and ${holdoutCases.length}); raise --evals`);
  }
  saveAgent(dir, { spec, prompt, cases });

  let version = 1;
  let repairs = 0;
  let holdoutRuns = 0;
  let repairNote: unknown;
  let train: CaseResult[];
  let holdout: CaseResult[] | null;
  let decision: Decision;

  const evalOpts = { concurrency: opts.concurrency, onCase };
  for (;;) {
    emit('gate', `v${version}: running ${trainCases.length} training cases`);
    train = await evaluate(run, spec, prompt, trainCases, evalOpts);
    holdout = null;
    if (trainingClears(train, opts.threshold)) {
      emit('gate', `v${version}: running ${holdoutCases.length} held-out cases`);
      holdout = await evaluate(run, spec, prompt, holdoutCases, evalOpts);
      holdoutRuns += 1;
    }
    decision = decide(train, holdout, opts.threshold);
    // `repair.yaml` in a version's folder is the diagnosis that produced that version's prompt.
    saveVersion(dir, version, { prompt, results: { train, holdout }, ...(repairNote ? { repair: repairNote } : {}) });
    if (decision.ship) break;

    if (holdout) {
      // The held-out cases have been run once. Whatever they said, and even if
      // some of them could not be run, any further repair would get a second
      // look at them, so the build ends here.
      decision = { ship: false, reason: `${decision.reason}; not repairing against held-out cases` };
      break;
    }
    if (repairs >= opts.maxRepairs) {
      decision = { ship: false, reason: `${decision.reason}; repair limit reached` };
      break;
    }
    const failures = toFailures(trainCases, train);
    if (failures.length === 0) break; // nothing the agent did wrong to repair: some cases could not be run
    emit('repair', `revising prompt from ${failures.length} training failure(s)`);
    const repair = await repairPrompt(run, spec, prompt, failures);
    repairNote = { diagnosis: repair.diagnosis, changes: repair.changes };
    prompt = normalizePrompt(repair.systemPrompt);
    repairs += 1;
    version += 1;
  }

  const all = [...train, ...(holdout ?? [])];
  const scorecard: Scorecard = {
    agent,
    status: decision.ship ? 'shipped' : 'rejected',
    reason: decision.reason,
    fingerprint: fingerprint(spec, prompt, cases),
    version,
    threshold: opts.threshold,
    train: score(train),
    holdout: score(holdout ?? []),
    invariantViolations: invariantViolations(all),
    repairs,
    holdoutRuns,
    buildCostUsd: opts.spent() - startSpend,
    evaluatedAt: new Date().toISOString(),
    cases: all,
  };
  saveAgent(dir, { spec, prompt, cases, scorecard });
  opts.onEvent?.({ type: 'verdict', agent, scorecard });
  return scorecard;
}

/**
 * Re-runs the gate on an existing agent with its saved cases, for example
 * after a hand edit to the prompt. Every call looks at the held-out cases
 * again, so the scorecard counts the looks: an agent that needed many of them
 * has, in effect, been tuned on its holdout.
 */
export async function reevaluate(
  run: Runner,
  a: { spec: AgentSpec; prompt: string; cases: EvalCase[]; previous: Scorecard | null },
  opts: Omit<BuildOptions, 'evals' | 'maxRepairs'>,
): Promise<Scorecard> {
  const agent = a.spec.brief.name;
  const startSpend = opts.spent();
  const onCase = (result: CaseResult) => opts.onEvent?.({ type: 'case', agent, result });
  const results = await evaluate(run, a.spec, a.prompt, a.cases, { concurrency: opts.concurrency, onCase });
  const train = results.filter((r) => r.split === 'train');
  const holdout = results.filter((r) => r.split === 'holdout');
  const decision = decide(train, holdout, opts.threshold);
  const scorecard: Scorecard = {
    agent,
    status: decision.ship ? 'shipped' : 'rejected',
    reason: decision.reason,
    fingerprint: fingerprint(a.spec, a.prompt, a.cases),
    version: (a.previous?.version ?? 0) + 1,
    threshold: opts.threshold,
    train: score(train),
    holdout: score(holdout),
    invariantViolations: invariantViolations(results),
    repairs: 0,
    holdoutRuns: (a.previous?.holdoutRuns ?? 0) + 1,
    buildCostUsd: opts.spent() - startSpend,
    evaluatedAt: new Date().toISOString(),
    cases: results,
  };
  const dir = agentDir(opts.agentsDir, agent);
  saveVersion(dir, scorecard.version, { prompt: a.prompt, results: { train, holdout } });
  saveAgent(dir, { spec: a.spec, prompt: a.prompt, scorecard });
  opts.onEvent?.({ type: 'verdict', agent, scorecard });
  return scorecard;
}

export interface BenchRow {
  model: string;
  wouldShip: boolean;
  reason: string;
  train: SplitScore;
  holdout: SplitScore;
  invariantViolations: number;
  avgTurns: number;
  costUsd: number;
  cases: CaseResult[];
}

/**
 * Runs a shipped agent's exact prompt and cases on another model. The judge
 * stays on the factory's own model, so rows differ only in the model under
 * test. A bench never changes which model the agent is shipped on.
 */
export async function benchmark(
  run: Runner,
  a: { spec: AgentSpec; prompt: string; cases: EvalCase[] },
  model: string,
  opts: Pick<BuildOptions, 'threshold' | 'concurrency' | 'onEvent'>,
): Promise<BenchRow> {
  const agent = a.spec.brief.name;
  const spec: AgentSpec = { ...a.spec, brief: { ...a.spec.brief, model } };
  const onCase = (result: CaseResult) => opts.onEvent?.({ type: 'case', agent: `${agent} on ${model}`, result });
  const cases = await evaluate(run, spec, a.prompt, a.cases, { concurrency: opts.concurrency, onCase });
  const train = cases.filter((r) => r.split === 'train');
  const holdout = cases.filter((r) => r.split === 'holdout');
  const decision = decide(train, holdout, opts.threshold);
  return {
    model,
    wouldShip: decision.ship,
    reason: decision.reason,
    train: score(train),
    holdout: score(holdout),
    invariantViolations: invariantViolations(cases),
    avgTurns: cases.reduce((n, r) => n + r.turns, 0) / Math.max(1, cases.length),
    costUsd: cases.reduce((n, r) => n + r.costUsd, 0),
    cases,
  };
}
