import type { ModelAdapter } from '../domain/model.js';
import type { ModelConfig } from '../domain/definitions.js';
import { createAnthropicAdapter } from './anthropic.js';
import { createCompatibleAdapter } from './compatible.js';
import type { AdapterConfig, Env } from './shared.js';

export type AdapterFactory = (config: AdapterConfig, env: Env) => ModelAdapter;
const adapters = new Map<string, AdapterFactory>([
  ['compatible', createCompatibleAdapter],
  ['anthropic', createAnthropicAdapter],
]);

export function registerAdapter(name: string, factory: AdapterFactory): void {
  if (!name.trim()) throw new Error('Adapter name must not be empty');
  adapters.set(name, factory);
}

export function createModel(config: Pick<ModelConfig, 'adapter' | 'baseURL' | 'model'> & Partial<Pick<ModelConfig, 'apiKeyEnv' | 'vision' | 'tools'>> & Pick<AdapterConfig, 'timeoutMs' | 'retryAttempts' | 'retryInitialDelayMs'>, env: Env): ModelAdapter {
  const factory = adapters.get(config.adapter);
  if (!factory) throw new Error(`Unknown model adapter: ${config.adapter}`);
  return factory(config, env);
}
