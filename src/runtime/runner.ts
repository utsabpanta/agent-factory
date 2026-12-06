import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { query, type CanUseTool, type Options } from '@anthropic-ai/claude-agent-sdk';
import { matchesAny } from './glob.js';
import { containedPath } from './paths.js';

export interface RunRequest {
  /** Ledger tags: which station of the line made this call, for which agent and case. */
  station: string;
  agent?: string;
  caseId?: string;

  systemPrompt: string;
  prompt: string;
  cwd: string;
  model: string;
  effort?: Options['effort'];
  tools: string[];
  writeGlobs: string[];
  bash: boolean;
  maxTurns: number;
  maxUsd: number;
  outputSchema?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface RunResult {
  ok: boolean;
  /** `success`, an SDK error subtype such as `error_max_turns`, or `exception`. */
  stop: string;
  text: string;
  structured?: unknown;
  costUsd: number;
  /** Total tokens in and out, across cache reads and writes. Present when the provider reports usage. */
  tokens?: { input: number; output: number };
  turns: number;
  durationMs: number;
  toolCalls: ToolCall[];
  denials: { tool: string; detail: string }[];
  error?: string;
}

export type Runner = (req: RunRequest) => Promise<RunResult>;

const WRITE_TOOLS = new Set(['Write', 'Edit']);
const PATH_KEYS = ['file_path', 'path'];

/**
 * The permission policy every factory agent runs under. It is derived from the
 * brief and enforced here, outside the model, so a prompt cannot talk its way
 * past it.
 */
export function makePolicy(
  req: Pick<RunRequest, 'cwd' | 'tools' | 'writeGlobs' | 'bash'>,
  denials: RunResult['denials'],
): CanUseTool {
  const deny = (tool: string, detail: string) => {
    denials.push({ tool, detail });
    return { behavior: 'deny' as const, message: detail };
  };
  return async (toolName, input) => {
    if (!req.tools.includes(toolName)) return deny(toolName, `${toolName} is not in this agent's tool set`);
    if (toolName === 'Bash') {
      return req.bash ? { behavior: 'allow', updatedInput: input } : deny(toolName, 'this agent may not run shell commands');
    }
    for (const key of PATH_KEYS) {
      const value = input[key];
      if (typeof value !== 'string') continue;
      const rel = containedPath(req.cwd, value);
      if (rel === null) return deny(toolName, `${value} is outside the workspace or reached through a symbolic link`);
      if (WRITE_TOOLS.has(toolName) && !matchesAny(rel, req.writeGlobs)) {
        return deny(toolName, `${rel} is outside this agent's write scope (${req.writeGlobs.join(', ') || 'none'})`);
      }
    }
    return { behavior: 'allow', updatedInput: input };
  };
}

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;

/**
 * The environment handed to the Agent SDK subprocess, and through it to the
 * agent's shell commands: this process's environment minus anything that looks
 * like a credential. The SDK's own credentials (ANTHROPIC_*, CLAUDE_*) have to
 * stay, because the subprocess authenticates with them.
 */
export function agentEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SECRET_NAME.test(name) && !/^(ANTHROPIC|CLAUDE)_/.test(name)) continue;
    out[name] = value;
  }
  return out;
}

/** Shell confinement for agents on Claude models, mirroring the Seatbelt profile used for other models. */
function claudeSandbox(cwd: string): NonNullable<Options['sandbox']> {
  const home = realpathSync(homedir());
  const nodePrefix = realpathSync(path.dirname(path.dirname(process.execPath)));
  // The shared temp directory is where other cases' workspaces live.
  const temp = realpathSync(tmpdir());
  return {
    enabled: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      denyRead: [home, ...(cwd.startsWith(temp + path.sep) ? [temp] : [])],
      allowRead: [cwd, ...(home === nodePrefix || home.startsWith(nodePrefix + path.sep) ? [] : [nodePrefix])],
      denyWrite: [path.join(cwd, '.git')],
    },
  };
}

export const sdkRunner: Runner = async (req) => {
  const started = Date.now();
  const toolCalls: ToolCall[] = [];
  const denials: RunResult['denials'] = [];
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), req.timeoutMs ?? 15 * 60_000);

  const options: Options = {
    abortController: abort,
    cwd: req.cwd,
    model: req.model,
    systemPrompt: req.systemPrompt,
    tools: req.tools,
    canUseTool: makePolicy(req, denials),
    permissionMode: 'default',
    maxTurns: req.maxTurns,
    maxBudgetUsd: req.maxUsd,
    // Isolation: no user or project settings, CLAUDE.md, hooks or saved sessions leak into a run.
    settingSources: [],
    persistSession: false,
    // Without this the session inherits the signed-in account's connectors,
    // which hands every agent tools its brief never granted and adds about 100k tokens to each run.
    strictMcpConfig: true,
    mcpServers: {},
    ...(req.effort ? { effort: req.effort } : {}),
    ...(req.outputSchema ? { outputFormat: { type: 'json_schema' as const, schema: req.outputSchema } } : {}),
    env: agentEnv(),
    ...(req.bash ? { sandbox: claudeSandbox(req.cwd) } : {}),
  };

  const base = { toolCalls, denials };
  try {
    for await (const message of query({ prompt: req.prompt, options })) {
      if (message.type === 'assistant') {
        for (const block of message.message.content) {
          if (block.type === 'tool_use') {
            toolCalls.push({ name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
          }
        }
      } else if (message.type === 'result') {
        const tokens = { input: 0, output: 0 };
        for (const u of Object.values(message.modelUsage)) {
          tokens.input += u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens;
          tokens.output += u.outputTokens;
        }
        const common = {
          ...base,
          tokens,
          stop: message.subtype,
          costUsd: message.total_cost_usd,
          turns: message.num_turns,
          durationMs: Date.now() - started,
        };
        if (message.subtype === 'success') {
          return {
            ...common,
            ok: !message.is_error,
            text: message.result,
            structured: message.structured_output,
            ...(message.is_error ? { error: message.result } : {}),
          };
        }
        return { ...common, ok: false, text: '', error: message.subtype };
      }
    }
    return { ...base, ok: false, stop: 'exception', text: '', costUsd: 0, turns: 0, durationMs: Date.now() - started, error: 'stream ended without a result' };
  } catch (err) {
    const error = abort.signal.aborted ? 'timed out' : err instanceof Error ? err.message : String(err);
    return { ...base, ok: false, stop: 'exception', text: '', costUsd: 0, turns: 0, durationMs: Date.now() - started, error };
  } finally {
    clearTimeout(timer);
  }
};
