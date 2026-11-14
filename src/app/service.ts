import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { CaseDefinition, ProjectDefinition } from '../domain/definitions.js';
import type { RunRequest, RunResult, RuntimeEvent } from '../domain/execution.js';
import { RunControl } from '../engine/control.js';
import { HandoffRegistry } from '../engine/handoff.js';
import { caseClosure, loadInputProfile, type InputProfile } from '../project/inputs.js';
import { ProjectRepository } from '../project/repository.js';
import { resolveProjectPath } from '../project/paths.js';
import { EventStore, redactKnownSecrets } from '../reports/events.js';
import { writeReports } from '../reports/html.js';
import { activateBatch, validateBatch } from '../scripts/activation.js';
import { createSnapshot, type ProjectSnapshot } from '../scripts/snapshot.js';
import { VersionStore, type ActivationStrategy, type VersionSelection } from '../scripts/versions.js';

export const DEFAULT_MODEL = { adapter: 'compatible', baseURL: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4.1-Flash', vision: true, tools: true };
export interface RunSummary { runId: string; status: 'running' | 'completed'; result?: RunResult }
export interface PreparedCase { profile?: InputProfile; definition: CaseDefinition; snapshot: ProjectSnapshot; fingerprint: string; mode: 'model' | 'replay'; sourceVersion?: string; requiredSecrets?: string[] }
export interface ExecutionInput { snapshot: ProjectSnapshot; request: RunRequest; control: RunControl; application: ApplicationService; sourceProject?: ProjectDefinition; prepared?: Map<string, PreparedCase>; selection?: VersionSelection }
export interface ApplicationDependencies {
  execute?(input: ExecutionInput): Promise<RunResult>;
  prepare?(input: Omit<ExecutionInput, 'control'>): Promise<Map<string, PreparedCase>>;
  env?: Record<string, string | undefined>;
}
type Tracked = { control: RunControl; completion: Promise<RunResult>; result?: RunResult };

export class RunSelectionError extends Error {
  override readonly name = 'RunSelectionError';
}

export class ApplicationService {
  readonly repository: ProjectRepository;
  readonly versions: VersionStore;
  readonly handoffs = new HandoffRegistry();
  readonly env: Record<string, string | undefined>;
  private readonly tracked = new Map<string, Tracked>();
  private readonly admissions = new Set<Promise<void>>();
  private readonly secrets = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private closing?: Promise<void>;
  constructor(readonly root: string, private readonly deps: ApplicationDependencies & { execute(input: ExecutionInput): Promise<RunResult> }) {
    this.repository = new ProjectRepository(root); this.versions = new VersionStore(root); this.env = deps.env ?? process.env;
  }
  async loadProject(): Promise<ProjectDefinition> {
    const project = await this.repository.load();
    if (!project.defaultModel) { project.models.siliconflow ??= { ...DEFAULT_MODEL }; project.defaultModel = 'siliconflow'; }
    return project;
  }
  async run(request: RunRequest = {}): Promise<{ runId: string; completion: Promise<RunResult> }> {
    this.assertOpen();
    let finishAdmission!: () => void;
    const admission = new Promise<void>((resolve) => { finishAdmission = resolve; });
    this.admissions.add(admission);
    try {
      const project = await this.loadProject();
      this.assertOpen();
      const selected = selectProject(project, request);
      if (request.standalone && !request.caseIds) request = { ...request, caseIds: Object.values(project.cases).filter(item => item.enabled).map(item => item.id) };
      const runId = randomUUID();
      const snapshot = await createSnapshot(selected, runId);
      this.assertOpen();
      const prepared = await this.deps.prepare?.({ snapshot, request, application: this, sourceProject: project });
      this.assertOpen();
      return this.enqueue(snapshot, request, undefined, project, prepared);
    } finally { this.admissions.delete(admission); finishAdmission(); }
  }
  private enqueue(snapshot: ProjectSnapshot, request: RunRequest, selection?: VersionSelection, sourceProject?: ProjectDefinition, prepared?: Map<string, PreparedCase>): { runId: string; completion: Promise<RunResult> } {
    const runId = snapshot.runId; const control = new RunControl();
    if (this.closed) control.cancel(new Error('Application is closing'));
    // A service queue shares the project-wide quotas across all runs, including validation.
    const completion = this.queue.catch(() => undefined).then(async () => {
      const runDir = await this.runDir(runId);
      const store = new EventStore(runDir, { secrets: [...this.secrets] });
      await store.append({ runId, at: new Date().toISOString(), type: 'run.started', data: null });
      const profile = request.profile ? snapshot.project.inputProfiles?.[request.profile] : undefined;
      if (profile || request.inputs || request.inputVariables || request.rows) {
        await writeFile(join(snapshot.root, 'inputs.json'), JSON.stringify(this.redact({
          profile: request.profile, secretBindings: profile?.secrets, dataFile: profile?.file,
          profileValues: prepared?.values().next().value?.profile?.values,
          overrides: request.inputs, variableOverrides: request.inputVariables, rows: request.rows, rowVariables: request.rowVariables,
        }), null, 2));
      }
      let result: RunResult;
      try { result = await this.deps.execute({ snapshot, request, control, application: this, ...(sourceProject ? { sourceProject } : {}), ...(prepared ? { prepared } : {}), ...(selection ? { selection } : {}) }); }
      catch (error) { result = { runId, cases: [], errors: [error instanceof Error ? error.message : String(error)], groupIssues: [] }; }
      if (selection) result.validation = { caseId: selection.caseId, version: selection.version, groupId: selection.groupId, profile: selection.profile };
      result = this.redact(result);
      await store.append({ runId, at: new Date().toISOString(), type: 'run.completed', data: { cases: result.cases.length } });
      await writeReports(result, await this.runDir(runId), { secrets: [...this.secrets] });
      this.tracked.get(runId)!.result = result;
      return result;
    });
    this.tracked.set(runId, { control, completion }); this.queue = completion;
    return { runId, completion };
  }
  cancelRun(id: string): boolean { validRunId(id); const run = this.tracked.get(id); if (!run || run.result) return false; run.control.cancel(new Error('Run cancelled')); return true; }
  async listRuns(): Promise<RunSummary[]> {
    let ids: string[] = [];
    try { ids = (await readdir(await resolveProjectPath(this.root, '.autotest/runs'), { withFileTypes: true })).filter((entry) => entry.isDirectory() && isRunId(entry.name)).map((entry) => entry.name); }
    catch (error) { if (!missing(error)) throw error; }
    const runs: RunSummary[] = await Promise.all([...new Set([...ids, ...this.tracked.keys()])].sort().map(async (runId) => {
      const result = await this.getRun(runId); return { runId, status: this.tracked.has(runId) && !result ? 'running' : 'completed', ...(result ? { result } : {}) };
    }));
    return runs.filter((item) => item.status === 'running' || item.result !== undefined);
  }
  async getRun(id: string): Promise<RunResult | undefined> {
    validRunId(id); const memory = this.tracked.get(id); if (memory) return memory.result ? structuredClone(memory.result) : undefined;
    try { return this.redact(JSON.parse(await readFile(join(await this.runDir(id), 'result.json'), 'utf8')) as RunResult); }
    catch (error) { if (missing(error)) return undefined; throw error; }
  }
  async events(id: string, after = 0): Promise<RuntimeEvent[]> { validRunId(id); return this.redact(await new EventStore(await this.runDir(id)).readAfter(after)); }
  async reportPath(id: string): Promise<string> { if (!await this.getRun(id)) throw new Error(`Run '${id}' not found`); return resolveProjectPath(this.root, `.autotest/runs/${id}/report.html`); }
  async runDir(id: string): Promise<string> { validRunId(id); return resolveProjectPath(this.root, `.autotest/runs/${id}`); }
  rememberSecret(value: string): void { if (value) this.secrets.add(value); }
  redact<T>(value: T): T { return redactKnownSecrets(value, [...this.secrets]); }
  private activation() {
    return {
      store: this.versions,
      loadProject: () => this.loadProject(),
      execute: async (snapshot: ProjectSnapshot, selected: VersionSelection, _options: unknown, sourceProject: ProjectDefinition) => {
        const request: RunRequest = { profile: selected.profile, inputs: selected.inputs, inputVariables: selected.inputVariables, caseIds: [selected.caseId], mode: 'auto',
          ...(selected.groupId ? { groupIds: [selected.groupId] } : { standalone: true }) };
        const prepared = await this.deps.prepare?.({ snapshot, request, application: this, sourceProject, selection: selected });
        return this.enqueue(snapshot, request, selected, sourceProject, prepared).completion;
      },
    };
  }
  async validateVersions(selections: readonly VersionSelection[]): Promise<RunResult[]> { return this.admit(() => validateBatch(selections, this.activation())); }
  async activateVersions(selections: readonly VersionSelection[], strategy: ActivationStrategy) { return this.admit(() => activateBatch(selections, strategy, this.activation())); }
  async inputProfile(project: ProjectDefinition, request: RunRequest): Promise<InputProfile> {
    const [{ variables }, keys] = await Promise.all([this.repository.readVariables(), this.localKeys()]);
    const resolveSecret = async (binding: { env: string } | { local: string }) => {
      const value = 'env' in binding ? this.env[binding.env] : keys[`input:${binding.local}`];
      if (value) this.rememberSecret(value);
      return value || undefined;
    };
    const profile = await loadInputProfile(project, request.profile, resolveSecret);
    const chosen = new Set(Object.values(request.inputVariables ?? {}).flatMap(bindings => Object.values(bindings)));
    for (const rows of Object.values(request.rowVariables ?? {})) for (const row of rows) for (const name of Object.values(row)) chosen.add(name);
    for (const definition of Object.values(project.cases)) {
      for (const field of Object.values(definition.inputs ?? {})) if (field.defaultVariable) chosen.add(field.defaultVariable);
    }
    const variableSecrets: Record<string, string> = {};
    for (const name of chosen) {
      const variable = Object.hasOwn(variables, name) ? variables[name] : undefined;
      if (variable?.secret) {
        const value = await resolveSecret(variable.binding);
        if (value !== undefined) variableSecrets[name] = value;
      }
    }
    return { ...profile, variables, variableSecrets };
  }
  private async localKeys(): Promise<Record<string, string>> {
    try { const value: unknown = JSON.parse(await readFile(await resolveProjectPath(this.root, '.autotest/local-config/keys.json'), 'utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')); }
    catch (error) { if (missing(error)) return {}; throw new Error('Invalid local key configuration'); }
  }
  async setLocalKey(modelId: string, key: string): Promise<void> { if (!modelId || typeof key !== 'string' || !key.trim()) throw new Error('A model ID and API key are required'); const keys = await this.localKeys(); keys[modelId] = key; this.secrets.add(key); await this.saveKeys(keys); }
  async saveInputSecret(alias: string, value?: string): Promise<void> {
    const key = `input:${alias}`;
    if (value === undefined) await this.deleteLocalKey(key);
    else await this.setLocalKey(key, value);
  }
  async deleteLocalKey(modelId: string): Promise<void> { const keys = await this.localKeys(); delete keys[modelId]; await this.saveKeys(keys); }
  private async saveKeys(keys: Record<string, string>): Promise<void> { const target = await resolveProjectPath(this.root, '.autotest/local-config/keys.json'); await mkdir(join(target, '..'), { recursive: true }); const temporary = `${target}.${randomUUID()}.tmp`; await writeFile(temporary, JSON.stringify(keys), { mode: 0o600 }); await rename(temporary, target); }
  async modelKeyStatus(): Promise<Record<string, boolean>> { const project = await this.loadProject(); const keys = await this.localKeys(); return Object.fromEntries(Object.entries(project.models).map(([id, model]) => [id, Boolean((model.apiKeyEnv && this.env[model.apiKeyEnv]) || keys[id])])); }
  async resolveModelKey(id: string, project: ProjectDefinition): Promise<string | undefined> {
    const model = project.models[id]; if (!model) throw new Error(`Unknown model '${id}'`);
    let key = model.apiKeyEnv ? this.env[model.apiKeyEnv] : undefined;
    if (!key) key = (await this.localKeys())[id];
    if (!key && new URL(model.baseURL).hostname === 'api.siliconflow.cn') {
      try { const value = JSON.parse(await readFile(await resolveProjectPath(this.root, 'key.json'), 'utf8')) as { apiKey?: unknown }; if (typeof value.apiKey === 'string') key = value.apiKey; }
      catch (error) { if (!missing(error)) throw new Error('Unable to resolve the local SiliconFlow API key'); }
    }
    if (key) this.secrets.add(key);
    if (!key && model.apiKeyEnv) throw new Error(`Required API key environment variable ${model.apiKeyEnv} is not set and no local key is configured`);
    return key;
  }
  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      for (const item of this.tracked.values()) if (!item.result) item.control.cancel(new Error('Application closed'));
      await Promise.all([...this.admissions]);
      for (const item of this.tracked.values()) if (!item.result) item.control.cancel(new Error('Application closed'));
      await Promise.allSettled([...this.tracked.values()].map((item) => item.completion));
    })();
    return this.closing;
  }
  private admit<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen();
    let finishAdmission!: () => void;
    const admission = new Promise<void>((resolve) => { finishAdmission = resolve; });
    this.admissions.add(admission);
    return (async () => {
      try { return await operation(); }
      finally { this.admissions.delete(admission); finishAdmission(); }
    })();
  }
  private assertOpen(): void { if (this.closed) throw new Error('Application is closed'); }
}

function selectProject(source: ProjectDefinition, request: RunRequest): ProjectDefinition {
  for (const ids of [request.groupIds, request.caseIds]) if (ids && new Set(ids).size !== ids.length) throw new RunSelectionError('Duplicate selection IDs');
  if (request.mode && !['auto', 'model', 'replay'].includes(request.mode)) throw new RunSelectionError('Invalid execution mode');
  if (request.standalone && request.groupIds?.length) throw new RunSelectionError('Choose either a group or standalone execution');
  if (request.caseIds?.length && !request.standalone && request.groupIds?.length !== 1) throw new RunSelectionError('Case selection requires one group or --standalone');
  for (const id of request.groupIds ?? []) if (!source.groups[id]) throw new RunSelectionError(`Unknown group '${id}'`);
  for (const id of request.caseIds ?? []) if (!source.cases[id]) throw new RunSelectionError(`Unknown case '${id}'`);
  const project = structuredClone(source);
  project.cases = Object.fromEntries(Object.entries(project.cases).filter(([id, item]) => item.enabled && (!request.caseIds || request.caseIds.includes(id))));
  project.groups = request.standalone ? {} : Object.fromEntries(Object.entries(project.groups).filter(([id, group]) => group.enabled && (!request.groupIds || request.groupIds.includes(id))).map(([id, group]) => [id, { ...group, cases: group.cases.filter((caseId) => Boolean(project.cases[caseId])) }]).filter(([, group]) => (group as ProjectDefinition['groups'][string]).cases.length));
  if (!request.standalone && request.caseIds?.some((id) => !Object.values(project.groups).some((group) => group.cases.includes(id)))) throw new RunSelectionError('Selected case does not belong to the selected enabled group');
  if (!(request.standalone ? Object.keys(project.cases).length : Object.keys(project.groups).length)) throw new RunSelectionError('no runnable items in the selected plan');
  project.cases = caseClosure(source, Object.keys(project.cases));
  return project;
}
function isRunId(id: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !id.endsWith('.'); }
function validRunId(id: string): void { if (!isRunId(id)) throw new Error('Invalid local run ID'); }
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
