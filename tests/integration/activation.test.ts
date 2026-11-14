import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GroupSchema, ProjectSchema, type ProjectDefinition } from '../../src/domain/definitions.js';
import type { CaseContext, CaseResult, RunResult } from '../../src/domain/execution.js';
import { runCase } from '../../src/engine/case-runner.js';
import { runFixedScript } from '../../src/scripts/loader.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { activateBatch, dependencyFingerprint, validateBatch, type ActivationDependencies } from '../../src/scripts/activation.js';
import { VersionStore, type VersionSelection } from '../../src/scripts/versions.js';
import { temporaryProject } from '../support/project.js';

const projects: Array<Awaited<ReturnType<typeof temporaryProject>>> = [];
afterEach(async () => { await Promise.all(projects.splice(0).map((p) => p.dispose())); });
function barrier() { let release!: () => void; const promise = new Promise<void>((resolve) => { release = resolve; }); return { promise, release }; }
function result(selection: VersionSelection, changes: Partial<CaseResult> = {}): RunResult {
  return { runId: 'validation-run', errors: [], groupIssues: [], cases: [{ executionId: 'execution', groupId: selection.groupId ?? '', caseId: selection.caseId, mode: 'validate', status: 'passed', cleanup: { status: 'passed', errors: [] }, assertions: [{ status: 'passed', evidence: null }], artifacts: [], usage: { inputTokens: 7, outputTokens: 3 }, modelCalls: 1, startedAt: '', endedAt: '', activeMs: 0, handoffMs: 0, sourceVersion: selection.version, ...changes }] };
}
async function fixture(ids = ['c']) {
  const temporary = await temporaryProject(); projects.push(temporary);
  const { root } = temporary;
  await mkdir(join(root, 'scripts/fixed'), { recursive: true });
  await writeFile(join(root, 'scripts/fixed/helper.ts'), 'export const value = 1;');
  await writeFile(join(root, 'scripts/fixed/prepare.ts'), "import { value } from './helper.js'; export default (ctx: any) => { ctx.vars.prepared = value; return null; };");
  await writeFile(join(root, 'scripts/fixed/cleanup.ts'), 'export default (ctx: any) => { ctx.vars.cleaned = true; return null; };');
  const project = ProjectSchema.parse({ root, baseURL: 'http://localhost:3000', repair: { enabled: true, maxAttempts: 2, allowSideEffects: true }, cases: Object.fromEntries(ids.map((id) => [id, { id, name: id, mode: 'steps', beforeEach: [{ ref: 'scripts/fixed/prepare.ts' }], cleanup: [{ ref: 'scripts/fixed/cleanup.ts' }], steps: [{ type: 'assert', kind: 'url', matches: 'ok' }] }])), groups: { g: GroupSchema.parse({ id: 'g', name: 'group', cases: ids, beforeEach: [{ ref: 'scripts/fixed/prepare.ts' }], repair: { enabled: true } }) } });
  const store = new VersionStore(root);
  const deps: ActivationDependencies = { store, loadProject: async () => structuredClone(project), execute: async (_snapshot, selection) => result(selection) };
  async function candidate(caseId = 'c', source = 'export default async (ctx: any) => { await ctx.assert({kind:"url", matches:"ok"}); return null; };', groupId: string | undefined = 'g') {
    const selection = { caseId, ...(groupId ? { groupId } : {}) };
    const fingerprint = await dependencyFingerprint(project, selection);
    const version = await store.create({ caseId, source, fingerprint, sourceRunId: 'source-run', mode: 'hybrid', dependencies: [] });
    return { ...selection, version: version.version };
  }
  return { root, project, store, deps, candidate };
}

describe('version activation', () => {
  it('collects hybrid AI assertions and aggregate usage once inside a generated script', async () => {
    const { deps, candidate } = await fixture();
    const selection = await candidate('c', `import { executeReplayProgram } from 'autotest/runtime';
      export default async ctx => {
        await executeReplayProgram(ctx, [
          { type: 'ai', instruction: 'dynamic part', reason: 'dynamic' },
          { type: 'action', action: { op: 'assert', assertion: { kind: 'url', matches: 'ok' } } },
        ]);
        return null;
      }`);
    deps.execute = async (snapshot, selected) => {
      const ctx: CaseContext = { context: {} as CaseContext['context'], page: {} as CaseContext['page'], runId: snapshot.id, executionId: 'e', pageId: 'p', vars: {}, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => null }, assert: async (assertion) => ({ status: 'passed', evidence: assertion.kind === 'semantic' ? { usage: { inputTokens: 2, outputTokens: 1 }, modelCalls: 1 } : null }), handoff: async () => undefined, emit: () => undefined,
        replay: { runAI: async (_instruction, context) => {
          const assertion = await context.assert({ kind: 'semantic', expected: 'ready' });
          return { assertions: [{ ...assertion }], plan: { instruction: 'dynamic part' }, usage: { inputTokens: 7, outputTokens: 3 }, modelCalls: 2 };
        } },
      };
      const item = await runCase(snapshot.project.cases.c!, { mode: 'validate', sourceVersion: selected.version }, { context: ctx, runFixedScript: (ref, context) => runFixedScript(snapshot, ref, context) });
      return { runId: snapshot.id, cases: [item], errors: [], groupIssues: [] };
    };
    const item = (await validateBatch([selection], deps))[0]!.cases[0]!;
    expect(item.status).toBe('passed');
    expect(item.assertions).toHaveLength(2);
    expect(item.modelCalls).toBe(2);
    expect(item.usage).toEqual({ inputTokens: 7, outputTokens: 3 });
    expect(item.plans).toContainEqual({ instruction: 'dynamic part' });
  });

  it.each(['passed', 'failed', 'pending'] as const)('collects each nested script assertion once with %s status and semantic usage', async (status) => {
    const { deps, candidate } = await fixture();
    const selection = await candidate();
    deps.execute = async (snapshot, selected) => {
      const ctx = { context: {}, page: {}, runId: snapshot.id, executionId: 'e', pageId: 'p', vars: {}, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => null }, assert: async () => ({ status, evidence: { usage: { inputTokens: 7, outputTokens: 3 }, modelCalls: 1 } }), handoff: async () => undefined, emit: () => undefined } as unknown as CaseContext;
      const item = await runCase(snapshot.project.cases.c!, { mode: 'validate', sourceVersion: selected.version }, { context: ctx, runFixedScript: (ref, context) => runFixedScript(snapshot, ref, context) });
      return { runId: snapshot.id, cases: [item], errors: [], groupIssues: [] };
    };
    const item = (await validateBatch([selection], deps))[0]!.cases[0]!;
    expect(item.assertions.map((assertion) => assertion.status)).toEqual([status]);
    expect(item.status).toBe(status);
    expect(item.usage).toEqual({ inputTokens: 7, outputTokens: 3 });
    expect(item.modelCalls).toBe(1);
  });
  it('directly enables a pinned version without executing or claiming validation', async () => {
    const { root, store, deps, candidate } = await fixture();
    const selection = await candidate();
    deps.execute = async () => { throw new Error('direct must not execute'); };
    expect(await activateBatch([selection], 'direct', deps)).toEqual([{ selection, enabled: true }]);
    const version = await store.get(selection);
    expect(await store.active('c', version.fingerprint)).toEqual(version);
    const pointer = JSON.parse(await readFile(join(root, 'scripts/generated/c/active.json'), 'utf8'));
    expect(pointer).toMatchObject({ selection, strategy: 'direct', dependencyFingerprint: version.fingerprint });
    expect(pointer).not.toHaveProperty('validationRunId');
  });

  it('enables only a complete passing validation and preserves successful partial selections', async () => {
    const ids = ['passed', 'failed', 'pending', 'cleanup', 'cancelled', 'no-assertions', 'run-error', 'group-error', 'throw'];
    const { store, deps, candidate } = await fixture(ids);
    const selections = await Promise.all(ids.map((id) => candidate(id)));
    deps.execute = async (_snapshot, selection) => {
      if (selection.caseId === 'throw') throw new Error('executor failed');
      const run = result(selection);
      const item = run.cases[0]!;
      if (['failed', 'pending', 'cancelled'].includes(selection.caseId)) item.status = selection.caseId as CaseResult['status'];
      if (selection.caseId === 'cleanup') item.cleanup = { status: 'error', errors: ['cleanup failed'] };
      if (selection.caseId === 'no-assertions') item.assertions = [];
      if (selection.caseId === 'run-error') run.errors.push('run failed');
      if (selection.caseId === 'group-error') run.groupIssues.push({ groupId: 'g', phase: 'teardown', message: 'teardown failed' });
      return run;
    };
    const outcomes = await activateBatch(selections, 'validated', deps);
    expect(outcomes.map((item) => item.enabled)).toEqual([true, false, false, false, false, false, false, false, false]);
    for (const selection of selections) expect(Boolean(await store.active(selection.caseId, (await store.get(selection)).fingerprint))).toBe(selection.caseId === 'passed');
  });

  it('validation alone executes snapshot preconditions, candidate assertions and cleanup with repair disabled', async () => {
    const { project, store, deps, candidate } = await fixture();
    const selection = await candidate();
    const vars: CaseContext['vars'] = {};
    deps.execute = async (snapshot, selected, options) => {
      expect(options).toEqual({ mode: 'validate', repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } });
      expect(snapshot.project.repair.enabled).toBe(false);
      expect(snapshot.project.groups.g!.repair.enabled).toBe(false);
      const ctx = { context: {}, page: {}, runId: snapshot.id, executionId: 'e', pageId: 'p', vars, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => null }, assert: async () => ({ status: 'passed', evidence: null }), handoff: async () => undefined, emit: () => undefined } as unknown as CaseContext;
      const item = await runCase(snapshot.project.cases.c!, { mode: 'validate', sourceVersion: selected.version }, { context: ctx, groupBeforeEach: snapshot.project.groups.g!.beforeEach, runFixedScript: (ref, context) => runFixedScript(snapshot, ref, context), assertSemantic: async () => ({ status: 'passed', evidence: { usage: { inputTokens: 7, outputTokens: 3 }, modelCalls: 1 } }) });
      return { runId: snapshot.id, cases: [item], errors: [], groupIssues: [] };
    };
    const runs = await validateBatch([selection], deps);
    expect(vars).toMatchObject({ prepared: 1, cleaned: true });
    expect(runs[0]!.cases[0]!.assertions).toHaveLength(1);
    expect(runs[0]!.cases[0]!.status).toBe('passed');
    expect(await store.active('c', await dependencyFingerprint(project, selection))).toBeUndefined();
    expect(project.repair.enabled).toBe(true);
  });

  it.each(['dependency', 'source', 'case', 'group'])('refuses stale validation after %s changes', async (change) => {
    const { root, project, store, deps, candidate } = await fixture();
    const selection = await candidate();
    const started = barrier(); const gate = barrier();
    deps.execute = async (_snapshot, selected) => { started.release(); await gate.promise; return result(selected); };
    const activation = activateBatch([selection], 'validated', deps);
    await started.promise;
    if (change === 'dependency') await writeFile(join(root, 'scripts/fixed/helper.ts'), 'export const value = 2;');
    if (change === 'source') await writeFile(join(root, (await store.get(selection)).sourcePath), 'export default () => null;');
    if (change === 'case' && project.cases.c!.mode === 'steps') project.cases.c!.steps.push({ type: 'assert', kind: 'url', matches: 'changed' });
    if (change === 'group') project.groups.g!.session = 'isolated';
    gate.release();
    expect(await activation).toEqual([{ selection, enabled: false, reason: 'source_changed' }]);
  });

  it('rejects dependency bytes changed only while capturing the validation snapshot', async () => {
    const { root, store, deps, candidate } = await fixture();
    const selection = await candidate();
    const helper = join(root, 'scripts/fixed/helper.ts');
    deps.createSnapshot = async (project, runId, ...rest) => {
      if (runId.startsWith('validate-')) await writeFile(helper, 'export const value = 2;');
      try { return await createSnapshot(project, runId, ...rest); }
      finally { if (runId.startsWith('validate-')) await writeFile(helper, 'export const value = 1;'); }
    };
    expect(await activateBatch([selection], 'validated', deps)).toEqual([{ selection, enabled: false, reason: 'source_changed' }]);
    expect(await store.active('c', (await store.get(selection)).fingerprint)).toBeUndefined();
  });

  it('captures original script-step dependencies without executing them as extra preconditions', async () => {
    const { root, project, deps, candidate } = await fixture();
    await writeFile(join(root, 'scripts/fixed/business.ts'), 'export default ctx => { ctx.vars.businessCalls = (ctx.vars.businessCalls ?? 0) + 1; return null; };');
    if (project.cases.c!.mode === 'steps') project.cases.c!.steps.unshift({ type: 'script', ref: 'scripts/fixed/business.ts' });
    const selection = await candidate('c', `import { executeReplayProgram } from 'autotest/runtime';
      export default async ctx => {
        await executeReplayProgram(ctx, [
          { type: 'script', ref: { ref: 'scripts/fixed/business.ts' } },
          { type: 'action', action: { op: 'assert', assertion: { kind: 'url', matches: 'ok' } } },
        ]);
        return null;
      }`);
    const vars: CaseContext['vars'] = {};
    deps.execute = async (snapshot, selected) => {
      const ctx = { context: {}, page: {}, runId: snapshot.id, executionId: 'e', pageId: 'p', vars, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => null }, assert: async () => ({ status: 'passed', evidence: null }), handoff: async () => undefined, emit: () => undefined } as unknown as CaseContext;
      const item = await runCase(snapshot.project.cases.c!, { mode: 'validate', sourceVersion: selected.version }, { context: ctx, groupId: 'g', groupBeforeEach: snapshot.project.groups.g!.beforeEach, runFixedScript: (ref, context) => runFixedScript(snapshot, ref, context) });
      return { runId: snapshot.id, cases: [item], errors: [], groupIssues: [] };
    };
    expect(await activateBatch([selection], 'validated', deps)).toEqual([{ selection, enabled: true, validationRunId: expect.stringMatching(/^validate-/) }]);
    expect(vars.businessCalls).toBe(1);
  });

  it('serializes final fingerprint checks and pointer replacement across store instances', async () => {
    const { root, store, deps, candidate } = await fixture();
    const first = await candidate(); const second = await candidate('c', 'export default () => "second";');
    const entered = barrier(); const release = barrier();
    const held = store.withCaseLock('c', async () => { entered.release(); await release.promise; });
    await entered.promise;
    let loaded = false;
    const originalLoad = deps.loadProject;
    deps.loadProject = async () => { loaded = true; return originalLoad(); };
    const a = activateBatch([first], 'direct', deps);
    const b = activateBatch([second], 'direct', { ...deps, store: new VersionStore(root) });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(loaded).toBe(false);
    await writeFile(join(root, 'scripts/fixed/helper.ts'), 'export const value = 3;');
    release.release(); await held;
    expect((await Promise.all([a, b])).flat().map((r) => r.reason)).toEqual(['source_changed', 'source_changed']);
    expect(await store.active('c', (await store.get(first)).fingerprint)).toBeUndefined();
  });

  it('invalidates replay on dependency/group changes while auto chooses model and old versions remain readable', async () => {
    const { root, project, store, deps, candidate } = await fixture();
    const selection = await candidate();
    await activateBatch([selection], 'direct', deps);
    const oldFingerprint = await dependencyFingerprint(project, selection);
    expect((await store.resolveExecution('c', oldFingerprint, 'auto')).mode).toBe('replay');
    project.groups.g!.video = true;
    expect(await dependencyFingerprint(project, selection)).toBe(oldFingerprint);
    project.groups.other = { ...structuredClone(project.groups.g!), id: 'other', session: 'isolated' };
    const otherFingerprint = await dependencyFingerprint(project, { caseId: 'c', groupId: 'other' });
    expect(await store.active('c', otherFingerprint)).toBeUndefined();
    await writeFile(join(root, 'scripts/fixed/helper.ts'), 'export const value = 5;');
    const changed = await dependencyFingerprint(project, selection);
    expect(await store.resolveExecution('c', changed, 'auto')).toEqual({ mode: 'model' });
    await expect(store.resolveExecution('c', changed, 'replay')).rejects.toThrow(/active|applicable/i);
    expect(await store.get(selection)).toMatchObject({ version: selection.version });
    expect(await readFile(join(root, (await store.get(selection)).sourcePath), 'utf8')).toContain('ctx.assert');
  });
});
