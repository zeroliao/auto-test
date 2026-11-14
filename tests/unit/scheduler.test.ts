import { afterEach, describe, expect, it, vi } from 'vitest';
import { schedule, type SchedulerDependencies } from '../../src/engine/scheduler.js';
import type { ProjectSnapshot } from '../../src/scripts/snapshot.js';
import type { CaseResult } from '../../src/domain/execution.js';
import type { GroupDefinition, CaseDefinition } from '../../src/domain/definitions.js';
import { RunControl } from '../../src/engine/control.js';

function fixture(maxGroups = 2, maxCases = 2) {
  const cases = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`c${i}`, {
    id: `c${i}`, name: `case ${i}`, enabled: true, beforeEach: [], cleanup: [], allowReplaySideEffects: false,
    mode: 'steps', steps: [{ type: 'assert', kind: 'url', matches: '.*' }],
  } as CaseDefinition]));
  const groups = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`g${i}`, {
    id: `g${i}`, name: `group ${i}`, enabled: true, session: 'shared', execution: 'parallel', concurrency: 3,
    setup: [], teardown: [], beforeEach: [], cases: [`c${i * 2}`, `c${i * 2 + 1}`], failFast: false,
    video: false, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false }, sessionStorage: [],
  } as GroupDefinition]));
  const snapshot = { project: { root: '.', baseURL: 'http://localhost', cases, groups, models: {}, maxGroups, maxCases, timeouts: {}, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } } } as ProjectSnapshot;
  const result = (groupId: string, caseId: string, status: CaseResult['status'] = 'passed'): CaseResult => ({
    executionId: `${groupId}-${caseId}`, groupId, caseId, mode: 'model', status, cleanup: { status: 'passed', errors: [] },
    assertions: [], artifacts: [], usage: { inputTokens: null, outputTokens: null }, modelCalls: 0,
    startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), activeMs: 1, handoffMs: 0,
  });
  return { snapshot, result };
}

describe('schedule', () => {
  afterEach(() => vi.useRealTimers());
  it('caps real concurrent cases at the project limit', async () => {
    const { snapshot, result } = fixture(3, 2);
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
    let started = 0;
    const deps: SchedulerDependencies = {
      openGroup: async () => ({ close: async () => {} }),
      runGroupScript: async () => null,
      runCase: async (group, definition) => {
        if (++started === 2) resolveEntered();
        peak = Math.max(peak, ++active);
        try { await gate; return result(group.id, definition.id); } finally { active--; }
      },
    };
    const run = schedule(snapshot, {}, deps);
    await entered;
    expect(peak).toBe(2);
    release();
    const completed = await run;
    expect(completed.cases).toHaveLength(6);
    expect(peak).toBe(2);
  });

  it('runs serial groups with one case active and stops scheduling after failFast', async () => {
    const { snapshot, result } = fixture();
    const g0 = snapshot.project.groups.g0;
    snapshot.project.groups.g0 = { ...g0, execution: 'serial', concurrency: 1, failFast: true };
    let active = 0, peak = 0, started = 0;
    const deps: SchedulerDependencies = {
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async (group, definition) => {
        started++; peak = Math.max(peak, ++active);
        try { return result(group.id, definition.id, definition.id === 'c0' ? 'failed' : 'passed'); }
        finally { active--; }
      },
    };
    const run = await schedule(snapshot, { groupIds: ['g0'] }, deps);
    expect(peak).toBe(1);
    expect(started).toBe(1);
    expect(run.cases.map((item) => item.status)).toEqual(['failed', 'skipped']);
  });

  it('does not start additional cases after a parallel case trips failFast', async () => {
    const { snapshot, result } = fixture(1, 3);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0', 'c1', 'c2'], concurrency: 2, failFast: true };
    let active = 0, peak = 0, started = 0;
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    let failedFirst!: () => void;
    const firstFailed = new Promise<void>((resolve) => { failedFirst = resolve; });
    let secondEntered!: () => void;
    const enteredSecond = new Promise<void>((resolve) => { secondEntered = resolve; });
    const run = schedule(snapshot, { groupIds: ['g0'] }, {
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async (group, definition) => {
        started++; peak = Math.max(peak, ++active);
        try {
          if (definition.id === 'c0') { await enteredSecond; failedFirst(); return result(group.id, definition.id, 'failed'); }
          if (definition.id === 'c1') { secondEntered(); await secondGate; return result(group.id, definition.id); }
          return result(group.id, definition.id);
        } finally { active--; }
      },
    });
    await firstFailed;
    await Promise.resolve();
    expect(started).toBe(2);
    releaseSecond();
    const completed = await run;
    expect(peak).toBe(2);
    expect(completed.cases.find((item) => item.caseId === 'c2')?.status).toBe('skipped');
  });

  it('rechecks failFast after a queued case acquires its slots', async () => {
    const { snapshot, result } = fixture(1, 1);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0', 'c1', 'c2'], concurrency: 3, failFast: true };
    let firstStarted!: () => void;
    const firstEntered = new Promise<void>((resolve) => { firstStarted = resolve; });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const starts: string[] = [];
    const run = schedule(snapshot, { groupIds: ['g0'] }, {
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async (group, definition) => {
        starts.push(definition.id);
        if (definition.id === 'c0') { firstStarted(); await firstGate; return result(group.id, definition.id); }
        return result(group.id, definition.id, definition.id === 'c1' ? 'failed' : 'passed');
      },
    });
    await firstEntered;
    releaseFirst();
    const completed = await run;
    expect(starts).toEqual(['c0', 'c1']);
    expect(completed.cases.find((item) => item.caseId === 'c2')?.status).toBe('skipped');
  });

  it('bounds all teardown work by cleanup timeout and records incomplete teardown', async () => {
    vi.useFakeTimers();
    const { snapshot, result } = fixture(1, 1);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0'], teardown: [{ ref: 'one' }, { ref: 'two' }] };
    snapshot.project.timeouts.cleanup = 25;
    let teardownStarted!: () => void;
    const entered = new Promise<void>((resolve) => { teardownStarted = resolve; });
    const phases: string[] = [];
    let sessionClosed = false;
    const run = schedule(snapshot, { groupIds: ['g0'] }, {
      openGroup: async () => ({ close: async () => { sessionClosed = true; } }),
      runGroupScript: async (_group, phase, ref) => {
        if (phase === 'teardown') { phases.push(ref.ref); teardownStarted(); if (ref.ref === 'one') await new Promise<void>(() => {}); }
        return null;
      },
      runCase: async (group, definition) => result(group.id, definition.id),
    });
    await entered;
    const completedInDeadline = await Promise.race([run.then(() => true), vi.advanceTimersByTimeAsync(25).then(() => false)]);
    expect(completedInDeadline).toBe(true);
    const completed = await run;
    expect(phases).toEqual(['one']);
    expect(sessionClosed).toBe(true);
    expect(completed.groupIssues).toContainEqual(expect.objectContaining({ groupId: 'g0', phase: 'teardown', message: expect.stringMatching(/incomplete|deadline/i) }));
  });

  it('bounds session close by the same cleanup deadline', async () => {
    vi.useFakeTimers();
    const { snapshot, result } = fixture(1, 1);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0'] };
    snapshot.project.timeouts.cleanup = 20;
    let closeStarted!: () => void;
    const entered = new Promise<void>((resolve) => { closeStarted = resolve; });
    const run = schedule(snapshot, { groupIds: ['g0'] }, {
      openGroup: async () => ({ close: async () => { closeStarted(); await new Promise<void>(() => {}); } }),
      runGroupScript: async () => null,
      runCase: async (group, definition) => result(group.id, definition.id),
    });
    await entered;
    const completedInDeadline = await Promise.race([run.then(() => true), vi.advanceTimersByTimeAsync(20).then(() => false)]);
    expect(completedInDeadline).toBe(true);
    const completed = await run;
    expect(completed.groupIssues).toContainEqual(expect.objectContaining({ groupId: 'g0', phase: 'teardown', message: expect.stringMatching(/incomplete|deadline/i) }));
  });

  it('does not count case-slot queue time as active time or case timeout', async () => {
    vi.useFakeTimers();
    const { snapshot, result } = fixture(1, 1);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0', 'c1'], concurrency: 2 };
    snapshot.project.cases.c1 = { ...snapshot.project.cases.c1, timeoutMs: 10 } as CaseDefinition;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const starts: string[] = [];
    const run = schedule(snapshot, { groupIds: ['g0'] }, {
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async (group, definition) => { starts.push(definition.id); if (definition.id === 'c0') await firstGate; return result(group.id, definition.id); },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(starts).toEqual(['c0']);
    releaseFirst();
    const completed = await run;
    expect(starts).toEqual(['c0', 'c1']);
    expect(completed.cases.every((item) => item.status === 'passed')).toBe(true);
  });

  it('does not treat cases in unselected groups as standalone', async () => {
    const { snapshot } = fixture();
    const run = await schedule(snapshot, { standalone: true, groupIds: ['g0'] }, {
      openGroup: async () => ({ close: async () => {} }), openStandalone: async () => { throw new Error('must not open'); },
      runGroupScript: async () => null,
      runCase: async () => { throw new Error('must not run'); },
    });
    expect(run.cases.some((item) => item.groupId === '' && item.caseId === 'c2')).toBe(false);
  });

  it('holds group and case slots before opening standalone sessions', async () => {
    const { snapshot, result } = fixture(1, 2);
    const standalone = { ...snapshot.project.cases.c0, id: 'solo' } as CaseDefinition;
    const standaloneTwo = { ...snapshot.project.cases.c0, id: 'solo2' } as CaseDefinition;
    snapshot.project.cases.solo = standalone;
    snapshot.project.cases.solo2 = standaloneTwo;
    let openCount = 0, active = 0, peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const openEntered = new Promise<void>((resolve) => { entered = resolve; });
    const run = schedule(snapshot, { standalone: true, groupIds: [] }, {
      openGroup: async () => ({ close: async () => {} }),
      openStandalone: async () => { openCount++; entered(); return { close: async () => {} }; },
      runGroupScript: async () => null,
      runCase: async (group, definition) => { active++; peak = Math.max(active, peak); try { await gate; return result(group.id, definition.id); } finally { active--; } },
    });
    await openEntered;
    expect(openCount).toBe(1);
    await Promise.resolve();
    expect(peak).toBe(1);
    release();
    await run;
  });

  it('holds the global case slot before opening additional standalone sessions', async () => {
    const { snapshot, result } = fixture(2, 1);
    snapshot.project.cases.solo = { ...snapshot.project.cases.c0, id: 'solo' } as CaseDefinition;
    snapshot.project.cases.solo2 = { ...snapshot.project.cases.c0, id: 'solo2' } as CaseDefinition;
    let opened = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    const run = schedule(snapshot, { standalone: true, groupIds: [] }, {
      openGroup: async () => ({ close: async () => {} }),
      openStandalone: async () => { opened++; return { close: async () => {} }; },
      runGroupScript: async () => null,
      runCase: async (group, definition) => { if (definition.id === 'solo') started(); await gate; return result(group.id, definition.id); },
    });
    await firstStarted;
    await Promise.resolve();
    expect(opened).toBe(1);
    release();
    await run;
  });

  it('blocks only the group whose setup fails and still attempts teardown', async () => {
    const { snapshot, result } = fixture();
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, setup: [{ ref: 'setup.ts' }], teardown: [{ ref: 'teardown.ts' }] };
    snapshot.project.groups.g1 = { ...snapshot.project.groups.g1, teardown: [{ ref: 'teardown.ts' }] };
    const tornDown: string[] = [];
    const run = await schedule(snapshot, { groupIds: ['g0', 'g1'] }, {
      openGroup: async () => ({ close: async () => {} }),
      runGroupScript: async (group, phase) => { if (group.id === 'g0' && phase === 'setup') throw new Error('bad setup'); if (phase === 'teardown') tornDown.push(group.id); return null; },
      runCase: async (group, definition) => result(group.id, definition.id),
    });
    expect(run.cases.filter((item) => item.groupId === 'g0').every((item) => item.status === 'blocked')).toBe(true);
    expect(run.cases.filter((item) => item.groupId === 'g1').every((item) => item.status === 'passed')).toBe(true);
    expect(tornDown).toEqual(['g0', 'g1']);
  });

  it('cancels active work and releases queued case-slot waiters', async () => {
    const { snapshot, result } = fixture(2, 1);
    const control = new RunControl();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let cleaned = 0;
    const run = schedule(snapshot, {}, {
      control,
      openGroup: async () => ({ close: async () => {} }),
      runGroupScript: async () => null,
      runCase: async (group, definition, _session, _mode, execution) => {
        entered();
        try {
          await new Promise<void>((_resolve, reject) => execution.signal.addEventListener('abort', () => reject(execution.signal.reason), { once: true }));
          return result(group.id, definition.id);
        } finally { cleaned++; }
      },
    });
    await started;
    control.cancel('stop');
    const completed = await run;
    expect(cleaned).toBe(1);
    expect(completed.cases).toHaveLength(6);
    expect(completed.cases.every((item) => item.status === 'cancelled')).toBe(true);
  });

  it('records an independent repair while another shared-session case keeps running', async () => {
    const { snapshot, result } = fixture(1, 2);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0', 'c1'], concurrency: 2,
      repair: { enabled: true, maxAttempts: 1, allowSideEffects: true } };
    snapshot.project.repair = { enabled: true, maxAttempts: 1, allowSideEffects: true };
    snapshot.project.cases.c0 = { ...snapshot.project.cases.c0, allowReplaySideEffects: true } as CaseDefinition;
    let peerActive = false;
    let peerFinished = false;
    const original = { ...result('g0', 'c0', 'failed'), mode: 'replay' as const, artifacts: ['failure.png'] };
    const repairAttempt = { ...result('g0', 'c0', 'passed'), executionId: 'repair-exec', mode: 'model' as const };
    let failedExecutionId = '';
    const run = await schedule(snapshot, { groupIds: ['g0'], mode: 'replay' }, {
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async (_group, definition) => {
        if (definition.id === 'c0') return original;
        peerActive = true;
        await new Promise((resolve) => setTimeout(resolve, 10));
        peerFinished = true;
        return result('g0', 'c1');
      },
      repairCase: async (failed, _group, definition, _policy, signal) => {
        expect(failed).toMatchObject({ caseId: original.caseId, status: 'failed', artifacts: original.artifacts });
        failedExecutionId = failed.executionId;
        expect(definition.id).toBe('c0');
        expect(_policy.allowSideEffects).toBe(true);
        expect(signal.aborted).toBe(false);
        expect(peerActive).toBe(true);
        expect(peerFinished).toBe(false);
        return { diagnosis: 'stale locator', attempt: { ...repairAttempt, parentExecutionId: failed.executionId } };
      },
    });
    expect(run.cases.find((item) => item.caseId === 'c0')).toMatchObject({ executionId: failedExecutionId, status: 'failed', artifacts: ['failure.png'] });
    expect(run.cases.find((item) => item.caseId === 'c1')?.status).toBe('passed');
    expect(run.repairs).toEqual([{ originalExecutionId: failedExecutionId, groupId: 'g0', caseId: 'c0', diagnosis: 'stale locator', attempt: { ...repairAttempt, parentExecutionId: failedExecutionId } }]);
    expect(peerFinished).toBe(true);
  });

  it.each(['failed', 'error'] as const)('diagnoses a replay %s without side-effect permission when the case has not opted in', async (status) => {
    const { snapshot, result } = fixture(1, 1);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0'], repair: { enabled: true, maxAttempts: 1, allowSideEffects: true } };
    snapshot.project.repair = { enabled: true, maxAttempts: 1, allowSideEffects: true };
    const failed = { ...result('g0', 'c0', status), mode: 'replay' as const };
    const run = await schedule(snapshot, { groupIds: ['g0'], mode: 'replay' }, {
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async () => failed,
      repairCase: async (_original, _group, _definition, policy) => ({ diagnosis: policy.allowSideEffects ? 'rerun allowed' : 'rerun denied' }),
    });
    expect(run.repairs?.[0]?.diagnosis).toBe('rerun denied');
    expect(snapshot.project.cases.c0.allowReplaySideEffects).toBe(false);
  });

  it('cancels an active repair with the run and preserves its separate cancelled attempt', async () => {
    const { snapshot, result } = fixture(1, 1);
    snapshot.project.groups.g0 = { ...snapshot.project.groups.g0, cases: ['c0'], repair: { enabled: true, maxAttempts: 1, allowSideEffects: true } };
    snapshot.project.repair = { enabled: true, maxAttempts: 1, allowSideEffects: true };
    snapshot.project.cases.c0 = { ...snapshot.project.cases.c0, allowReplaySideEffects: true } as CaseDefinition;
    const control = new RunControl();
    let repairEntered!: () => void;
    const entered = new Promise<void>((resolve) => { repairEntered = resolve; });
    const original = { ...result('g0', 'c0', 'failed'), mode: 'replay' as const };
    const run = schedule(snapshot, { groupIds: ['g0'], mode: 'replay' }, {
      control,
      openGroup: async () => ({ close: async () => {} }), runGroupScript: async () => null,
      runCase: async () => original,
      repairCase: async (failed, group, definition, _policy, signal) => {
        repairEntered();
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        return { diagnosis: 'cancelled repair', attempt: { ...result(group.id, definition.id, 'cancelled'), executionId: 'cancelled-repair', parentExecutionId: failed.executionId, mode: 'model' } };
      },
    });
    await entered;
    control.cancel('stop');
    const completed = await run;
    expect(completed.cases).toMatchObject([{ status: 'failed', mode: 'replay' }]);
    expect(completed.repairs?.[0]).toMatchObject({ originalExecutionId: completed.cases[0].executionId, attempt: { status: 'cancelled', parentExecutionId: completed.cases[0].executionId } });
  });
});
