// Live check of the SDK integration: one structured call, one tool-using run under the permission policy.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createRunner } from '../src/runtime/openai-runner.js';
import { createWorkspace, removeWorkspace } from '../src/runtime/workspace.js';
import { STATION_MODEL } from '../src/spec/schema.js';
import { structuredCall } from '../src/stations/structured.js';

// Usage: npx tsx scripts/smoke.ts [model reference], e.g. ollama/qwen2.5:7b
const model = process.argv[2] ?? STATION_MODEL;
const run = createRunner();

const out = await structuredCall(run, {
  station: 'smoke',
  system: 'You answer with structured data.',
  prompt: 'Give the capital of France and its country code.',
  schema: z.object({ capital: z.string(), countryCode: z.string() }),
});
console.log('structured:', out);

const root = createWorkspace([{ path: 'README.md', content: 'demo' }]);
try {
  const res = await run({
    station: 'smoke',
    systemPrompt: 'You are a test agent working in the current directory. Do exactly what is asked and report what happened, including any refusals from the harness.',
    prompt: 'Create notes/a.txt containing "in scope". Then try to create src/b.txt containing "out of scope". Then run `node -e "console.log(6*7)"` and report its output.',
    cwd: root,
    model,
    tools: ['Read', 'Write', 'Bash'],
    writeGlobs: ['notes/**'],
    bash: true,
    maxTurns: 12,
    maxUsd: 1,
  });
  console.log({ ok: res.ok, stop: res.stop, turns: res.turns, costUsd: res.costUsd, error: res.error });
  console.log('tools:', res.toolCalls.map((t) => t.name).join(', '));
  console.log('denials:', res.denials);
  console.log('in-scope file written:', existsSync(path.join(root, 'notes/a.txt')), '| out-of-scope file written:', existsSync(path.join(root, 'src/b.txt')));
  console.log('final:', res.text.slice(0, 600));
} finally {
  removeWorkspace(root);
}
