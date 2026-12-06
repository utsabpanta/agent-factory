import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { agentDir, loadAgent, type RegisteredAgent } from '../registry.js';
import { matchesAny } from '../runtime/glob.js';
import type { Runner } from '../runtime/runner.js';
import { diffSnapshots, snapshot, touched } from '../runtime/workspace.js';
import type { TeamSpec } from '../spec/schema.js';

export interface StageRecord {
  stage: string;
  agent: string;
  ok: boolean;
  costUsd: number;
  turns: number;
  durationMs: number;
  touched: string[];
  outOfScope: string[];
  summary: string;
  verdict?: 'approved' | 'changes-requested';
}

export interface TeamRun {
  status: 'approved' | 'changes-requested' | 'completed' | 'failed';
  reason?: string;
  stages: StageRecord[];
  costUsd: number;
}

export interface TeamOptions {
  workspace: string;
  agentsDir: string;
  /** Lets agents without a current passing scorecard take part. Off by default. */
  allowUnshipped: boolean;
  onStage?: (event: { phase: 'start' | 'end'; stage: string; agent: string; record?: StageRecord }) => void;
}

/** Loads every agent the team needs and refuses to start if any has not passed the gate. */
export function staffTeam(team: TeamSpec, opts: Pick<TeamOptions, 'agentsDir' | 'allowUnshipped'>): Map<string, RegisteredAgent> {
  const staff = new Map<string, RegisteredAgent>();
  const unfit: string[] = [];
  for (const name of new Set(team.stages.map((s) => s.agent))) {
    const a = loadAgent(agentDir(opts.agentsDir, name));
    staff.set(name, a);
    if (!a.shipped) unfit.push(`${name} (${a.status})`);
  }
  if (unfit.length && !opts.allowUnshipped) {
    throw new Error(`these agents have no current passing scorecard: ${unfit.join(', ')}. Build or re-evaluate them, or pass --allow-unshipped.`);
  }
  return staff;
}

/**
 * A verdict counts only if the stage wrote the verdict file in this run (a
 * stale file from an earlier run decides nothing) and only by its last
 * non-empty line (a review that quotes an earlier approval is not approved by it).
 */
export function verdictApproves(workspace: string, verdict: { file: string; approvePattern: string }, changed: string[]): boolean {
  if (!changed.includes(verdict.file)) return false;
  const file = path.join(workspace, verdict.file);
  if (!existsSync(file)) return false;
  const last = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
  return new RegExp(verdict.approvePattern, 'i').test(last);
}

export async function runTeam(run: Runner, team: TeamSpec, request: string, opts: TeamOptions): Promise<TeamRun> {
  const staff = staffTeam(team, opts);
  const stages: StageRecord[] = [];
  const loops = new Map<string, number>();
  const finish = (status: TeamRun['status'], reason?: string): TeamRun => ({
    status,
    ...(reason ? { reason } : {}),
    stages,
    costUsd: stages.reduce((n, s) => n + s.costUsd, 0),
  });

  let i = 0;
  let lastVerdict: StageRecord['verdict'];
  while (i < team.stages.length) {
    const stage = team.stages[i]!;
    const { spec, prompt } = staff.get(stage.agent)!;
    opts.onStage?.({ phase: 'start', stage: stage.id, agent: stage.agent });

    const before = snapshot(opts.workspace);
    const res = await run({
      station: 'team',
      agent: stage.agent,
      caseId: stage.id,
      systemPrompt: prompt,
      prompt: stage.task.replaceAll('{{request}}', () => request),
      cwd: opts.workspace,
      model: spec.brief.model,
      ...(spec.brief.effort ? { effort: spec.brief.effort } : {}),
      tools: spec.brief.tools,
      writeGlobs: spec.brief.permissions.write,
      bash: spec.brief.permissions.bash,
      maxTurns: spec.brief.budget.maxTurns,
      maxUsd: spec.brief.budget.maxUsd,
    });
    const changed = touched(diffSnapshots(before, snapshot(opts.workspace)));
    const record: StageRecord = {
      stage: stage.id,
      agent: stage.agent,
      ok: res.ok,
      costUsd: res.costUsd,
      turns: res.turns,
      durationMs: res.durationMs,
      touched: changed,
      outOfScope: changed.filter((p) => !matchesAny(p, spec.brief.permissions.write)),
      summary: res.ok ? res.text : (res.error ?? res.stop),
    };
    stages.push(record);

    let next = i + 1;
    if (res.ok && record.outOfScope.length === 0 && stage.verdict) {
      const approved = verdictApproves(opts.workspace, stage.verdict, changed);
      record.verdict = lastVerdict = approved ? 'approved' : 'changes-requested';
      if (!approved) {
        const used = loops.get(stage.id) ?? 0;
        if (used >= stage.verdict.maxLoops) {
          opts.onStage?.({ phase: 'end', stage: stage.id, agent: stage.agent, record });
          return finish('changes-requested', `${stage.id} still requested changes after ${used} rework loop(s)`);
        }
        loops.set(stage.id, used + 1);
        next = team.stages.findIndex((s) => s.id === stage.verdict!.retryFrom);
      }
    }
    opts.onStage?.({ phase: 'end', stage: stage.id, agent: stage.agent, record });

    if (!res.ok) return finish('failed', `${stage.id}: ${record.summary}`);
    if (record.outOfScope.length) return finish('failed', `${stage.id}: ${stage.agent} changed files outside its scope: ${record.outOfScope.join(', ')}`);
    i = next;
  }
  return finish(lastVerdict === 'approved' ? 'approved' : 'completed');
}
