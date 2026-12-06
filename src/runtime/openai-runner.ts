import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import type { ResolvedModel } from './providers.js';
import { makePolicy, sdkRunner, type RunRequest, type RunResult, type Runner, type ToolCall } from './runner.js';
import { loadProviders, resolveModel, type Provider } from './providers.js';
import { LOCAL_TOOLS } from './tools.js';

type Target = Extract<ResolvedModel, { kind: 'openai-compatible' }>;

interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
}
interface ChatResponse {
  choices: { message: { content: string | null; tool_calls?: ChatToolCall[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

const SUBMIT = 'submit_result';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function chat(target: Target, body: unknown, signal: AbortSignal): Promise<ChatResponse> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const text = await res.text();
      try {
        const parsed = JSON.parse(text) as ChatResponse;
        if (Array.isArray(parsed.choices) && parsed.choices[0]?.message) return parsed;
      } catch {
        // fall through to the error below
      }
      throw new Error(`${target.provider} returned something that is not a chat completion: ${text.slice(0, 200)}`);
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 3) throw new Error(`${target.provider} responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
    await sleep(2000 * attempt);
  }
}

/**
 * An agent loop over the OpenAI-compatible chat completions API, which is what
 * Ollama, vLLM, LM Studio, OpenRouter and most hosted open-model providers
 * speak. It runs the same brief under the same permission policy as the Claude
 * runner, so a scorecard means the same thing whichever model earned it.
 */
export function openAiRunner(target: Target): Runner {
  return async (req) => {
    const started = Date.now();
    const toolCalls: ToolCall[] = [];
    const denials: RunResult['denials'] = [];
    const tokens = { input: 0, output: 0 };
    let turns = 0;
    const cost = () => (target.price ? (tokens.input * target.price.input + tokens.output * target.price.output) / 1e6 : 0);
    const finish = (r: Pick<RunResult, 'ok' | 'stop' | 'text'> & Partial<RunResult>): RunResult => ({
      toolCalls, denials, tokens, turns, costUsd: cost(), durationMs: Date.now() - started, ...r,
    });

    const unsupported = req.tools.filter((t) => !LOCAL_TOOLS[t]);
    if (unsupported.length) {
      return finish({ ok: false, stop: 'exception', text: '', error: `${unsupported.join(', ')} not available on OpenAI-compatible providers` });
    }

    const tools = req.tools.map((name) => ({
      type: 'function' as const,
      function: { name, description: LOCAL_TOOLS[name]!.description, parameters: LOCAL_TOOLS[name]!.parameters },
    }));
    if (req.outputSchema) {
      tools.push({ type: 'function', function: { name: SUBMIT, description: 'Submit the final structured result. Call this exactly once, when finished.', parameters: req.outputSchema } });
    }
    const system = req.outputSchema
      ? `${req.systemPrompt}\n\nDeliver your final answer by calling the ${SUBMIT} tool. Do not put the answer in a plain message.`
      : req.systemPrompt;
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: req.prompt },
    ];

    const can = makePolicy(req, denials);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), req.timeoutMs ?? 15 * 60_000);
    let nudged = false;

    try {
      for (;;) {
        if (turns >= req.maxTurns) return finish({ ok: false, stop: 'error_max_turns', text: '', error: 'error_max_turns' });
        if (target.price && cost() >= req.maxUsd) return finish({ ok: false, stop: 'error_max_budget_usd', text: '', error: 'error_max_budget_usd' });

        const res = await chat(target, { model: target.model, messages, ...(tools.length ? { tools } : {}) }, abort.signal);
        turns += 1;
        tokens.input += res.usage?.prompt_tokens ?? 0;
        tokens.output += res.usage?.completion_tokens ?? 0;
        const msg = res.choices[0]!.message;
        const calls = msg.tool_calls ?? [];
        messages.push({ role: 'assistant', content: msg.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) });

        if (calls.length === 0) {
          if (!req.outputSchema) return finish({ ok: true, stop: 'success', text: msg.content ?? '' });
          if (nudged) return finish({ ok: false, stop: 'error_max_structured_output_retries', text: msg.content ?? '', error: `model did not call ${SUBMIT}` });
          nudged = true;
          messages.push({ role: 'user', content: `Call the ${SUBMIT} tool with your result.` });
          continue;
        }

        let submitted: unknown;
        for (const call of calls) {
          const name = call.function.name;
          let content: string;
          let input: Record<string, unknown> | null = null;
          try {
            input = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
          } catch {
            content = 'Error: tool arguments were not valid JSON';
          }
          if (input && name === SUBMIT && req.outputSchema) {
            submitted = input;
            content = 'received';
          } else if (input) {
            toolCalls.push({ name, input });
            const verdict = await (can as CanUseTool)(name, input, { signal: abort.signal } as Parameters<CanUseTool>[2]);
            if (!verdict || verdict.behavior !== 'allow') {
              content = `Denied: ${verdict && 'message' in verdict ? verdict.message : 'not permitted'}`;
            } else {
              try {
                content = await LOCAL_TOOLS[name]!.run(input, req.cwd);
              } catch (err) {
                content = `Error: ${err instanceof Error ? err.message : String(err)}`;
              }
            }
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content: content! });
        }
        if (submitted !== undefined) return finish({ ok: true, stop: 'success', text: msg.content ?? '', structured: submitted });
      }
    } catch (err) {
      const error = abort.signal.aborted ? 'timed out' : err instanceof Error ? err.message : String(err);
      return finish({ ok: false, stop: 'exception', text: '', error });
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Sends each request to the Claude Agent SDK or to an OpenAI-compatible provider, by its model reference. */
export function createRunner(providers: Record<string, Provider> = loadProviders()): Runner {
  return async (req: RunRequest) => {
    let target: ResolvedModel;
    try {
      target = resolveModel(req.model, providers);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return { ok: false, stop: 'exception', text: '', costUsd: 0, turns: 0, durationMs: 0, toolCalls: [], denials: [], error };
    }
    return target.kind === 'claude' ? sdkRunner(req) : openAiRunner(target)(req);
  };
}
