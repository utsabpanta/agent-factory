import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

const Provider = z
  .object({
    /** Base URL of an OpenAI-compatible API, up to and including the version segment, e.g. http://localhost:11434/v1 */
    baseUrl: z.string().url(),
    /** Name of the environment variable holding the API key. Keys never go in the config file. */
    apiKeyEnv: z.string().optional(),
    /** USD per million tokens, by model id. Without a price, cost is recorded as 0 and only the turn limit bounds a run. */
    prices: z.record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() })).default({}),
  })
  .strict();
export type Provider = z.infer<typeof Provider>;

const Config = z.object({ providers: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), Provider).default({}) }).strict();

const BUILTIN: Record<string, Provider> = {
  ollama: { baseUrl: process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434/v1', prices: {} },
};

export function loadProviders(file = 'factory.config.yaml'): Record<string, Provider> {
  if (!existsSync(file)) return { ...BUILTIN };
  return { ...BUILTIN, ...Config.parse(parse(readFileSync(file, 'utf8')) ?? {}).providers };
}

export type ResolvedModel =
  | { kind: 'claude'; model: string }
  | { kind: 'openai-compatible'; provider: string; model: string; baseUrl: string; apiKey?: string; price?: { input: number; output: number } };

/**
 * A model reference is `<provider>/<model id>` for a configured provider and a
 * bare Claude model id otherwise. The model id may itself contain slashes
 * (`openrouter/qwen/qwen3-coder`); only the first segment names the provider.
 */
export function resolveModel(ref: string, providers: Record<string, Provider>): ResolvedModel {
  const slash = ref.indexOf('/');
  const name = slash > 0 ? ref.slice(0, slash) : '';
  const provider = providers[name];
  if (!provider) {
    if (slash > 0) throw new Error(`unknown provider "${name}" in model "${ref}". Known: ${Object.keys(providers).join(', ')}. Add it to factory.config.yaml.`);
    return { kind: 'claude', model: ref };
  }
  const model = ref.slice(slash + 1);
  const apiKey = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  if (provider.apiKeyEnv && !apiKey) throw new Error(`provider "${name}" needs the ${provider.apiKeyEnv} environment variable`);
  const price = provider.prices[model];
  return { kind: 'openai-compatible', provider: name, model, baseUrl: provider.baseUrl.replace(/\/+$/, ''), ...(apiKey ? { apiKey } : {}), ...(price ? { price } : {}) };
}
