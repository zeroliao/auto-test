import type { Json } from '../domain/definitions.js';

const referencePattern = /\$\{([^}]+)\}/g;
const pathPattern = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

function lookup(reference: string, vars: Record<string, unknown>, env: Record<string, string | undefined>): unknown {
  if (!pathPattern.test(reference)) throw new Error(`Invalid variable reference: ${reference}`);
  const parts = reference.split('.');
  let value: unknown;
  if (parts[0] === 'env') {
    if (parts.length !== 2) throw new Error(`Environment references must name one variable: ${reference}`);
    value = env[parts[1]];
  } else {
    const inputs = vars.inputs;
    value = !Object.hasOwn(vars, parts[0]!) && inputs && typeof inputs === 'object' && Object.hasOwn(inputs, parts[0]!) ? inputs : vars;
    for (const part of parts) {
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) {
        throw new Error(`Missing variable reference: ${reference}`);
      }
      value = (value as Record<string, unknown>)[part];
    }
  }
  if (value === undefined) throw new Error(`Missing variable reference: ${reference}`);
  return value;
}

function scalar(value: unknown, reference: string): string {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return String(value);
  throw new Error(`Variable interpolation requires a scalar value: ${reference}`);
}

export function resolveVariables(value: Json, vars: Record<string, unknown>, env: Record<string, string | undefined> = process.env): Json {
  if (typeof value === 'string') {
    const full = /^\$\{([^}]+)\}$/.exec(value);
    if (full) return lookup(full[1]!.trim(), vars, env) as Json;
    return value.replace(referencePattern, (_match, reference: string) => {
      const path = reference.trim();
      return scalar(lookup(path, vars, env), path);
    });
  }
  if (Array.isArray(value)) return value.map((item) => resolveVariables(item, vars, env));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveVariables(item, vars, env)]));
  }
  return value;
}
