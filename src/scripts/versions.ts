import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import { InputNameSchema, type RunBindings } from '../domain/definitions.js';
import type { CandidateVersion } from '../domain/recording.js';
import { resolveProjectPath } from '../project/paths.js';

export interface VersionSelection extends RunBindings { caseId: string; version: string; groupId?: string }
export interface ActivationResult { selection: VersionSelection; enabled: boolean; reason?: string; validationRunId?: string }
export type ActivationStrategy = 'direct' | 'validated';
export interface CandidateInput {
  caseId: string; source: string; fingerprint: string; sourceRunId: string;
  mode: CandidateVersion['mode']; dependencies: string[];
  sourceExecutionId?: string; repairExecutionId?: string;
  requiredSecrets?: string[];
}
export class ReplayUnavailableError extends Error {
  constructor(caseId: string) { super(`No applicable active version for case '${caseId}'`); this.name = 'ReplayUnavailableError'; }
}

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const manifestSchema = z.object({
  caseId: z.string(), version: hashSchema, fingerprint: hashSchema, sourceRunId: z.string().min(1),
  mode: z.enum(['script', 'hybrid']), sourcePath: z.string(), dependencies: z.array(z.string()),
  createdAt: z.string().datetime(),
  requiredSecrets: z.array(InputNameSchema).optional(),
  sourceExecutionId: z.string().min(1).optional(), repairExecutionId: z.string().min(1).optional(),
}).strict();
const selectionSchema = z.object({ caseId: z.string(), version: hashSchema, groupId: z.string().optional() }).strict();
const pointerSchema = z.object({
  selection: selectionSchema, strategy: z.enum(['direct', 'validated']), dependencyFingerprint: hashSchema,
  activatedAt: z.string().datetime(), validationRunId: z.string().optional(),
}).strict();

function id(value: string): void {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(value) || /[.]$/.test(value) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) throw new Error(`Invalid case ID: ${value}`);
}
function selection(value: VersionSelection): void { id(value.caseId); if (!hashSchema.safeParse(value.version).success) throw new Error('Invalid version ID'); if (value.groupId !== undefined) id(value.groupId); }
function dependencies(values: readonly string[]): string[] {
  const paths = values.map((path) => path.replace(/\\/g, '/'));
  if (paths.some((path) => !/^scripts\/(fixed|generated)\/.+/.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..') || /[%\0:]/.test(path))) throw new Error('Invalid candidate dependency path');
  return [...new Set(paths)].sort();
}
function contentVersion(input: Pick<CandidateInput, 'caseId' | 'fingerprint' | 'mode' | 'dependencies' | 'source' | 'requiredSecrets'>): string {
  const parts = [input.caseId, input.fingerprint, input.mode, input.dependencies, input.source];
  if (input.requiredSecrets?.length) parts.push(input.requiredSecrets);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
function integrity(): Error { return new Error('Candidate version integrity check failed'); }

/** Immutable version publication and atomic pointers assume a trusted local tree, as ProjectRepository does.
 * Parent components are rechecked, but portable Node APIs cannot exclude hostile directory swaps after the check.
 * Locks are shared across VersionStore instances in this process; cross-process writers are not supported.
 */
export class VersionStore {
  private static readonly locks = new Map<string, Promise<unknown>>();
  constructor(readonly root: string) {}

  private async path(path: string): Promise<string> {
    const root = await realpath(this.root);
    const target = await resolveProjectPath(root, path);
    let current = root;
    for (const part of path.split('/')) {
      current = join(current, part);
      try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Symbolic links are not allowed in version paths'); }
      catch (error) { if (!missing(error)) throw error; }
    }
    if (relative(root, target) !== path.split('/').join(sep)) throw new Error('Version path changed during access');
    return target;
  }

  async withCaseLock<T>(caseId: string, operation: () => Promise<T>): Promise<T> {
    id(caseId);
    const key = join(await realpath(this.root), caseId).toLowerCase();
    const prior = VersionStore.locks.get(key) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(operation);
    VersionStore.locks.set(key, next);
    try { return await next; }
    finally { if (VersionStore.locks.get(key) === next) VersionStore.locks.delete(key); }
  }

  async create(candidate: CandidateInput): Promise<CandidateVersion> {
    id(candidate.caseId);
    if (typeof candidate.source !== 'string' || !hashSchema.safeParse(candidate.fingerprint).success || !['script', 'hybrid'].includes(candidate.mode) || !candidate.sourceRunId) throw new Error('Invalid candidate input');
    const input = { ...candidate, dependencies: dependencies(candidate.dependencies) };
    const version = contentVersion(input);
    return this.withCaseLock(input.caseId, async () => {
      const selected = { caseId: input.caseId, version };
      try { return await this.get(selected); } catch (error) { if (!missing(error)) throw error; }
      const base = `scripts/generated/${input.caseId}`;
      const versionPath = `${base}/${version}`;
      const destination = await this.path(versionPath);
      const sourcePath = `${versionPath}/script.ts`;
      const manifest: CandidateVersion = manifestSchema.parse({ caseId: input.caseId, version, fingerprint: input.fingerprint, sourceRunId: input.sourceRunId, mode: input.mode, sourcePath, dependencies: input.dependencies, ...(input.requiredSecrets?.length ? { requiredSecrets: input.requiredSecrets } : {}), createdAt: new Date().toISOString(), ...(input.sourceExecutionId ? { sourceExecutionId: input.sourceExecutionId } : {}), ...(input.repairExecutionId ? { repairExecutionId: input.repairExecutionId } : {}) });
      await mkdir(await this.path(base), { recursive: true });
      const temporaryRelative = `${base}/.version-${randomUUID()}`;
      const temporary = await this.path(temporaryRelative);
      await mkdir(temporary);
      try {
        await writeFile(join(temporary, 'script.ts'), input.source, { flag: 'wx' });
        await writeFile(join(temporary, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
        await this.path(versionPath);
        await this.path(temporaryRelative);
        await rename(temporary, destination);
      } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
      return this.get(selected);
    });
  }

  async get(selected: VersionSelection): Promise<CandidateVersion> {
    selection(selected);
    const base = `scripts/generated/${selected.caseId}/${selected.version}`;
    const text = await readFile(await this.path(`${base}/manifest.json`), 'utf8');
    let manifest: CandidateVersion;
    try { manifest = manifestSchema.parse(JSON.parse(text)); } catch { throw integrity(); }
    if (manifest.caseId !== selected.caseId || manifest.version !== selected.version || manifest.sourcePath !== `${base}/script.ts`) throw integrity();
    const source = await readFile(await this.path(manifest.sourcePath), 'utf8');
    if (JSON.stringify(dependencies(manifest.dependencies)) !== JSON.stringify(manifest.dependencies) || contentVersion({ ...manifest, source }) !== selected.version) throw integrity();
    return manifest;
  }

  async readSource(selected: VersionSelection): Promise<string> {
    const version = await this.get(selected);
    return readFile(await this.path(version.sourcePath), 'utf8');
  }

  async list(caseId: string): Promise<CandidateVersion[]> {
    id(caseId);
    let entries: string[];
    try { entries = await readdir(await this.path(`scripts/generated/${caseId}`)); }
    catch (error) { if (missing(error)) return []; throw error; }
    const versions = await Promise.all(entries.filter((entry) => hashSchema.safeParse(entry).success).map((version) => this.get({ caseId, version })));
    return versions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.version.localeCompare(b.version));
  }

  async activePointer(caseId: string): Promise<z.infer<typeof pointerSchema> | undefined> {
    id(caseId);
    try {
      const pointer = pointerSchema.parse(JSON.parse(await readFile(await this.path(`scripts/generated/${caseId}/active.json`), 'utf8')));
      return pointer.selection.caseId === caseId ? pointer : undefined;
    } catch (error) {
      if (missing(error) || error instanceof z.ZodError || error instanceof SyntaxError || (error instanceof Error && /integrity/.test(error.message))) return undefined;
      throw error;
    }
  }

  async active(caseId: string, dependencyFingerprint: string): Promise<CandidateVersion | undefined> {
    const pointer = await this.activePointer(caseId);
    if (!pointer || pointer.dependencyFingerprint !== dependencyFingerprint) return undefined;
    try {
      const version = await this.get(pointer.selection);
      return version.fingerprint === dependencyFingerprint ? version : undefined;
    } catch (error) {
      if (missing(error) || (error instanceof Error && /integrity/.test(error.message))) return undefined;
      throw error;
    }
  }

  async resolveExecution(caseId: string, fingerprint: string, mode: 'auto' | 'model' | 'replay'): Promise<{ mode: 'model' } | { mode: 'replay'; version: CandidateVersion }> {
    if (mode === 'model') return { mode: 'model' };
    const version = await this.active(caseId, fingerprint);
    if (version) return { mode: 'replay', version };
    if (mode === 'replay') throw new ReplayUnavailableError(caseId);
    return { mode: 'model' };
  }

  async activate(selected: VersionSelection, strategy: ActivationStrategy, checkFingerprint: (candidate: CandidateVersion) => Promise<string>, validationRunId?: string): Promise<ActivationResult> {
    return this.withCaseLock(selected.caseId, async () => {
      const candidate = await this.get(selected);
      const fingerprint = await checkFingerprint(candidate);
      if (fingerprint !== candidate.fingerprint) return { selection: selected, enabled: false, reason: 'source_changed' };
      // Recheck immutable bytes after the asynchronous dependency capture, inside the same case lock.
      await this.get(selected);
      const path = `scripts/generated/${selected.caseId}/active.json`;
      const target = await this.path(path);
      const temporaryRelative = `scripts/generated/${selected.caseId}/.active-${randomUUID()}.tmp`;
      const temporary = await this.path(temporaryRelative);
      const pointer = pointerSchema.parse({ selection: { caseId: selected.caseId, version: selected.version, ...(selected.groupId === undefined ? {} : { groupId: selected.groupId }) }, strategy, dependencyFingerprint: fingerprint, activatedAt: new Date().toISOString(), ...(validationRunId ? { validationRunId } : {}) });
      try {
        await writeFile(temporary, JSON.stringify(pointer, null, 2), { flag: 'wx' });
        await this.path(path);
        await this.path(temporaryRelative);
        await rename(temporary, target);
      } catch (error) { await rm(temporary, { force: true }); throw error; }
      return { selection: selected, enabled: true, ...(validationRunId ? { validationRunId } : {}) };
    });
  }
}
