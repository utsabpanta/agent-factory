import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { STATION_MODEL } from '../spec/schema.js';
import type { Runner } from '../runtime/runner.js';

export class StationError extends Error {}

/** JSON Schema for a zod type, without the `$schema` dialect marker, which the CLI's validator does not resolve. */
export function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

/** One tool-less model call that must return an object matching `schema`. */
export async function structuredCall<T extends z.ZodType>(
  run: Runner,
  args: {
    station: string;
    agent?: string;
    caseId?: string;
    system: string;
    prompt: string;
    schema: T;
    maxUsd?: number;
    /** Read-only inspection of an existing directory, for the judge. Defaults to an empty scratch directory and no tools. */
    inspect?: string;
  },
): Promise<z.infer<T>> {
  const scratch = args.inspect ? null : realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-station-')));
  const cwd = args.inspect ?? scratch!;
  try {
    const res = await run({
      station: args.station,
      ...(args.agent ? { agent: args.agent } : {}),
      ...(args.caseId ? { caseId: args.caseId } : {}),
      systemPrompt: args.system,
      prompt: args.prompt,
      cwd,
      model: STATION_MODEL,
      tools: args.inspect ? ['Read', 'Glob', 'Grep'] : [],
      writeGlobs: [],
      bash: false,
      maxTurns: args.inspect ? 30 : 6,
      maxUsd: args.maxUsd ?? 3,
      outputSchema: jsonSchema(args.schema),
    });
    if (!res.ok) throw new StationError(`${args.station} station failed: ${res.error ?? res.stop}`);
    const parsed = args.schema.safeParse(res.structured);
    if (!parsed.success) {
      throw new StationError(`${args.station} station returned an invalid object: ${z.prettifyError(parsed.error)}`);
    }
    return parsed.data;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
