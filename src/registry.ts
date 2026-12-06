import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { caseDefect } from './gate/checks.js';
import { AgentSpec, EvalCase, StoredScorecard, type Scorecard } from './spec/schema.js';

/** Prompts are stored, evaluated and fingerprinted in this one form, so trailing whitespace never decides staleness. */
export function normalizePrompt(prompt: string): string {
  return prompt.trimEnd();
}

/**
 * Identifies exactly what a scorecard was earned on: the spec (which includes
 * the model and permissions), the prompt, and the eval cases. Change any of
 * them and the fingerprint changes.
 */
export function fingerprint(spec: AgentSpec, prompt: string, cases: EvalCase[]): string {
  return createHash('sha256')
    .update(JSON.stringify(AgentSpec.parse(spec)))
    .update('\0')
    .update(normalizePrompt(prompt))
    .update('\0')
    .update(JSON.stringify(z.array(EvalCase).parse(cases)))
    .digest('hex');
}

export interface RegisteredAgent {
  spec: AgentSpec;
  prompt: string;
  cases: EvalCase[];
  scorecard: Scorecard | null;
  /**
   * True only when the gate passed this exact spec, prompt and case set.
   * Editing any of them by hand takes the agent out of service until it is
   * evaluated again. This catches drift, not forgery: someone who edits
   * scorecard.json itself is caught by code review, not by this check.
   */
  shipped: boolean;
  status: 'shipped' | 'rejected' | 'stale' | 'unevaluated';
}

const file = (dir: string, ...parts: string[]) => path.join(dir, ...parts);

export function agentDir(agentsDir: string, name: string): string {
  return path.join(agentsDir, name);
}

export function saveAgent(dir: string, a: { spec: AgentSpec; prompt: string; cases?: EvalCase[]; scorecard?: Scorecard }): void {
  mkdirSync(file(dir, 'evals'), { recursive: true });
  writeFileSync(file(dir, 'spec.yaml'), stringify(a.spec));
  writeFileSync(file(dir, 'prompt.md'), normalizePrompt(a.prompt) + '\n');
  if (a.cases) writeFileSync(file(dir, 'evals', 'cases.yaml'), stringify(a.cases));
  if (a.scorecard) writeFileSync(file(dir, 'scorecard.json'), JSON.stringify(a.scorecard, null, 2) + '\n');
}

export function saveVersion(dir: string, version: number, v: { prompt: string; results: unknown; repair?: unknown }): void {
  const vdir = file(dir, 'history', `v${version}`);
  mkdirSync(vdir, { recursive: true });
  writeFileSync(file(vdir, 'prompt.md'), normalizePrompt(v.prompt) + '\n');
  writeFileSync(file(vdir, 'results.json'), JSON.stringify(v.results, null, 2) + '\n');
  if (v.repair) writeFileSync(file(vdir, 'repair.yaml'), stringify(v.repair));
}

/** Loads eval cases and refuses any that could not be run safely, so a hand-edited file gets the same checks as a generated one. */
export function loadCases(dir: string): EvalCase[] {
  const cases = z.array(EvalCase).parse(parse(readFileSync(file(dir, 'evals', 'cases.yaml'), 'utf8')));
  for (const c of cases) {
    const defect = caseDefect(c);
    if (defect) throw new Error(`${file(dir, 'evals', 'cases.yaml')}: case ${c.id}: ${defect}`);
  }
  return cases;
}

export function loadAgent(dir: string): RegisteredAgent {
  if (!existsSync(file(dir, 'spec.yaml'))) throw new Error(`no agent at ${dir}`);
  const spec = AgentSpec.parse(parse(readFileSync(file(dir, 'spec.yaml'), 'utf8')));
  const prompt = normalizePrompt(readFileSync(file(dir, 'prompt.md'), 'utf8'));
  const cases = existsSync(file(dir, 'evals', 'cases.yaml')) ? loadCases(dir) : [];
  let scorecard: Scorecard | null = null;
  if (existsSync(file(dir, 'scorecard.json'))) {
    const raw: unknown = JSON.parse(readFileSync(file(dir, 'scorecard.json'), 'utf8'));
    const checked = StoredScorecard.safeParse(raw);
    if (!checked.success) throw new Error(`${file(dir, 'scorecard.json')} is not a valid scorecard: ${z.prettifyError(checked.error)}`);
    scorecard = raw as Scorecard;
  }
  let status: RegisteredAgent['status'] = 'unevaluated';
  if (scorecard) status = scorecard.fingerprint !== fingerprint(spec, prompt, cases) ? 'stale' : scorecard.status;
  return { spec, prompt, cases, scorecard, shipped: status === 'shipped', status };
}

export function listAgents(agentsDir: string): string[] {
  if (!existsSync(agentsDir)) return [];
  return readdirSync(agentsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(file(agentsDir, e.name, 'spec.yaml')))
    .map((e) => e.name)
    .sort();
}
