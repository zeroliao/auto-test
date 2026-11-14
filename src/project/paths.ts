import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path';

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export async function resolveProjectPath(root: string, relativePath: string): Promise<string> {
  if (!relativePath || isAbsolute(relativePath) || win32.isAbsolute(relativePath) || relativePath.includes('\0') || /%(?:25|2e|2f|5c)/i.test(relativePath)) {
    throw new Error('Project path must be a non-empty relative path inside the project root');
  }
  const realRoot = await realpath(root);
  const portableRelative = relativePath.replace(/[\\/]+/g, sep);
  const candidate = resolve(realRoot, portableRelative);
  if (!inside(realRoot, candidate)) throw new Error(`Project path escapes the allowed root: ${relativePath}`);

  let existing = candidate;
  const missing: string[] = [];
  while (true) {
    try {
      const realExisting = await realpath(existing);
      if (!inside(realRoot, realExisting)) throw new Error(`Project path escapes the allowed root: ${relativePath}`);
      return resolve(realExisting, ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
      const parent = dirname(existing);
      if (parent === existing) throw new Error(`No existing parent for project path: ${relativePath}`);
      missing.push(existing.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      existing = parent;
    }
  }
}

export async function resolveProjectParent(root: string, absolutePath: string): Promise<string> {
  const realRoot = await realpath(root);
  const parent = await realpath(dirname(absolutePath));
  if (!inside(realRoot, parent)) throw new Error(`Project path escapes the allowed root: ${absolutePath}`);
  return parent;
}

export async function isResolvedSecretPath(root: string, absolutePath: string): Promise<boolean> {
  const realRoot = await realpath(root);
  const realTarget = await resolveProjectPath(root, relative(realRoot, absolutePath));
  return isSecretPath(relative(realRoot, realTarget));
}

export function isSecretPath(path: string): boolean {
  return path.split(/[\\/]/).some((part) => /^\.env(?:\.|$)/i.test(part) || /^key\.json$/i.test(part) || /^local-config$/i.test(part) || /(?:secret|credential|private[-_]?key)/i.test(part));
}

export function isAllowedScriptSource(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
  if (!/\.(?:ts|tsx|js|mjs|cjs)$/.test(normalized)) return true;
  return /^scripts\/(?:fixed|generated)\//.test(normalized);
}
