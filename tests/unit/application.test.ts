import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApplication } from '../../src/app/composition.js';
import { isSecretPath } from '../../src/project/paths.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dependencyFingerprint } from '../../src/scripts/activation.js';
import { runCase } from '../../src/engine/case-runner.js';
import { CaseSchema } from '../../src/domain/definitions.js';
import type { CaseContext } from '../../src/domain/execution.js';
import { temporaryProject } from '../support/project.js';

describe('application security and configuration', () => {
  it('resolves env before write-only local keys and exposes presence only', async () => {
    const temp = await temporaryProject();
    try {
      await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:1\nmodels:\n  local:\n    adapter: compatible\n    baseURL: https://example.test/v1\n    model: test\n    apiKeyEnv: LOCAL_KEY\n  vision:\n    adapter: compatible\n    baseURL: https://vision.example.test/v1\n    model: vision-test\n');
      const application = await createApplication(temp.root, { env: { LOCAL_KEY: 'env-test-value' } });
      await application.setLocalKey('local', 'local-test-value');
      await application.setLocalKey('vision', 'vision-test-value');
      const project = await application.loadProject();
      expect(await application.resolveModelKey('local', project)).toBe('env-test-value');
      expect(await application.resolveModelKey('vision', project)).toBe('vision-test-value');
      expect(await application.modelKeyStatus()).toMatchObject({ local: true, vision: true });
      const serializedProject = JSON.stringify(project);
      for (const secret of ['env-test-value', 'local-test-value', 'vision-test-value']) {
        expect(serializedProject).not.toContain(secret);
      }
      expect(await readFile(join(temp.root, '.autotest/local-config/keys.json'), 'utf8')).toContain('local-test-value');
      await application.deleteLocalKey('local');
      expect(await application.resolveModelKey('local', project)).toBe('env-test-value');
      await application.close();
    } finally { await temp.dispose(); }
  });

  it('defaults to SiliconFlow and permits its apiKey-only root fallback at call time', async () => {
    const temp = await temporaryProject();
    try {
      await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:1\n');
      // Synthetic temporary fixture; the workspace root key.json is never opened by this test.
      await writeFile(join(temp.root, 'key.json'), JSON.stringify({ apiKey: 'fixture-fallback', ignoredSecret: 'must-not-send' }));
      const application = await createApplication(temp.root, { env: {} });
      const project = await application.loadProject();
      expect(project.models.siliconflow).toMatchObject({ baseURL: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4.1-Flash', vision: true });
      expect(await application.resolveModelKey('siliconflow', project)).toBe('fixture-fallback');
      expect(application.redact({ message: 'fixture-fallback' })).toEqual({ message: '[REDACTED]' });
      expect(JSON.stringify(project)).not.toContain('fixture-fallback');
      await application.close();
    } finally { await temp.dispose(); }
  });

  it('classifies root fallback and local configuration files as secrets', () => {
    expect(isSecretPath('key.json')).toBe(true);
    expect(isSecretPath('.autotest/local-config/keys.json')).toBe(true);
  });

  it('tracks queued runs, shares concurrency, cancels pending work, and persists completed results', async () => {
    const temp = await temporaryProject();
    try {
      await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:1\ncases:\n  one:\n    id: one\n    name: One\n    mode: steps\n    steps: [{type: assert, kind: url, matches: ".*"}]\n');
      let active = 0; let maximum = 0; let release!: () => void;
      const started = new Promise<void>((done) => { release = done; });
      const application = await createApplication(temp.root, { execute: async ({ snapshot, control }) => { active++; maximum = Math.max(maximum, active); await started; active--; return { runId: snapshot.runId, cases: [], errors: control.signal.aborted ? ['cancelled'] : [], groupIssues: [] }; } });
      const first = await application.run({ standalone: true });
      const second = await application.run({ standalone: true });
      expect((await application.listRuns()).map((item) => item.status)).toEqual(['running', 'running']);
      expect(application.cancelRun(second.runId)).toBe(true);
      release(); await first.completion; await second.completion;
      expect(maximum).toBe(1);
      expect((await application.getRun(second.runId))?.errors).toEqual(['cancelled']);
      expect((await application.events(first.runId)).map((event) => event.type)).toEqual(['run.started', 'run.completed']);
      expect(await application.reportPath(first.runId)).toContain(first.runId);
      await application.close();
      const reopened = await createApplication(temp.root);
      expect((await reopened.listRuns()).length).toBe(2);
      expect((await reopened.getRun(first.runId))?.runId).toBe(first.runId);
      await expect(reopened.getRun('../outside')).rejects.toThrow('Invalid local run ID');
      await reopened.close();
    } finally { await temp.dispose(); }
  });

  it('does not enqueue a run whose preparation finishes after close begins', async () => {
    const temp = await temporaryProject();
    try {
      await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:1\ncases:\n  one:\n    id: one\n    name: One\n    mode: steps\n    steps: [{type: assert, kind: url, matches: ".*"}]\n');
      let release!: () => void;
      let markStarted!: () => void;
      const started = new Promise<void>((done) => { markStarted = done; });
      const prepareGate = new Promise<void>((done) => { release = done; });
      let executions = 0;
      const application = await createApplication(temp.root, {
        prepare: async () => { markStarted(); await prepareGate; return new Map(); },
        execute: async ({ snapshot }) => { executions++; return { runId: snapshot.runId, cases: [], errors: [], groupIssues: [] }; },
      });
      const pendingRun = application.run({ standalone: true });
      await started;
      const closing = application.close();
      release();
      await closing;
      const outcome = await pendingRun.then(async (run) => { await run.completion; return 'enqueued'; }, () => 'rejected');
      expect(outcome).toBe('rejected');
      expect(executions).toBe(0);
      expect(await application.listRuns()).toEqual([]);
      await expect(application.validateVersions([])).rejects.toThrow('Application is closed');
      await expect(application.activateVersions([], 'direct')).rejects.toThrow('Application is closed');
    } finally { await temp.dispose(); }
  });

  it('drains an admitted validated activation before close returns', async () => {
    const temp = await temporaryProject();
    try {
      await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:1\ncases:\n  one:\n    id: one\n    name: One\n    mode: steps\n    steps: [{type: assert, kind: url, matches: ".*"}]\ngroups:\n  g:\n    id: g\n    name: G\n    cases: [one]\n');
      let release!: () => void;
      let markLoad!: () => void;
      const loadStarted = new Promise<void>((done) => { markLoad = done; });
      const loadGate = new Promise<void>((done) => { release = done; });
      let executions = 0;
      const application = await createApplication(temp.root, { execute: async ({ snapshot, selection, control }) => {
        executions++;
        const status = control.signal.aborted ? 'cancelled' : 'passed';
        return { runId: snapshot.runId, errors: [], groupIssues: [], cases: [{
          executionId: 'validation-execution', groupId: selection?.groupId ?? '', caseId: selection?.caseId ?? '', mode: 'validate', status,
          cleanup: { status: 'passed', errors: [] }, assertions: [{ status: 'passed', evidence: null }], artifacts: [], usage: { inputTokens: 0, outputTokens: 0 },
          modelCalls: 0, startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), activeMs: 0, handoffMs: 0, sourceVersion: selection?.version,
        }] };
      } });
      const project = await application.loadProject();
      const fingerprint = await dependencyFingerprint(project, { caseId: 'one', groupId: 'g' });
      const candidate = await application.versions.create({ caseId: 'one', source: "export default async ctx => { await ctx.assert({kind:'url',matches:'.*'}); return null; };", fingerprint, sourceRunId: 'fixture', mode: 'script', dependencies: [] });
      const repositoryLoad = application.repository.load.bind(application.repository);
      application.repository.load = async () => { markLoad(); await loadGate; return project; };
      const activation = application.activateVersions([{ caseId: 'one', groupId: 'g', version: candidate.version }], 'validated');
      await loadStarted;
      let closeFinished = false;
      const closing = application.close().then(() => { closeFinished = true; });
      await new Promise<void>((done) => setImmediate(done));
      expect(closeFinished).toBe(false);
      release();
      const outcomes = await activation;
      await closing;
      expect(outcomes[0]?.enabled).toBe(false);
      expect(executions).toBe(1);
      expect(await application.versions.active('one', fingerprint)).toBeUndefined();
      application.repository.load = repositoryLoad;
    } finally { await temp.dispose(); }
  });

  it('obeys per-case summary switches and omits credential values from summaries', async () => {
    const controller = new AbortController();
    const context = { runId: 'logging', executionId: 'e', pageId: 'p', vars: { password: 'do-not-log' }, groupVars: {}, signal: controller.signal, tools: { execute: async () => ({ status: 'passed' }) }, assert: async () => ({ status: 'passed', evidence: null }), emit: () => undefined } as unknown as CaseContext;
    const definition = CaseSchema.parse({ id: 'one', name: 'One', mode: 'steps', logging: { success: true, failure: false }, steps: [{ type: 'script', ref: 'scripts/fixed/log.ts' }] });
    const result = await runCase(definition, { mode: 'model' }, { context, runFixedScript: async (_ref, ctx) => { await ctx.tools.execute({ op: 'type', target: { element: { by: 'label', value: 'Password' } }, valueRef: 'password', secret: true }); await ctx.assert({ kind: 'url', matches: '.*' }); return null; } });
    expect(result.status).toBe('passed');
    expect(result.executionSummary?.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.executionSummary)).not.toContain('do-not-log');
    const failure = await runCase(definition, { mode: 'model' }, { context, runFixedScript: async () => { throw new Error('do-not-log'); } });
    expect(failure.status).toBe('error');
    expect(failure.executionSummary).toBeUndefined();
  });

  it('keeps a failed replay authoritative while repairing in a fresh session', async () => {
    const temp = await temporaryProject();
    const server = createServer((_request, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ choices: [{ message: { content: 'The recorded URL assertion is stale.' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })); });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      await writeFile(join(temp.root, 'autotest.config.ts'), `export default {baseURL:'http://127.0.0.1:1',timeouts:{assertion:1000},models:{test:{adapter:'compatible',baseURL:${JSON.stringify(baseURL)},model:'test'}},defaultModel:'test',repair:{enabled:true,maxAttempts:1,allowSideEffects:true},cases:{one:{id:'one',name:'One',mode:'steps',allowReplaySideEffects:true,steps:[{type:'assert',kind:'url',matches:'.*'}]}},groups:{g:{id:'g',name:'G',session:'shared',cases:['one'],repair:{enabled:true,maxAttempts:1,allowSideEffects:true}}}};`);
      const application = await createApplication(temp.root);
      const fingerprint = await dependencyFingerprint(await application.loadProject(), { caseId: 'one', groupId: 'g' });
      const candidate = await application.versions.create({ caseId: 'one', source: "export default async ctx => { await ctx.assert({kind:'url',matches:'intentionally-stale'}); return null; };", fingerprint, sourceRunId: 'fixture', mode: 'script', dependencies: [] });
      expect((await application.activateVersions([{ caseId: 'one', groupId: 'g', version: candidate.version }], 'direct'))[0]?.enabled).toBe(true);
      const result = await (await application.run({ groupIds: ['g'], mode: 'replay' })).completion;
      expect(result.cases[0]?.status).toBe('failed');
      expect(result.repairs?.[0]).toMatchObject({ attempt: { status: 'passed', parentExecutionId: result.cases[0]?.executionId } });
      expect(result.repairs?.[0]?.candidate?.sourceExecutionId).toBe(result.cases[0]?.executionId);
      await application.close();
    } finally { await new Promise<void>((done) => server.close(() => done())); await temp.dispose(); }
  }, 30_000);
});
