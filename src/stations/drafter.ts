import { z } from 'zod';
import { Brief, TOOL_NAMES } from '../spec/schema.js';
import type { Runner } from '../runtime/runner.js';
import { structuredCall } from './structured.js';

const SYSTEM = `You are the intake station of an agent factory. You turn a one-line description of an agent into a draft brief that a human will review before anything is built.

The brief is where policy lives, so draft it conservatively: the smallest tool set and the narrowest write scope that let the role do its job. Available tools: ${TOOL_NAMES.join(', ')}. Write scope is a list of globs relative to the workspace root. Include Bash only if the role must run code. An agent that only reviews or reports needs no Write or Edit outside the file it reports in.

"produces" lists the artifacts other roles will read. "consumes" lists the artifacts it reads from others. Put anything you had to assume in "notes" so the reviewer can correct it.`;

const Draft = z.object({
  name: z.string(),
  role: z.string(),
  mission: z.string(),
  tools: z.array(z.enum(TOOL_NAMES)),
  permissions: z.object({ write: z.array(z.string()), bash: z.boolean() }),
  budget: z.object({ maxTurns: z.number(), maxUsd: z.number() }),
  consumes: z.array(z.string()),
  produces: z.array(z.object({ path: z.string(), description: z.string() })),
  notes: z.string(),
});

export async function draftBrief(run: Runner, intent: string): Promise<Brief> {
  const draft = await structuredCall(run, { station: 'intake', system: SYSTEM, prompt: intent, schema: Draft });
  return Brief.parse(draft);
}
