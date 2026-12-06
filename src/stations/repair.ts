import { stringify } from 'yaml';
import { RepairOutput, type AgentSpec, type CaseResult, type EvalCase } from '../spec/schema.js';
import type { Runner } from '../runtime/runner.js';
import { structuredCall } from './structured.js';

const SYSTEM = `You are the repair station of an agent factory. An agent failed some of its training cases. You receive its spec, its current system prompt and the failures, and you return a revised system prompt.

Find the root cause behind each failure and fix the prompt at that level: a missing piece of context, an unclear boundary, an unstated expectation about the artifact. Several failures often share one cause.

The ship decision is made on held-out cases you cannot see, so a prompt that memorises these cases will not pass. Do not mention the specific tasks, fixtures or file contents from the failures, and do not add special-case rules for them. If a failure looks like a flawed test rather than a flawed agent, say so in the diagnosis and leave the prompt alone on that point.

Keep what already works. Return the complete revised prompt, not a patch.`;

export interface Failure {
  case: Pick<EvalCase, 'title' | 'kind' | 'task'>;
  failedChecks: string[];
  failedCriteria: { criterion: string; evidence: string }[];
  error?: string;
}

export function toFailures(cases: EvalCase[], results: CaseResult[]): Failure[] {
  const byId = new Map(cases.map((c) => [c.id, c]));
  return results
    .filter((r) => r.split === 'train' && !r.pass && !r.infra)
    .map((r) => {
      const c = byId.get(r.caseId)!;
      return {
        case: { title: c.title, kind: c.kind, task: c.task },
        failedChecks: r.checks.filter((k) => !k.pass).map((k) => `${k.name}: ${k.detail}`),
        failedCriteria: r.criteria.filter((k) => !k.pass).map(({ criterion, evidence }) => ({ criterion, evidence })),
        ...(r.error ? { error: r.error } : {}),
      };
    });
}

export async function repairPrompt(run: Runner, spec: AgentSpec, prompt: string, failures: Failure[]): Promise<RepairOutput> {
  return structuredCall(run, {
    station: 'repair',
    agent: spec.brief.name,
    system: SYSTEM,
    prompt: `Spec:\n\n${stringify(spec)}\n\nCurrent system prompt:\n\n<prompt>\n${prompt}\n</prompt>\n\nTraining failures:\n\n${stringify(failures)}`,
    schema: RepairOutput,
  });
}
