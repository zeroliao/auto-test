import type { Json } from '../domain/definitions.js';
import type { ModelRequest } from '../domain/model.js';
import type { Usage } from '../domain/execution.js';

export interface AdapterConfig { adapter: string; baseURL: string; model: string; apiKeyEnv?: string; timeoutMs?: number; retryAttempts?: number; retryInitialDelayMs?: number }
export type Env = Record<string, string | undefined>;
const MAX_RETRY_DELAY_MS = 5_000;
export class ModelRequestError extends Error {
  constructor(message: string, readonly status?: number) { super(message); this.name = 'ModelRequestError'; }
}

export function resolveApiKey(config: AdapterConfig, env: Env): string | undefined {
  if (!config.apiKeyEnv) return undefined;
  const value = env[config.apiKeyEnv];
  if (!value) throw new ModelRequestError(`Required API key environment variable ${config.apiKeyEnv} is not set`);
  return value;
}

export function endpoint(baseURL: string, path: string): string {
  return `${baseURL.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function jsonValue(value: unknown, label: string): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map((item, index) => jsonValue(item, `${label}[${index}]`));
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item, `${label}.${key}`)]));
  }
  throw new ModelRequestError(`Invalid response: ${label} is not JSON`);
}

export async function postJson(config: AdapterConfig, env: Env, request: ModelRequest, path: string, headers: Record<string, string>, body: unknown, auth: 'bearer' | 'x-api-key' = 'bearer'): Promise<unknown> {
  const key = resolveApiKey(config, env);
  const timeout = AbortSignal.timeout(config.timeoutMs ?? 60_000);
  const signal = AbortSignal.any([request.signal, timeout]);
  let lastError: unknown;
  const retryAttempts = config.retryAttempts ?? 10;
  for (let attempt = 0; attempt < retryAttempts; attempt++) {
    if (request.signal.aborted) throw request.signal.reason ?? new DOMException('Aborted', 'AbortError');
    try {
      const response = await fetch(endpoint(config.baseURL, path), {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', ...headers, ...(key ? auth === 'bearer' ? { authorization: `Bearer ${key}` } : { 'x-api-key': key } : {}) },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 400 || response.status === 403 || response.status === 404 || response.status === 422) {
          throw new ModelRequestError(`Model request failed with HTTP ${response.status}`, response.status);
        }
        if (response.status === 429 || response.status >= 500) {
          const error = new ModelRequestError(`Model request failed with HTTP ${response.status}`, response.status);
          if (attempt + 1 < retryAttempts) { await retryDelay(attempt, signal, config.retryInitialDelayMs ?? 250); continue; }
          throw error;
        }
        throw new ModelRequestError(`Model request failed with HTTP ${response.status}`, response.status);
      }
      try { return await response.json(); } catch { throw new ModelRequestError('Invalid response: body is not JSON'); }
    } catch (error) {
      if (request.signal.aborted) throw request.signal.reason ?? error;
      if (timeout.aborted) throw new ModelRequestError('Model request timed out');
      if (error instanceof ModelRequestError) throw error;
      lastError = error;
      if (attempt + 1 === retryAttempts) throw new ModelRequestError('Model request failed due to a transient network error');
      await retryDelay(attempt, signal, config.retryInitialDelayMs ?? 250);
    }
  }
  throw lastError;
}

async function retryDelay(attempt: number, signal: AbortSignal, initialDelayMs: number) {
  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(resolve, Math.min(initialDelayMs * 2 ** attempt, MAX_RETRY_DELAY_MS));
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

export function usage(input: unknown, output: unknown): Usage {
  return { inputTokens: typeof input === 'number' && Number.isFinite(input) ? input : null, outputTokens: typeof output === 'number' && Number.isFinite(output) ? output : null };
}
