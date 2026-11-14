import { createHash, randomUUID } from 'node:crypto';
import type { CaseDefinition, ProjectDefinition, RepairPolicy } from '../domain/definitions.js';
import type { RunResult } from '../domain/execution.js';
import type { CandidateVersion } from '../domain/recording.js';
import { caseClosure } from '../project/inputs.js';
import { createSnapshot, type ProjectSnapshot } from './snapshot.js';
import { type ActivationResult, type ActivationStrategy, type VersionSelection, VersionStore } from './versions.js';

export interface ValidationOptions { mode: 'validate'; repair: RepairPolicy }
export interface ActivationDependencies {
  store: VersionStore;
  loadProject(): Promise<ProjectDefinition>;
  createSnapshot?: typeof createSnapshot;
  execute(snapshot: ProjectSnapshot, selection: VersionSelection, options: ValidationOptions, originalProject: ProjectDefinition): Promise<RunResult>;
}
type CaseScope = Pick<VersionSelection, 'caseId' | 'groupId'>;
const noRepair: RepairPolicy = { enabled: false, maxAttempts: 0, allowSideEffects: false };
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function scopedProject(project: ProjectDefinition, selected: CaseScope): ProjectDefinition {
  const definition = project.cases[selected.caseId];
  if (!definition) throw new Error(`Unknown case: ${selected.caseId}`);
  const group = selected.groupId === undefined ? undefined : project.groups[selected.groupId];
  if (selected.groupId !== undefined && (!group || !group.cases.includes(selected.caseId))) throw new Error(`Case '${selected.caseId}' does not belong to group '${selected.groupId}'`);
  return structuredClone({ ...project, cases: caseClosure(project, [selected.caseId]), groups: group ? { [group.id]: { ...group, cases: [selected.caseId] } } : {} });
}

/** Fingerprints original case/group semantics and recursive script bytes from the shared snapshot service.
 * Extra dependency refs are capture-only: they never become runnable beforeEach operations.
 * Callers creating candidates must provide any refs not reachable from the original definition (e.g. generated imports).
 */
export async function dependencyFingerprint(project: ProjectDefinition, selected: CaseScope, dependencies: readonly string[] = [], snapshotFactory = createSnapshot): Promise<string> {
  return (await captureDependencies(project, selected, dependencies, snapshotFactory)).fingerprint;
}

function dependencyFiles(snapshot: ProjectSnapshot): Record<string, string> {
  return Object.fromEntries(Object.entries(snapshot.files).filter(([path]) => /^scripts\/(?:fixed|generated)\//.test(path) || path === 'package-lock.json').sort(([a], [b]) => a.localeCompare(b)));
}

async function captureDependencies(project: ProjectDefinition, selected: CaseScope, dependencies: readonly string[], snapshotFactory: typeof createSnapshot): Promise<{ fingerprint: string; files: Record<string, string> }> {
  const semantic = scopedProject(project, selected);
  const capture = structuredClone(semantic);
  capture.cases[selected.caseId]!.beforeEach.push(...dependencies.map((ref) => ({ ref })));
  const snapshot = await snapshotFactory(capture, `fingerprint-${randomUUID()}`);
  const files = dependencyFiles(snapshot);
  const { root: _root, inputProfiles: _profiles, ...configuration } = semantic;
  for (const group of Object.values(configuration.groups)) delete (group as Partial<typeof group>).video;
  const groupMembership = selected.groupId ? project.groups[selected.groupId]!.cases : [];
  return { fingerprint: createHash('sha256').update(stable({ configuration, groupMembership })).update('\0').update(stable(files)).digest('hex'), files };
}

function replayProject(project: ProjectDefinition, selected: VersionSelection, version: CandidateVersion): ProjectDefinition {
  const scoped = scopedProject(project, selected);
  const original = scoped.cases[selected.caseId]!;
  const { mode: _mode, ...common } = original;
  const definition = { ...common, mode: 'steps', steps: [{ type: 'script', ref: version.sourcePath }] } as CaseDefinition;
  if ('description' in definition) delete (definition as unknown as Record<string, unknown>).description;
  if ('expected' in definition) delete (definition as unknown as Record<string, unknown>).expected;
  scoped.cases[selected.caseId] = definition;
  scoped.repair = { ...noRepair };
  for (const group of Object.values(scoped.groups)) group.repair = { ...noRepair };
  return scoped;
}

interface Validation { run: RunResult; fingerprint: string; version: CandidateVersion; operationOnly: boolean }
async function validateOne(selected: VersionSelection, deps: ActivationDependencies): Promise<Validation> {
  const version = await deps.store.get(selected);
  const project = await deps.loadProject();
  const snapshotFactory = deps.createSnapshot ?? createSnapshot;
  const { fingerprint, files } = await captureDependencies(project, selected, version.dependencies, snapshotFactory);
  if (fingerprint !== version.fingerprint) throw new Error('source_changed');
  const snapshot = await snapshotFactory(replayProject(project, selected, version), `validate-${randomUUID()}`, Object.keys(files).filter((path) => path !== 'package-lock.json'));
  // Ensure the pinned source is exactly the version captured for execution, including races during snapshot creation.
  const source = await deps.store.readSource(selected);
  if (snapshot.scripts[version.sourcePath] !== source) throw new Error('source_changed');
  const validatedFiles = dependencyFiles(snapshot);
  delete validatedFiles[version.sourcePath];
  if (stable(validatedFiles) !== stable(files)) throw new Error('source_changed');
  const run = await deps.execute(snapshot, selected, { mode: 'validate', repair: { ...noRepair } }, project);
  run.validation = { caseId: selected.caseId, version: selected.version, groupId: selected.groupId, profile: selected.profile };
  return { run, fingerprint, version, operationOnly: project.cases[selected.caseId]?.mode === 'natural' };
}

function errorRun(error: unknown): RunResult { return { runId: `validation-error-${randomUUID()}`, cases: [], errors: [error instanceof Error ? error.message : String(error)], groupIssues: [] }; }
export async function validateBatch(selections: readonly VersionSelection[], deps: ActivationDependencies): Promise<RunResult[]> {
  const pinned = structuredClone(selections);
  const results: RunResult[] = [];
  for (const selected of pinned) {
    try { results.push((await validateOne(selected, deps)).run); }
    catch (error) { results.push(errorRun(error)); }
  }
  return results;
}

function ineligible({ run, operationOnly }: Validation, selected: VersionSelection): string | undefined {
  if (run.errors.length || run.groupIssues.length) return 'validation_error';
  const item = run.cases[0];
  if (run.cases.length !== 1 || !item || item.caseId !== selected.caseId || item.groupId !== (selected.groupId ?? '') || item.sourceVersion !== selected.version || item.mode !== 'validate') return 'validation_mismatch';
  if (item.status !== 'passed') return item.reason ?? item.status;
  if (item.cleanup.status !== 'passed' || item.cleanup.errors.length) return 'cleanup_error';
  if ((!operationOnly && !item.assertions.length) || item.assertions.some((assertion) => assertion.status !== 'passed')) return 'assertions_incomplete';
  return undefined;
}

export async function activateBatch(selections: readonly VersionSelection[], strategy: ActivationStrategy, deps: ActivationDependencies): Promise<ActivationResult[]> {
  if (strategy !== 'direct' && strategy !== 'validated') throw new Error('Invalid activation strategy');
  const pinned = structuredClone(selections);
  const results: ActivationResult[] = [];
  for (const selected of pinned) {
    try {
      let validation: Validation | undefined;
      if (strategy === 'validated') {
        validation = await validateOne(selected, deps);
        const reason = ineligible(validation, selected);
        if (reason) { results.push({ selection: selected, enabled: false, reason, validationRunId: validation.run.runId }); continue; }
      }
      results.push(await deps.store.activate(selected, strategy, async (candidate) => {
        const fingerprint = await dependencyFingerprint(await deps.loadProject(), selected, candidate.dependencies, deps.createSnapshot ?? createSnapshot);
        return validation && fingerprint !== validation.fingerprint ? '' : fingerprint;
      }, validation?.run.runId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ selection: selected, enabled: false, reason: /integrity|source_changed/.test(message) ? 'source_changed' : message });
    }
  }
  return results;
}
