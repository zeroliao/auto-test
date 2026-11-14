import { describe, expect, it, vi } from 'vitest';
import { chromium, type BrowserContext } from 'playwright';
import type { CaseContext } from '../../src/domain/execution.js';
import type { CaseResult } from '../../src/domain/execution.js';
import type { CandidateVersion } from '../../src/domain/recording.js';
import { diagnoseAndRepair } from '../../src/engine/repair.js';
import { summarizeRun } from '../../src/reports/result.js';
import { VersionStore } from '../../src/scripts/versions.js';
import { temporaryProject } from '../support/project.js';
import { compileCandidate } from '../../src/scripts/compiler.js';
import { OperationRecorder } from '../../src/reports/recording.js';
import { createTools } from '../../src/browser/tools.js';
import { runAgent } from '../../src/models/agent.js';
import type { ModelAdapter } from '../../src/domain/model.js';

function original(): CaseResult {
  return {
    executionId: 'original-execution', groupId: 'shared-group', caseId: 'customer', mode: 'replay',
    status: 'failed', reason: 'locator no longer matches', cleanup: { status: 'passed', errors: [] },
    assertions: [{ status: 'failed', evidence: 'not found' }], artifacts: ['failure.png'], usage: { inputTokens: null, outputTokens: null },
    modelCalls: 0, startedAt: '2026-11-14T00:00:00Z', endedAt: '2026-11-14T00:00:01Z', activeMs: 1000, handoffMs: 0,
  };
}

const candidate: CandidateVersion = {
  caseId: 'customer', version: 'a'.repeat(64), fingerprint: 'b'.repeat(64), sourceRunId: 'repair-run',
  mode: 'script', sourcePath: `scripts/generated/customer/${'a'.repeat(64)}/script.ts`, dependencies: [], createdAt: '2026-11-14T00:00:02Z',
};

describe('diagnoseAndRepair', () => {
  it('keeps the failed regression immutable and uses a fresh execution linked to its parent', async () => {
    const input = original();
    const originalSnapshot = structuredClone(input);
    const oldContext = { id: 'shared-page' };
    const newContext = { id: 'fresh-page' };
    const closedContexts: unknown[] = [];
    const executeAttempt = vi.fn(async () => ({
      ...input, executionId: 'repair-execution', parentExecutionId: input.executionId, mode: 'model' as const,
      status: 'passed' as const, assertions: [{ status: 'passed' as const, evidence: 'saved' }], artifacts: [],
    }));
    const result = await diagnoseAndRepair(input, { enabled: true, maxAttempts: 1, allowSideEffects: true }, {
      caseAllowsSideEffects: true,
      signal: new AbortController().signal,
      currentContext: oldContext,
      diagnose: async () => ({ diagnosis: 'stale selector', candidate }),
      createFreshContext: async () => newContext,
      closeFreshContext: async (context) => { closedContexts.push(context); },
      executeAttempt,
    });

    expect(result.diagnosis).toBe('stale selector');
    expect(result.attempt?.status).toBe('passed');
    expect(result.attempt?.executionId).not.toBe(input.executionId);
    expect(result.attempt?.parentExecutionId).toBe(input.executionId);
    expect(executeAttempt).toHaveBeenCalledWith(newContext, 1, 'stale selector', expect.objectContaining({ version: candidate.version }));
    expect(closedContexts).toEqual([newContext]);
    expect(input).toEqual(originalSnapshot);
    expect(result.candidate).toMatchObject({ ...candidate, sourceExecutionId: input.executionId, repairExecutionId: 'repair-execution' });
    expect(result.candidate?.validationRunId).toBeUndefined();
  });

  it('diagnoses and saves a candidate without rerunning when side effects are not doubly allowed', async () => {
    const executeAttempt = vi.fn();
    const result = await diagnoseAndRepair(original(), { enabled: true, maxAttempts: 2, allowSideEffects: true }, {
      caseAllowsSideEffects: false, signal: new AbortController().signal,
      diagnose: async () => ({ diagnosis: 'possible cause', candidate }),
      createFreshContext: async () => ({ id: 'unused' }), executeAttempt,
    });
    expect(result.attempt).toBeUndefined();
    expect(executeAttempt).not.toHaveBeenCalled();
    expect(result.candidate).toMatchObject(candidate);
  });

  it('does not start repair after cancellation and preserves original evidence on diagnosis errors', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const diagnose = vi.fn();
    await expect(diagnoseAndRepair(original(), { enabled: true, maxAttempts: 1, allowSideEffects: true }, {
      caseAllowsSideEffects: true, signal: controller.signal, diagnose,
      createFreshContext: async () => ({}), executeAttempt: async () => original(),
    })).resolves.toMatchObject({ diagnosis: null });
    expect(diagnose).not.toHaveBeenCalled();

    await expect(diagnoseAndRepair(original(), { enabled: true, maxAttempts: 1, allowSideEffects: false }, {
      caseAllowsSideEffects: true, signal: new AbortController().signal,
      diagnose: async () => { throw new Error('model unavailable'); },
      createFreshContext: async () => ({}), executeAttempt: async () => original(),
    })).resolves.toMatchObject({ diagnosis: { error: 'model unavailable' } });
  });

  it('summarizes passed repair attempts separately while the original regression still exits 1', () => {
    const failed = original();
    const passed = { ...failed, executionId: 'repair', parentExecutionId: failed.executionId, status: 'passed' as const };
    expect(summarizeRun({ cases: [failed], repairs: [{ originalExecutionId: failed.executionId, groupId: failed.groupId, caseId: failed.caseId, diagnosis: 'stale locator', attempt: passed }] })).toMatchObject({ exitCode: 1, counts: { failed: 1, passed: 0 }, repairCounts: { passed: 1, failed: 0 } });
  });

  it('uses both project and group side-effect gates before diagnosing', async () => {
    const diagnose = vi.fn(async () => ({ diagnosis: 'safe observation' }));
    const result = await diagnoseAndRepair(original(), { enabled: true, maxAttempts: 2, allowSideEffects: false }, {
      caseAllowsSideEffects: true, signal: new AbortController().signal, diagnose,
      createFreshContext: async () => ({}), executeAttempt: async () => original(),
    });
    expect(result.attempt).toBeUndefined();
    expect(diagnose).toHaveBeenCalledOnce();
  });

  it('counts attempts against the original execution and reports exhaustion without repairing a repair', async () => {
    const failed = original();
    let created = 0;
    const result = await diagnoseAndRepair(failed, { enabled: true, maxAttempts: 2, allowSideEffects: true }, {
      caseAllowsSideEffects: true, signal: new AbortController().signal,
      diagnose: async () => ({ diagnosis: 'try the current locator' }),
      createFreshContext: async () => ({ id: ++created }),
      executeAttempt: async (_context, attemptNumber) => ({ ...failed, executionId: `attempt-${attemptNumber}` }),
    });
    expect(created).toBe(2);
    expect(result).toMatchObject({ reason: 'repair_attempt_limit_reached', attempt: { executionId: 'attempt-2', parentExecutionId: failed.executionId } });
    const recursiveDiagnosis = vi.fn();
    const recursive = await diagnoseAndRepair(result.attempt!, { enabled: true, maxAttempts: 2, allowSideEffects: true }, {
      caseAllowsSideEffects: true, signal: new AbortController().signal, diagnose: recursiveDiagnosis,
      createFreshContext: async () => ({}), executeAttempt: async () => failed,
    });
    expect(recursive).toMatchObject({ reason: 'repair_not_recursive' });
    expect(recursiveDiagnosis).not.toHaveBeenCalled();
  });

  it('does not let diagnostic callbacks mutate original failure evidence', async () => {
    const failed = original();
    await diagnoseAndRepair(failed, { enabled: true, maxAttempts: 0, allowSideEffects: false }, {
      caseAllowsSideEffects: false, signal: new AbortController().signal,
      diagnose: async (input) => { input.artifacts.push('changed.png'); return { diagnosis: 'read existing evidence' }; },
      createFreshContext: async () => ({}), executeAttempt: async () => failed,
    });
    expect(failed.artifacts).toEqual(['failure.png']);
  });

  it('returns a linked cancelled attempt when cancellation interrupts repair execution', async () => {
    const controller = new AbortController();
    const failed = original();
    const result = await diagnoseAndRepair(failed, { enabled: true, maxAttempts: 2, allowSideEffects: true }, {
      caseAllowsSideEffects: true, signal: controller.signal,
      diagnose: async () => ({ diagnosis: 'replay in isolated context' }),
      createFreshContext: async () => ({ id: 'repair-context' }),
      executeAttempt: async () => { controller.abort(new Error('cancelled')); throw controller.signal.reason; },
    });
    expect(result.attempt).toMatchObject({ status: 'cancelled', parentExecutionId: failed.executionId, mode: 'model' });
    expect(result.attempt?.executionId).not.toBe(failed.executionId);
  });

  it('repairs a stale active locator in Chromium without changing shared state or enabling the candidate', async () => {
    const temp = await temporaryProject();
    const browser = await chromium.launch({ headless: true });
    const shared = await browser.newContext();
    try {
      const store = new VersionStore(temp.root);
      const fingerprint = 'b'.repeat(64);
      const active = await store.create({ caseId: 'customer', source: 'export default async ctx => { await ctx.page.getByRole("button", { name: "Save old", exact: true }).click({ timeout: 50 }); return null; };', fingerprint, sourceRunId: 'old-run', mode: 'script', dependencies: [] });
      await store.activate({ caseId: 'customer', version: active.version }, 'direct', async () => fingerprint);
      const page = await shared.newPage();
      const peer = await shared.newPage();
      await page.setContent('<button aria-label="Save current">Save</button><output></output>');
      await peer.setContent('<p>other shared case is active</p>');
      await shared.addCookies([{ name: 'shared-session', value: 'keep', url: 'https://example.test' }]);
      let originalReason = '';
      const replay = await import(`data:text/javascript,${encodeURIComponent(await store.readSource(active))}`) as { default(context: { page: typeof page }): Promise<null> };
      try { await replay.default({ page }); }
      catch (error) { originalReason = (error as Error).message; }
      expect(originalReason).toContain('Save old');
      const failed = { ...original(), reason: originalReason, sourceVersion: active.version };
      const before = structuredClone(failed);
      let freshContext: BrowserContext | undefined;
      let initialized = 0;
      const repaired = await diagnoseAndRepair(failed, { enabled: true, maxAttempts: 1, allowSideEffects: true }, {
        caseAllowsSideEffects: true, signal: new AbortController().signal, currentContext: shared,
        diagnose: async () => ({ diagnosis: 'button name changed' }),
        createFreshContext: async () => {
          freshContext = await browser.newContext();
          initialized++;
          expect(await freshContext.cookies('https://example.test')).toEqual([]);
          return freshContext;
        },
        executeAttempt: async (context) => {
          expect(context).not.toBe(shared);
          const freshPage = await context.newPage();
          await freshPage.setContent('<button aria-label="Save current" onclick="document.querySelector(\'output\').textContent=\'saved\'">Save</button><output></output>');
          const recorder = new OperationRecorder({ runId: 'repair-run', executionId: 'isolated-repair', caseId: 'customer', mode: 'model' });
          const ctx: CaseContext = { context, page: freshPage, runId: 'repair-run', executionId: 'isolated-repair', pageId: 'isolated-page', vars: {}, groupVars: {}, signal: new AbortController().signal,
            tools: createTools({ page: freshPage, executionId: 'isolated-repair', pageId: 'isolated-page', vars: {} }), assert: async () => ({ status: 'passed', evidence: 'saved' }), handoff: async () => {}, emit: () => {} };
          let modelCalls = 0;
          const model: ModelAdapter = { capabilities: { tools: true, vision: false }, complete: async () => ({ text: '', toolCalls: modelCalls++ === 0 ? [{ id: 'save', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Save current', exact: true } } } }] : [], usage: { inputTokens: 1, outputTokens: 1 }, finishReason: modelCalls === 1 ? 'tool_calls' : 'stop' }) };
          await runAgent('Click the current save button', recorder.wrapContext(ctx, 0), { model });
          expect(await freshPage.locator('output').textContent()).toBe('saved');
          const record = recorder.snapshot();
          const compiled = compileCandidate({ caseId: 'customer', operations: record.operations, steps: [{ type: 'ai', instruction: 'Click the current save button' }], sourceStatus: 'passed' });
          const candidate = await store.create({ caseId: 'customer', source: compiled.source, fingerprint, sourceRunId: 'repair-run', mode: compiled.mode, dependencies: [] });
          return { ...failed, executionId: 'isolated-repair', mode: 'model', status: 'passed', sourceVersion: candidate.version, artifacts: [], assertions: [{ status: 'passed', evidence: 'saved' }], modelCalls };
        },
        closeFreshContext: async (context) => context.close(),
      });
      expect(initialized).toBe(1);
      expect(repaired.attempt, JSON.stringify(repaired.diagnosis)).toMatchObject({ executionId: 'isolated-repair', parentExecutionId: failed.executionId, status: 'passed' });
      expect(browser.contexts()).not.toContain(freshContext);
      expect(shared.pages()).toContain(peer);
      expect(await peer.textContent('p')).toBe('other shared case is active');
      expect(await shared.cookies('https://example.test')).toMatchObject([{ name: 'shared-session', value: 'keep' }]);
      expect(failed).toEqual(before);
      expect((await store.active('customer', fingerprint))?.version).toBe(active.version);
      const candidates = await store.list('customer');
      expect(candidates).toHaveLength(2);
      expect(candidates.every((item) => item.validationRunId === undefined)).toBe(true);
    } finally { await browser.close(); await temp.dispose(); }
  });
});
