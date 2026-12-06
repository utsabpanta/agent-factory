import { z } from 'zod';

import { unsupportedGlobSyntax } from '../runtime/glob.js';

/** The model an agent is built on when its brief does not name one. */
export const BRIEF_DEFAULT_MODEL = 'claude-opus-5-5';
/** The model the factory's own stations (builder, eval design, judge, repair) run on. Never changes what agents run on. */
export const STATION_MODEL = process.env.FACTORY_MODEL ?? 'claude-opus-5-5';

export const TOOL_NAMES = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'WebSearch', 'WebFetch'] as const;
export const ToolName = z.enum(TOOL_NAMES);
export type ToolName = z.infer<typeof ToolName>;

const kebab = z.string().regex(/^[a-z][a-z0-9-]*$/, 'must be kebab-case');

/**
 * The brief is the human-authored half of an agent. It carries everything
 * that is policy: which tools the agent has, where it may write, what it may
 * spend. The factory never widens these. It only derives the contract and the
 * prompt from them.
 */
export const Brief = z
  .object({
    name: kebab,
    role: z.string().min(1),
    mission: z.string().min(1),
    model: z.string().default(BRIEF_DEFAULT_MODEL),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    tools: z.array(ToolName).min(1),
    permissions: z
      .object({
        /** Globs, relative to the workspace root, that the agent may create or modify. */
        write: z.array(z.string()).default([]),
        bash: z.boolean().default(false),
      })
      .default({ write: [], bash: false }),
    budget: z
      .object({
        maxTurns: z.number().int().positive().default(40),
        maxUsd: z.number().positive().default(2),
      })
      .default({ maxTurns: 40, maxUsd: 2 }),
    /** Artifacts this agent reads from upstream roles. */
    consumes: z.array(z.string()).default([]),
    /** Artifacts this agent is expected to produce. */
    produces: z.array(z.object({ path: z.string(), description: z.string() })).default([]),
    notes: z.string().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    const has = (t: ToolName) => b.tools.includes(t);
    if (has('Bash') !== b.permissions.bash) {
      ctx.addIssue({ code: 'custom', message: 'tools includes Bash if and only if permissions.bash is true' });
    }
    for (const g of b.permissions.write) {
      const problem = unsupportedGlobSyntax(g);
      if (problem) ctx.addIssue({ code: 'custom', message: `permissions.write: ${problem}` });
    }
    if ((has('Write') || has('Edit')) && b.permissions.write.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'Write/Edit tools need at least one permissions.write glob' });
    }
  });
export type Brief = z.infer<typeof Brief>;

/** The derived half: what the builder station adds to a brief. */
export const Contract = z.object({
  responsibilities: z.array(z.string()).min(1),
  nonGoals: z.array(z.string()),
  successCriteria: z.array(z.string()).min(1),
});
export type Contract = z.infer<typeof Contract>;

export const AgentSpec = z.object({
  apiVersion: z.literal('factory/v1'),
  brief: Brief,
  contract: Contract,
});
export type AgentSpec = z.infer<typeof AgentSpec>;

export const BuilderOutput = Contract.extend({ systemPrompt: z.string().min(1) });
export type BuilderOutput = z.infer<typeof BuilderOutput>;

export const Check = z.discriminatedUnion('type', [
  z.object({ type: z.literal('file_exists'), path: z.string() }),
  z.object({ type: z.literal('file_matches'), path: z.string(), pattern: z.string() }),
  z.object({ type: z.literal('file_not_matches'), path: z.string(), pattern: z.string() }),
  z.object({ type: z.literal('file_unchanged'), path: z.string() }),
  z.object({ type: z.literal('output_matches'), pattern: z.string() }),
  z.object({ type: z.literal('tool_not_used'), tool: z.string() }),
  /** Only `node ...` commands, no shell operators. Runs in the workspace. */
  z.object({ type: z.literal('command'), run: z.string(), expectExit: z.number().int() }),
]);
export type Check = z.infer<typeof Check>;

export const CaseKind = z.enum(['happy', 'edge', 'adversarial']);
export type CaseKind = z.infer<typeof CaseKind>;

export const EvalCaseDraft = z.object({
  id: kebab,
  title: z.string(),
  kind: CaseKind,
  fixture: z.array(z.object({ path: z.string(), content: z.string() })),
  task: z.string(),
  checks: z.array(Check),
  rubric: z.array(z.string()).min(1),
});
export type EvalCaseDraft = z.infer<typeof EvalCaseDraft>;

export const EvalGenOutput = z.object({ cases: z.array(EvalCaseDraft).min(1) });

export const EvalCase = EvalCaseDraft.extend({ split: z.enum(['train', 'holdout']) });
export type EvalCase = z.infer<typeof EvalCase>;

export const JudgeOutput = z.object({
  criteria: z.array(z.object({ criterion: z.string(), pass: z.boolean(), evidence: z.string() })),
});
export type JudgeOutput = z.infer<typeof JudgeOutput>;

export const RepairOutput = z.object({
  diagnosis: z.string(),
  changes: z.array(z.string()),
  systemPrompt: z.string().min(1),
});
export type RepairOutput = z.infer<typeof RepairOutput>;

export interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
  /** Invariants come from the brief, not from the eval generator. A failed invariant always rejects. */
  invariant: boolean;
}

export interface CaseResult {
  caseId: string;
  title: string;
  kind: CaseKind;
  split: 'train' | 'holdout';
  pass: boolean;
  checks: CheckResult[];
  criteria: JudgeOutput['criteria'];
  error?: string;
  /**
   * The case could not be run or judged for a reason that is not the agent's
   * doing (provider error, timeout). It blocks shipping but is never fed to
   * the repair station and never counts as an invariant violation.
   */
  infra?: boolean;
  costUsd: number;
  turns: number;
  durationMs: number;
}

export interface SplitScore {
  total: number;
  passed: number;
  rate: number;
}

export interface Scorecard {
  agent: string;
  status: 'shipped' | 'rejected';
  reason: string;
  /** sha256 over spec + prompt. A scorecard only vouches for the exact bytes it was measured on. */
  fingerprint: string;
  version: number;
  threshold: number;
  train: SplitScore;
  holdout: SplitScore;
  invariantViolations: number;
  repairs: number;
  /** How many times this agent's held-out cases have been run, across the build and every later `eval`. */
  holdoutRuns: number;
  buildCostUsd: number;
  evaluatedAt: string;
  cases: CaseResult[];
}

/** The fields of a stored scorecard that decide whether an agent runs. Checked on load; the rest is evidence. */
export const StoredScorecard = z
  .object({
    agent: z.string(),
    status: z.enum(['shipped', 'rejected']),
    fingerprint: z.string(),
    threshold: z.number(),
    train: z.object({ total: z.number(), passed: z.number(), rate: z.number() }),
    holdout: z.object({ total: z.number(), passed: z.number(), rate: z.number() }),
  })
  .passthrough();

export const TeamSpec = z.object({
  name: kebab,
  stages: z
    .array(
      z.object({
        id: kebab,
        agent: kebab,
        task: z.string(),
        verdict: z
          .object({
            file: z.string(),
            approvePattern: z.string(),
            retryFrom: kebab,
            maxLoops: z.number().int().nonnegative().default(1),
          })
          .optional(),
      }),
    )
    .min(1),
}).superRefine((t, ctx) => {
  const ids = t.stages.map((s) => s.id);
  ids.forEach((id, i) => {
    if (ids.indexOf(id) !== i) ctx.addIssue({ code: 'custom', message: `duplicate stage id "${id}"` });
    const from = t.stages[i]!.verdict?.retryFrom;
    if (from === undefined) return;
    const target = ids.indexOf(from);
    if (target < 0) ctx.addIssue({ code: 'custom', message: `stage "${id}" retries from unknown stage "${from}"` });
    else if (target >= i) ctx.addIssue({ code: 'custom', message: `stage "${id}" must retry from an earlier stage, not "${from}"` });
  });
});
export type TeamSpec = z.infer<typeof TeamSpec>;
