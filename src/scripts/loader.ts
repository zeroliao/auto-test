import { pathToFileURL } from 'node:url';
import type { CaseContext } from '../domain/execution.js';
import type { Json, ScriptRef } from '../domain/definitions.js';
import { resolveVariables } from '../project/variables.js';
import type { ProjectSnapshot } from './snapshot.js';

function assertJson(value: unknown, path = '$', ancestors = new Set<object>()): asserts value is Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object') throw new Error(`Script result is not JSON serializable at ${path}`);
  if (ancestors.has(value)) throw new Error(`Script result is not JSON serializable: circular reference at ${path}`);
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new Error(`Script result is not JSON serializable at ${path}`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) throw new Error(`Script result is not JSON serializable at ${path}`);
  ancestors.add(value);
  for (const [key, item] of Object.entries(value)) assertJson(item, `${path}.${key}`, ancestors);
  ancestors.delete(value);
}

function cloneFreeze(value: Json): Json {
  if (Array.isArray(value)) return Object.freeze(value.map(cloneFreeze)) as unknown as Json;
  if (value !== null && typeof value === 'object') {
    const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneFreeze(item)]));
    return Object.freeze(copy);
  }
  return value;
}

function abortError(): Error {
  const error = new Error('Fixed script execution was aborted');
  error.name = 'AbortError';
  return error;
}

export async function runFixedScript(snapshot: ProjectSnapshot, ref: string | ScriptRef, ctx: CaseContext): Promise<Json> {
  const scriptRef = typeof ref === 'string' ? { ref } : ref;
  const normalized = scriptRef.ref.replace(/\\/g, '/');
  if (!/^scripts\/(?:fixed|generated)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|cjs)$/.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`Load phase failed for ${scriptRef.ref}: invalid script reference`);
  }
  const bundle = snapshot.bundles[normalized];
  if (!bundle || !snapshot.scripts[normalized]) throw new Error(`Load phase failed for ${scriptRef.ref}: script is not present in snapshot ${snapshot.hash}`);
  if (ctx.signal.aborted) throw abortError();

  let loaded: { default?: unknown };
  try {
    const url = pathToFileURL(bundle);
    url.searchParams.set('snapshot', snapshot.hash);
    loaded = await import(url.href) as { default?: unknown };
  } catch (error) {
    throw new Error(`Load phase failed for ${normalized}: ${(error as Error).message}`, { cause: error });
  }
  if (ctx.signal.aborted) throw abortError();
  if (typeof loaded.default !== 'function') throw new Error(`Load phase failed for ${normalized}: default export must be a function`);

  let abortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    abortListener = () => reject(abortError());
    ctx.signal.addEventListener('abort', abortListener, { once: true });
    if (ctx.signal.aborted) abortListener();
  });
  try {
    const context = normalized.startsWith('scripts/generated/') ? {
      ...ctx,
      replay: {
        ...ctx.replay,
        runScript: (ref: ScriptRef, scriptContext: CaseContext) => runFixedScript(snapshot, ref, scriptContext),
      },
    } : ctx;
    const args = resolveVariables(scriptRef.args ?? {}, { ...ctx.groupVars, ...ctx.vars }) as Record<string, Json>;
    const result = await Promise.race([(loaded.default as (context: CaseContext, args: Record<string, Json>) => unknown)(context, args), aborted]);
    assertJson(result);
    const cloned = cloneFreeze(result);
    if (scriptRef.saveAs) ctx.vars[scriptRef.saveAs] = cloned;
    return cloned;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new Error(`Execute phase failed for ${normalized}: ${(error as Error).message}`, { cause: error });
  } finally {
    if (abortListener) ctx.signal.removeEventListener('abort', abortListener);
  }
}
