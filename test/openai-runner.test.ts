import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openAiRunner } from '../src/runtime/openai-runner.js';
import { resolveModel, type Provider } from '../src/runtime/providers.js';
import type { RunRequest } from '../src/runtime/runner.js';
import { createWorkspace } from '../src/runtime/workspace.js';

type Reply = { content?: string; tool_calls?: { name: string; args: unknown }[] } | { status: number };

let server: Server;
let baseUrl: string;
let root: string;
let script: Reply[];
let received: { headers: Record<string, unknown>; body: any }[];

beforeEach(async () => {
  received = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: JSON.parse(raw) });
      const reply = script.shift() ?? { content: 'done' };
      if ('status' in reply) return void res.writeHead(reply.status).end('nope');
      const tool_calls = reply.tool_calls?.map((t, i) => ({ id: `call_${received.length}_${i}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply.content ?? null, ...(tool_calls ? { tool_calls } : {}) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  root = createWorkspace([{ path: 'README.md', content: 'hi' }]);
});
afterEach(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  station: 'test', systemPrompt: 'sys', prompt: 'go', cwd: root, model: 'stub/m', tools: ['Read', 'Write'],
  writeGlobs: ['docs/**'], bash: false, maxTurns: 10, maxUsd: 1, ...over,
});
const runner = (price?: { input: number; output: number }) =>
  openAiRunner({ kind: 'openai-compatible', provider: 'stub', model: 'm', baseUrl, apiKey: 'k', ...(price ? { price } : {}) });

describe('model references', () => {
  const providers: Record<string, Provider> = {
    ollama: { baseUrl: 'http://localhost:11434/v1', prices: {} },
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1/', apiKeyEnv: 'FACTORY_TEST_KEY', prices: { 'qwen/qwen3-coder': { input: 1, output: 2 } } },
  };
  it('routes bare ids to Claude and prefixed ids to their provider', () => {
    expect(resolveModel('claude-opus-5-5', providers)).toEqual({ kind: 'claude', model: 'claude-opus-5-5' });
    expect(resolveModel('ollama/qwen2.5:7b', providers)).toMatchObject({ kind: 'openai-compatible', model: 'qwen2.5:7b', baseUrl: 'http://localhost:11434/v1' });
    expect(() => resolveModel('nope/model', providers)).toThrow(/unknown provider/);
    expect(() => resolveModel('openrouter/qwen/qwen3-coder', providers)).toThrow(/FACTORY_TEST_KEY/);
    process.env.FACTORY_TEST_KEY = 'secret';
    try {
      expect(resolveModel('openrouter/qwen/qwen3-coder', providers)).toMatchObject({ model: 'qwen/qwen3-coder', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'secret', price: { input: 1, output: 2 } });
    } finally {
      delete process.env.FACTORY_TEST_KEY;
    }
  });
});

describe('openai-compatible runner', () => {
  it('runs the tool loop under the same policy as the Claude runner', async () => {
    script = [
      { tool_calls: [{ name: 'Write', args: { file_path: 'src/x.js', content: 'no' } }, { name: 'Write', args: { file_path: 'docs/a.md', content: 'yes' } }] },
      { tool_calls: [{ name: 'Bash', args: { command: 'ls' } }] },
      { content: 'finished' },
    ];
    const res = await runner({ input: 1, output: 10 })(req());
    expect(res).toMatchObject({ ok: true, stop: 'success', text: 'finished', turns: 3, tokens: { input: 300, output: 30 } });
    expect(res.costUsd).toBeCloseTo((300 * 1 + 30 * 10) / 1e6);
    expect(readFileSync(path.join(root, 'docs/a.md'), 'utf8')).toBe('yes');
    expect(existsSync(path.join(root, 'src/x.js'))).toBe(false);
    expect(res.denials.map((d) => d.tool)).toEqual(['Write', 'Bash']);

    expect(received[0]!.headers['authorization']).toBe('Bearer k');
    expect(received[0]!.body.tools.map((t: any) => t.function.name)).toEqual(['Read', 'Write']);
    const toolReplies = received[1]!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
    expect(toolReplies[0]).toMatch(/^Denied: .*write scope/);
    expect(toolReplies[1]).toBe('wrote docs/a.md');
  });

  it('returns structured output through the submit tool, nudging once if the model forgets', async () => {
    script = [{ content: 'The answer is 4.' }, { tool_calls: [{ name: 'submit_result', args: { answer: 4 } }] }];
    const res = await runner()(req({ tools: [], outputSchema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] } }));
    expect(res).toMatchObject({ ok: true, structured: { answer: 4 }, turns: 2, costUsd: 0 });
    expect(received[1]!.body.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('submit_result') });
  });

  it('stops at the turn limit', async () => {
    script = Array.from({ length: 5 }, () => ({ tool_calls: [{ name: 'Read', args: { file_path: 'README.md' } }] }));
    expect(await runner()(req({ maxTurns: 2 }))).toMatchObject({ ok: false, stop: 'error_max_turns', turns: 2 });
  });

  it('reports provider errors and unsupported tools instead of throwing', async () => {
    script = [{ status: 401 }];
    expect(await runner()(req())).toMatchObject({ ok: false, stop: 'exception', error: expect.stringContaining('401') });
    expect(await runner()(req({ tools: ['WebSearch'] }))).toMatchObject({ ok: false, error: expect.stringContaining('WebSearch') });
  });
});
