import { test as base, expect } from '@playwright/test';
import { createServer as createViteServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { temporaryProject } from '../support/project.js';
import { createApplication } from '../../src/app/composition.js';
import { createServer } from '../../src/server/app.js';
import { ProjectRepository } from '../../src/project/repository.js';

export const test = base.extend<{ projectRoot: string; uiURL: string }>({
  projectRoot: async ({}, use) => {
    const temp = await temporaryProject();
    await mkdir(join(temp.root, 'scripts/fixed'), { recursive: true });
    await writeFile(join(temp.root, 'scripts/fixed/login.ts'), 'export default async () => null;');
    await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\n');
    try { await use(temp.root); } finally { await temp.dispose(); }
  },
  uiURL: async ({ projectRoot }, use) => {
    const app = await createApplication(projectRoot, { execute: async ({ snapshot, selection }) => {
      if (!selection) return { runId: snapshot.runId, cases: [], errors: [], groupIssues: [] };
      const definition = snapshot.project.cases[selection.caseId]!;
      const source = definition.mode === 'steps' ? definition.steps.map((step) => step.type === 'script' ? snapshot.scripts[step.ref] ?? '' : '').join('\n') : '';
      const passed = !source.includes('always-fail');
      return { runId: snapshot.runId, cases: [{ executionId: 'validation', groupId: selection.groupId ?? '', caseId: selection.caseId, mode: 'validate', sourceVersion: selection.version, status: passed ? 'passed' : 'failed', ...(passed ? {} : { reason: 'candidate rejected' }), cleanup: { status: 'passed', errors: [] }, assertions: [{ status: passed ? 'passed' : 'failed', evidence: passed ? 'saved' : 'candidate rejected' }], artifacts: [], usage: { inputTokens: 0, outputTokens: 0 }, modelCalls: 0, startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), activeMs: 1, handoffMs: 0 }], errors: [], groupIssues: [] };
    } });
    const api = await createServer(app, { port: 0 });
    const vite = await createViteServer({ configFile: false, root: resolve('web'), server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: api.url, changeOrigin: true, configure(proxy) { proxy.on('proxyReq', (request) => request.setHeader('origin', api.url)); } } } }, esbuild: { jsx: 'automatic' } });
    await vite.listen();
    try { await use(vite.resolvedUrls!.local[0]!); } finally { await vite.close(); await api.close(); await app.close(); }
  },
});
export { expect, ProjectRepository };
