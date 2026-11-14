import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '../../src/server/app.js';
import type { ApplicationService } from '../../src/app/service.js';
import { ApplicationService as RealApplicationService, RunSelectionError } from '../../src/app/service.js';
import { dependencyFingerprint } from '../../src/scripts/activation.js';
import { createApplication } from '../../src/app/composition.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryProject } from '../support/project.js';

const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

function application() {
  const run = { runId: 'run-1', cases: [], errors: [], groupIssues: [] };
  const service = {
    root: process.cwd(),
    repository: { readFile: vi.fn(async () => ({ content: 'safe', etag: '"etag-1"' })), writeFile: vi.fn(async () => ({ etag: '"etag-2"' })) },
    versions: { list: vi.fn(async () => []) },
    handoffs: { list: vi.fn(() => []), resume: vi.fn(), cancel: vi.fn() },
    loadProject: vi.fn(async () => ({ root: process.cwd(), baseURL: 'http://127.0.0.1', cases: {}, groups: {}, models: {}, maxGroups: 2, maxCases: 4, timeouts: {}, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } })),
    run: vi.fn(async () => ({ runId: 'run-1', completion: Promise.resolve(run) })),
    listRuns: vi.fn(async () => [{ runId: 'run-1', status: 'completed', result: run }]),
    getRun: vi.fn(async (id: string) => id === 'run-1' ? run : undefined),
    cancelRun: vi.fn(() => true),
    events: vi.fn(async (_id: string, after = 0) => after < 1 ? [{ seq: 1, runId: 'run-1', at: new Date().toISOString(), type: 'step', data: { step: 1 } }] : []),
    validateVersions: vi.fn(async () => []), activateVersions: vi.fn(async () => []),
    setLocalKey: vi.fn(async () => undefined), modelKeyStatus: vi.fn(async () => ({ primary: true })),
    reportPath: vi.fn(async () => process.cwd()), close: vi.fn(async () => undefined),
  };
  return service;
}

async function start(service = application()) {
  const server = await createServer(service as unknown as ApplicationService, { port: 0 });
  servers.push(server);
  return { server, service, request: (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (init?.method && init.method !== 'GET' && !headers.has('origin')) headers.set('origin', server.url);
    return fetch(`${server.url}${path}`, { ...init, headers });
  } };
}

describe('local API', () => {
  it('migrates a historical password without changing its source version and checks a local binding', async () => {
    const project = await temporaryProject();
    await writeFile(join(project.root, 'autotest.yaml'), `baseURL: http://127.0.0.1
inputProfiles:
  fixture:
    secrets: { recordedSecret1: { local: qa_password } }
cases:
  one: { id: one, name: One, mode: steps, steps: [{ type: assert, kind: url, matches: '.*' }] }
`);
    const service = await createApplication(project.root);
    const server = await createServer(service, { port: 0 });
    const request = (path: string, body: unknown, method = 'POST') => fetch(server.url + path, {
      method, headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      const caseId = 'one';
      const sourceRunId = 'historical-fixture';
      const historical = await service.versions.create({
        caseId, source: 'export default () => null;', mode: 'hybrid', sourceRunId, dependencies: [],
        fingerprint: await dependencyFingerprint(await service.loadProject(), { caseId }),
      });
      const dir = await service.runDir(sourceRunId);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'result.json'), JSON.stringify({ runId: sourceRunId, cases: [{ caseId, executionId: 'recorded',
        operationRecord: { operations: [{ stepIndex: 0, seq: 1, pageId: 'recorded-page', replayable: false, outcome: { status: 'passed' },
          action: { op: 'unsupported', actionName: 'type', reason: 'secret input has no safe variable reference', target: { element: { by: 'css', value: '#password' } }, blur: true },
        }] },
      }], errors: [], groupIssues: [] }));
      const response = await request('/api/scripts/migrate', { caseId, version: historical.version });
      const migrated = await response.json();
      expect(response.status, JSON.stringify(migrated)).toBe(201);
      expect(migrated).toMatchObject({ requiredSecrets: ['recordedSecret1'], mode: 'script' });
      expect(await service.versions.readSource(historical)).toBe('export default () => null;');
      const selection = { caseId, version: migrated.version, profile: 'fixture' };
      expect(await (await request('/api/scripts/bindings', [selection])).json()).toEqual([expect.stringContaining('recordedSecret1')]);
      const secret = 'local-fixture-value';
      const stored = await request('/api/settings/input-secret', { alias: 'qa_password', value: secret }, 'PUT');
      expect(stored.ok).toBe(true);
      expect(await stored.text()).not.toContain(secret);
      expect(await (await request('/api/scripts/bindings', [selection])).json()).toEqual([null]);
    } finally { await server.close(); await service.close(); await project.dispose(); }
  });

  it('runs a real temporary project through the same application service and persists results', async () => {
    const project = await temporaryProject();
    await writeFile(join(project.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1\ncases:\n  one:\n    id: one\n    name: 示例\n    mode: steps\n    steps:\n      - type: assert\n        kind: url\n        matches: example\ngroups:\n  suite:\n    id: suite\n    name: 组\n    cases: [one]\n');
    const service = new RealApplicationService(project.root, { execute: async ({ snapshot }) => ({ runId: snapshot.runId, cases: [], errors: [], groupIssues: [] }) });
    const server = await createServer(service, { port: 0 });
    try {
      for (const selection of [{ groupIds: ['missing'] }, { caseIds: ['missing'], standalone: true }, { groupIds: ['suite'], caseIds: ['missing'] }]) {
        const rejected = await fetch(`${server.url}/api/runs`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify(selection) });
        expect(rejected.status).toBe(400);
      }
      const request = await fetch(`${server.url}/api/runs`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify({ groupIds: ['suite'] }) });
      expect(request.status).toBe(202);
      const { runId } = await request.json() as { runId: string };
      await service.close();
      const persisted = await fetch(`${server.url}/api/runs/${runId}`);
      expect(persisted.status).toBe(200);
      expect(await persisted.json()).toMatchObject({ runId, cases: [], errors: [] });
      const events = await fetch(`${server.url}/api/runs/${runId}/events`);
      expect(await events.text()).toContain('run.completed');
      const blocked = await fetch(`${server.url}/api/files?path=key.json`);
      expect(blocked.status).toBe(400);
    } finally { await server.close(); await service.close(); await project.dispose(); }
  });

  it('returns 400 for duplicate run selections through the real application service', async () => {
    const project = await temporaryProject();
    await writeFile(join(project.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1\ngroups:\n  suite:\n    id: suite\n    name: Suite\n    cases: [one]\ncases:\n  one:\n    id: one\n    name: One\n    mode: natural\n    description: Inspect\n    expected: Visible\n');
    const service = new RealApplicationService(project.root, { execute: async ({ snapshot }) => ({ runId: snapshot.runId, cases: [], errors: [], groupIssues: [] }) });
    const server = await createServer(service, { port: 0 });
    try {
      const response = await fetch(`${server.url}/api/runs`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify({ groupIds: ['suite', 'suite'] }) });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: 'Duplicate selection IDs' });
      expect(await service.listRuns()).toEqual([]);
    } finally { await server.close(); await service.close(); await project.dispose(); }
  });

  it('returns a replay availability error instead of an internal server error', async () => {
    const project = await temporaryProject();
    await writeFile(join(project.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1\ncases:\n  one:\n    id: one\n    name: One\n    mode: steps\n    steps:\n      - type: assert\n        kind: url\n        matches: example\n');
    const service = await createApplication(project.root);
    const server = await createServer(service, { port: 0 });
    try {
      const response = await fetch(`${server.url}/api/runs`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify({ caseIds: ['one'], standalone: true, mode: 'replay' }) });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "No applicable active version for case 'one'" });
      expect(await service.listRuns()).toEqual([]);
    } finally { await server.close(); await service.close(); await project.dispose(); }
  });

  it('returns report attachments and preserves immutable candidate versions when editing', async () => {
    const project = await temporaryProject();
    await writeFile(join(project.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1\n');
    const service = new RealApplicationService(project.root, { execute: async ({ snapshot }) => ({ runId: snapshot.runId, cases: [], errors: [], groupIssues: [] }) });
    const server = await createServer(service, { port: 0 });
    const root = join(project.root, '.autotest/runs/run-artifact');
    await mkdir(join(root, 'artifacts'), { recursive: true });
    await writeFile(join(root, 'result.json'), JSON.stringify({ runId: 'run-artifact', cases: [{ artifacts: ['artifacts/proof.png', 'artifacts/payload.html'] }], repairs: [{ attempt: { artifacts: ['artifacts/repair-proof.png'] } }], errors: [], groupIssues: [] }));
    await writeFile(join(root, 'report.html'), '<h1>Report</h1>');
    await writeFile(join(root, 'artifacts/proof.png'), 'fixture-image');
    await writeFile(join(root, 'artifacts/repair-proof.png'), 'repair-image');
    await writeFile(join(root, 'artifacts/payload.html'), '<script>alert(1)</script>');
    try {
      const report = await fetch(`${server.url}/api/runs/run-artifact/reports/html`);
      expect(report.status).toBe(200);
      expect(report.headers.get('content-disposition')).toContain('attachment');
      expect((await fetch(`${server.url}/api/runs/run-artifact/artifacts/proof`)).status).toBe(200);
      expect((await fetch(`${server.url}/api/runs/run-artifact/artifacts/repair-proof`)).status).toBe(200);
      expect((await fetch(`${server.url}/api/runs/run-artifact/artifacts/payload`)).status).toBe(404);
      const candidate = await fetch(`${server.url}/api/scripts/candidates`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify({ caseId: 'example', source: 'export default async () => null;', mode: 'script', fingerprint: 'a'.repeat(64), dependencies: [], sourceRunId: 'run-artifact' }) });
      expect(candidate.status).toBe(201);
      expect(await candidate.json()).toMatchObject({ caseId: 'example', fingerprint: 'a'.repeat(64) });
    } finally { await server.close(); await service.close(); await project.dispose(); }
  });
  it('binds loopback and allows only same-origin browser writes', async () => {
    const { server, request } = await start();
    expect(new URL(server.url).hostname).toBe('127.0.0.1');
    const rejected = await request('/api/files', { method: 'PUT', headers: { origin: 'https://evil.test', 'content-type': 'application/json' }, body: JSON.stringify({ path: 'cases/a.yaml', content: 'x', expectedEtag: null }) });
    expect(rejected.status).toBe(403);
    expect((await fetch(`${server.url}/api/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
  });

  it('uses repository etags for file reads and writes and returns conflicts as 409', async () => {
    const { request, service } = await start();
    expect((await request('/api/files?path=cases%2Fa.yaml')).status).toBe(200);
    const saved = await request('/api/files', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'cases/a.yaml', content: 'x', expectedEtag: '"etag-1"' }) });
    expect(saved.status).toBe(200);
    expect(service.repository.writeFile).toHaveBeenCalledWith('cases/a.yaml', 'x', '"etag-1"');
    service.repository.writeFile.mockRejectedValueOnce(new Error('ETag conflict for cases/a.yaml'));
    expect((await request('/api/files', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'cases/a.yaml', content: 'y', expectedEtag: 'old' }) })).status).toBe(409);
    expect((await request('/api/files?path=..%2Fkey.json')).status).toBeGreaterThanOrEqual(400);
    expect((await request('/api/files', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'scripts/generated/a/version/script.ts', content: 'modified', expectedEtag: 'old' }) })).status).toBe(400);
  });

  it('starts and cancels runs through the application service and resumes SSE after its last event id', async () => {
    const { request, service } = await start();
    const started = await request('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ groupIds: ['g1'] }) });
    expect(started.status).toBe(202);
    expect(await started.json()).toEqual({ runId: 'run-1' });
    expect(service.run).toHaveBeenCalledWith({ groupIds: ['g1'] });
    const events = await request('/api/runs/run-1/events', { headers: { 'last-event-id': '0' } });
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    expect(await events.text()).toContain('id: 1\nevent: step');
    expect(service.events).toHaveBeenCalledWith('run-1', 0);
    const resumed = await request('/api/runs/run-1/events', { headers: { 'last-event-id': '1' } });
    expect(await resumed.text()).not.toContain('id: 1');
    expect(service.run).toHaveBeenCalledTimes(1);
    expect((await request('/api/runs/not-found/cancel', { method: 'POST' })).status).toBe(404);
    expect((await request('/api/runs/run-1/cancel', { method: 'POST' })).status).toBe(409);
  });

  it('keeps settings secrets write-only', async () => {
    const { request, service } = await start();
    const updated = await request('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId: 'primary', apiKey: 'DO_NOT_ECHO_THIS' }) });
    expect(updated.status).toBe(200);
    expect(await updated.text()).not.toContain('DO_NOT_ECHO_THIS');
    expect(service.setLocalKey).toHaveBeenCalledWith('primary', 'DO_NOT_ECHO_THIS');
    const project = await request('/api/project');
    expect(await project.text()).not.toContain('DO_NOT_ECHO_THIS');
    service.setLocalKey.mockClear();
    expect((await request('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId: 'primary', apiKey: '' }) })).status).toBe(200);
    expect(service.setLocalKey).not.toHaveBeenCalled();
  });

  it('saves public settings through the versioned project file', async () => {
    const { request, service } = await start();
    const response = await request('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'autotest.yaml', content: 'baseURL: http://127.0.0.1:5000', expectedEtag: '"etag-1"' }) });
    expect(response.status).toBe(200);
    expect(service.repository.writeFile).toHaveBeenCalledWith('autotest.yaml', 'baseURL: http://127.0.0.1:5000', '"etag-1"');
  });

  it('saves the authoritative TypeScript project config with an etag and reloads it', async () => {
    const project = await temporaryProject();
    await writeFile(join(project.root, 'autotest.config.ts'), "export default { baseURL: 'http://127.0.0.1:5000' };\n");
    const service = new RealApplicationService(project.root, { execute: async ({ snapshot }) => ({ runId: snapshot.runId, cases: [], errors: [], groupIssues: [] }) });
    const server = await createServer(service, { port: 0 });
    try {
      const source = await fetch(`${server.url}/api/files?path=autotest.config.ts`);
      expect(source.status).toBe(200);
      const { etag } = await source.json() as { etag: string };
      const saved = await fetch(`${server.url}/api/settings`, { method: 'PUT', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify({ path: 'autotest.config.ts', content: "export default { baseURL: 'http://127.0.0.1:5678' };\n", expectedEtag: etag }) });
      expect(saved.status).toBe(200);
      expect((await service.loadProject()).baseURL).toBe('http://127.0.0.1:5678');
    } finally { await server.close(); await service.close(); await project.dispose(); }
  });

  it('rejects invalid input without attempting a run', async () => {
    const { request, service } = await start();
    const response = await request('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ groupIds: 'g1' }) });
    expect(response.status).toBe(400);
    expect(service.run).not.toHaveBeenCalled();
    service.run.mockRejectedValueOnce(new RunSelectionError('Unknown group'));
    expect((await request('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ groupIds: ['removed-during-save'] }) })).status).toBe(400);
  });

  it('closes an open event stream when the server shuts down', async () => {
    const service = application();
    service.listRuns.mockResolvedValue([{ runId: 'run-1', status: 'running', result: { runId: 'run-1', cases: [], errors: [], groupIssues: [] } }]);
    const { server, request } = await start(service);
    const response = await request('/api/runs/run-1/events');
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await server.close();
    await reader.cancel();
  });
});
