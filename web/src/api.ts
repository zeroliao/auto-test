import { parse, stringify } from 'yaml';
import type { ManagedVariables, ProjectDefinition } from '../../src/domain/definitions.js';
import type { RunRequest, RunResult, RuntimeEvent } from '../../src/domain/execution.js';
import type { CandidateVersion } from '../../src/domain/recording.js';
import type { VersionSelection, ActivationResult } from '../../src/scripts/versions.js';
import type { HandoffEntry } from '../../src/engine/handoff.js';
import { localizeEventData, localizeEventType } from '../../src/reports/summary.js';
export interface VariableData { variables: ManagedVariables; etag: string | null }
export interface ProjectData { project: ProjectDefinition; files: { path: string; etag: string }[]; localConfiguration: { modelKeysConfigured: Record<string, boolean> } }
export interface RunSummary { runId: string; status: 'running' | 'completed'; result?: RunResult }
export interface ScriptRow { caseId: string; versions: CandidateVersion[]; activeForGroups: string[]; activeStandalone: boolean; active?: { selection: VersionSelection; strategy: 'direct' | 'validated'; activatedAt: string; validationRunId?: string } }
export class APIError extends Error { constructor(message: string, readonly status: number) { super(message); } }
async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new APIError(response.status === 409 && (path === '/files' || path === '/settings') ? '文件已被其他操作修改，请重新载入后再保存。' : value.error ?? '请求失败，请重试。', response.status);
  return value;
}
export const api = {
  variables: () => request<VariableData>('/variables'),
  saveVariables: (variables: ManagedVariables, expectedEtag: string | null) => request<{ etag: string }>('/variables', 'PUT', { variables, expectedEtag }),
  project: () => request<ProjectData>('/project'),
  file: (path: string) => request<{ content: string; etag: string }>(`/files?path=${encodeURIComponent(path)}`),
  saveFile: (path: string, content: string, expectedEtag: string | null) => request<{ etag: string }>('/files', 'PUT', { path, content, expectedEtag }),
  previewCaseDeletion: (ids: string[]) => request<{ revision: string; cases: { id: string; name: string }[] }>('/cases/deletion-preview', 'POST', { ids }),
  deleteCases: (ids: string[], revision: string) => request<{ deleted: string[] }>('/cases/delete', 'POST', { ids, revision }),
  previewGroupDeletion: (id: string) => request<{ revision: string; group: { id: string; name: string } }>('/groups/deletion-preview', 'POST', { id }),
  deleteGroup: (id: string, revision: string) => request<{ deleted: string }>('/groups/delete', 'POST', { id, revision }),
  start: (value: RunRequest) => request<{ runId: string }>('/runs', 'POST', value),
  runs: () => request<RunSummary[]>('/runs'), run: (id: string) => request<RunResult>(`/runs/${encodeURIComponent(id)}`),
  cancel: (id: string) => request(`/runs/${encodeURIComponent(id)}/cancel`, 'POST', {}),
  scripts: () => request<{ cases: ScriptRow[] }>('/scripts'),
  bindings: (values: VersionSelection[]) => request<(string | null)[]>('/scripts/bindings', 'POST', values),
  migrate: (value: VersionSelection) => request<CandidateVersion>('/scripts/migrate', 'POST', value),
  validate: (values: VersionSelection[]) => request<RunResult[]>('/scripts/validate', 'POST', values),
  activate: (selections: VersionSelection[], strategy: 'direct' | 'validated') => request<ActivationResult[]>('/scripts/activate', 'POST', { selections, strategy }),
  candidate: (value: { caseId: string; source: string; fingerprint: string; dependencies: string[]; sourceRunId: string; mode: 'script' | 'hybrid'; requiredSecrets?: string[] }) => request<CandidateVersion>('/scripts/candidates', 'POST', value),
  handoffs: () => request<{ handoffs: HandoffEntry[] }>('/handoffs'), handoff: (id: string, action: 'resume' | 'cancel') => request(`/handoffs/${encodeURIComponent(id)}/${action}`, 'POST', {}),
  inputSecret: (alias: string, value?: string) => request('/settings/input-secret', 'PUT', { alias, value }),
  settings: (value: unknown) => request<{ etag?: string }>('/settings', 'PUT', value),
};
export interface EntitySource { path: string; etag: string | null; content?: string; inline?: 'cases' | 'groups' }
export async function entitySource(data: ProjectData, kind: 'cases' | 'groups', id: string): Promise<EntitySource> {
  for (const entry of data.files.filter((file) => file.path.startsWith(`${kind}/`) && /\.ya?ml$/.test(file.path))) {
    const file = await api.file(entry.path);
    if ((parse(file.content) as { id?: string })?.id === id) return { path: entry.path, etag: file.etag, content: file.content };
  }
  const config = data.files.find((file) => /^autotest\.ya?ml$/.test(file.path));
  if (config) {
    const file = await api.file(config.path); const value = parse(file.content) as Record<string, unknown>;
    if (value[kind] && !Array.isArray(value[kind])) return { path: config.path, etag: file.etag, content: file.content, inline: kind };
  }
  return { path: `${kind}/${id}.yaml`, etag: null };
}
export function entityText(source: EntitySource, value: { id: string }): string {
  if (!source.inline) return stringify(value);
  const config = parse(source.content ?? '') as Record<string, Record<string, unknown>>;
  config[source.inline] = { ...config[source.inline], [value.id]: value };
  return stringify(config);
}
export const statusText = { passed: '通过', failed: '失败', error: '执行异常', blocked: '前置阻塞', skipped: '跳过', pending: '待确认', cancelled: '已取消' };
export function eventStream(runId: string, receive: (event: RuntimeEvent) => void, failed: () => void): () => void {
  const key = `events:${runId}`; let seq = Number(sessionStorage.getItem(key) ?? 0);
  const stream = new EventSource(`/api/runs/${encodeURIComponent(runId)}/events?after=${seq}`);
  const listener = (event: Event) => { const value = JSON.parse((event as MessageEvent<string>).data) as RuntimeEvent; if (value.seq > seq) { seq = value.seq; sessionStorage.setItem(key, String(seq)); receive({ ...value, type: localizeEventType(value.type), data: localizeEventData(value.data) as RuntimeEvent['data'] }); } };
  for (const type of ['run.started', 'run.completed', 'case.started', 'case.completed', 'step', 'action', 'assertion', 'handoff', 'log', 'repair.started', 'repair.completed', 'candidate.unavailable', 'artifact.error']) stream.addEventListener(type, listener);
  stream.onerror = failed;
  return () => stream.close();
}
