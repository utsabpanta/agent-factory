import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { RunRequest, RunResult, Runner } from './runner.js';

export interface LedgerEntry {
  ts: string;
  station: string;
  agent?: string;
  caseId?: string;
  model: string;
  ok: boolean;
  stop: string;
  costUsd: number;
  tokensIn?: number;
  tokensOut?: number;
  turns: number;
  durationMs: number;
}

export class BudgetExceeded extends Error {
  constructor(spent: number, cap: number) {
    super(`build budget exhausted: spent $${spent.toFixed(2)} of $${cap.toFixed(2)}`);
  }
}

/** Append-only record of every model call the factory makes. The numbers in a report come from here. */
export class Ledger {
  private sessionSpend = 0;

  constructor(
    private readonly file: string | null,
    private readonly capUsd: number = Infinity,
  ) {
    if (file) mkdirSync(path.dirname(file), { recursive: true });
  }

  get spent(): number {
    return this.sessionSpend;
  }

  assertBudget(): void {
    if (this.sessionSpend >= this.capUsd) throw new BudgetExceeded(this.sessionSpend, this.capUsd);
  }

  record(req: RunRequest, res: RunResult): void {
    this.sessionSpend += res.costUsd;
    const entry: LedgerEntry = {
      ts: new Date().toISOString(),
      station: req.station,
      ...(req.agent ? { agent: req.agent } : {}),
      ...(req.caseId ? { caseId: req.caseId } : {}),
      model: req.model,
      ok: res.ok,
      stop: res.stop,
      costUsd: res.costUsd,
      ...(res.tokens ? { tokensIn: res.tokens.input, tokensOut: res.tokens.output } : {}),
      turns: res.turns,
      durationMs: res.durationMs,
    };
    if (this.file) appendFileSync(this.file, JSON.stringify(entry) + '\n');
  }

  static read(file: string): LedgerEntry[] {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as LedgerEntry];
        } catch {
          return []; // a line torn by an interrupted write
        }
      });
  }
}

/** Wraps a runner so every call is budget-checked before and recorded after. */
export function metered(runner: Runner, ledger: Ledger): Runner {
  return async (req) => {
    ledger.assertBudget();
    const started = Date.now();
    let res: RunResult;
    try {
      res = await runner(req);
    } catch (err) {
      // A runner should return its failures, but a call that throws is still a call: record it.
      const error = err instanceof Error ? err.message : String(err);
      ledger.record(req, { ok: false, stop: 'exception', text: '', costUsd: 0, turns: 0, durationMs: Date.now() - started, toolCalls: [], denials: [], error });
      throw err;
    }
    ledger.record(req, res);
    return res;
  };
}

export function summarize(entries: LedgerEntry[]): Record<string, { calls: number; costUsd: number; minutes: number }> {
  const out: Record<string, { calls: number; costUsd: number; minutes: number }> = {};
  for (const e of entries) {
    const row = (out[e.station] ??= { calls: 0, costUsd: 0, minutes: 0 });
    row.calls += 1;
    row.costUsd += e.costUsd;
    row.minutes += e.durationMs / 60_000;
  }
  return out;
}
