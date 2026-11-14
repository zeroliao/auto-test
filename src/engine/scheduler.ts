import { randomUUID } from 'node:crypto';
import type { CaseDefinition, GroupDefinition, Json, RepairPolicy, ScriptRef } from '../domain/definitions.js';
import type { CaseResult, ExecutionMode, GroupIssue, RepairRecord, RunRequest, RunResult, Status } from '../domain/execution.js';
import type { RepairResult } from './repair.js';
import type { ProjectSnapshot } from '../scripts/snapshot.js';
import { ExecutionControl, RunControl } from './control.js';
import { repairPolicyFor } from './repair.js';

export interface SchedulerSession {
  setupPage?: unknown;
  setupContext?: unknown;
  close(): Promise<void>;
}
type InputRow = { index: number; inputs: Record<string, Json>; variables?: Record<string, string> };

export interface SchedulerDependencies {
  openGroup(group: GroupDefinition, snapshot: ProjectSnapshot, signal: AbortSignal): Promise<SchedulerSession>;
  openStandalone?(definition: CaseDefinition, snapshot: ProjectSnapshot, signal: AbortSignal): Promise<SchedulerSession>;
  runGroupScript(group: GroupDefinition, phase: 'setup' | 'teardown', ref: ScriptRef, session: SchedulerSession, signal: AbortSignal): Promise<Json>;
  runCase(group: GroupDefinition, definition: CaseDefinition, session: SchedulerSession, mode: ExecutionMode, control: ExecutionControl, row?: InputRow): Promise<CaseResult>;
  repairCase?(original: Readonly<CaseResult>, group: GroupDefinition, definition: CaseDefinition, policy: RepairPolicy, signal: AbortSignal): Promise<RepairResult>;
  control?: RunControl;
  runId?: string;
  id?: () => string;
  now?: () => number;
}

class Semaphore {
  private active = 0;
  private readonly queue: Array<{ resolve: (release: () => void) => void; reject: (error: Error) => void; signal: AbortSignal; abort: () => void }> = [];
  constructor(private readonly limit: number) {}
  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(abortError(signal.reason));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, abort: () => {} };
      waiter.abort = () => { const index = this.queue.indexOf(waiter); if (index >= 0) this.queue.splice(index, 1); reject(abortError(signal.reason)); };
      signal.addEventListener('abort', waiter.abort, { once: true });
      this.queue.push(waiter); this.drain();
    });
  }
  private drain(): void {
    while (this.active < this.limit && this.queue.length) {
      const waiter = this.queue.shift()!;
      waiter.signal.removeEventListener('abort', waiter.abort);
      if (waiter.signal.aborted) { waiter.reject(abortError(waiter.signal.reason)); continue; }
      this.active++;
      let released = false;
      waiter.resolve(() => { if (released) return; released = true; this.active--; this.drain(); });
    }
  }
}

function abortError(reason: unknown): Error { const e = reason instanceof Error ? reason : new Error(reason === undefined ? 'Run cancelled' : String(reason)); if (!e.name || e.name === 'Error') e.name = 'AbortError'; return e; }
function statusResult(groupId: string, definition: CaseDefinition, status: Status, reason: string, id: () => string): CaseResult {
  const now = new Date().toISOString();
  return { executionId: id(), groupId, caseId: definition.id, mode: 'model', status, reason, cleanup: { status: 'passed', errors: [] }, assertions: [], artifacts: [], usage: { inputTokens: null, outputTokens: null }, modelCalls: 0, startedAt: now, endedAt: now, activeMs: 0, handoffMs: 0 };
}

export async function schedule(snapshot: ProjectSnapshot, request: RunRequest, deps: SchedulerDependencies): Promise<RunResult> {
  const project = snapshot.project;
  const runId = deps.runId ?? snapshot.runId ?? deps.id?.() ?? randomUUID();
  const id = deps.id ?? randomUUID;
  const control = deps.control ?? new RunControl();
  const groups = Object.values(project.groups).filter((group) => group.enabled && (!request.groupIds || request.groupIds.includes(group.id)));
  const groupedCases = new Set(Object.values(project.groups).flatMap((group) => group.cases));
  const groupSlots = new Semaphore(project.maxGroups);
  const caseSlots = new Semaphore(project.maxCases);
  const cases: CaseResult[] = [];
  const errors: string[] = [];
  const groupIssues: GroupIssue[] = [];
  const repairs: RepairRecord[] = [];
  const recordRepair = async (original: CaseResult, group: GroupDefinition, definition: CaseDefinition): Promise<void> => {
    if (!['failed', 'error'].includes(original.status) || original.mode !== 'replay' || original.parentExecutionId || control.signal.aborted || !deps.repairCase) return;
    const inheritedPolicy = repairPolicyFor(group, project);
    if (!inheritedPolicy.enabled || inheritedPolicy.maxAttempts <= 0) return;
    const policy = { ...inheritedPolicy, allowSideEffects: inheritedPolicy.allowSideEffects && definition.allowReplaySideEffects };
    try {
      const result = await deps.repairCase(structuredClone(original), group, definition, policy, control.signal);
      repairs.push({ originalExecutionId: original.executionId, groupId: group.id, caseId: definition.id, ...result });
    } catch (error) {
      if (!control.signal.aborted) repairs.push({ originalExecutionId: original.executionId, groupId: group.id, caseId: definition.id, diagnosis: { error: errorMessage(error) } });
    }
  };

  const runGroup = async (group: GroupDefinition): Promise<void> => {
    let releaseGroup: (() => void) | undefined;
    let session: SchedulerSession | undefined;
    let setupFailed = false;
    const selected = group.cases.map((caseId) => project.cases[caseId]).filter((definition): definition is CaseDefinition => Boolean(definition?.enabled) && (!request.caseIds || request.caseIds.includes(definition.id)));
    const groupCaseSlots = new Semaphore(group.execution === 'serial' ? 1 : group.concurrency);
    const remaining = new Set(selected.map((item) => item.id));
    try {
      releaseGroup = await groupSlots.acquire(control.signal);
      if (control.signal.aborted) throw abortError(control.signal.reason);
      session = await deps.openGroup(group, snapshot, control.signal);
      for (const ref of group.setup) {
        if (control.signal.aborted) break;
        try { await deps.runGroupScript(group, 'setup', ref, session, control.signal); }
        catch (error) {
          if (!control.signal.aborted) { setupFailed = true; groupIssues.push({ groupId: group.id, phase: 'setup', message: errorMessage(error) }); errors.push(`Group '${group.id}' setup failed: ${errorMessage(error)}`); }
          break;
        }
      }
      if (setupFailed) {
        for (const definition of selected) { remaining.delete(definition.id); cases.push(statusResult(group.id, definition, 'blocked', 'Group setup failed', id)); }
        return;
      }
      let failed = false;
      const workers = Array.from({ length: Math.min(selected.length, group.execution === 'serial' ? 1 : group.concurrency) }, async () => {
        while (remaining.size && !control.signal.aborted && !(group.failFast && failed)) {
          const definition = selected.find((item) => remaining.has(item.id));
          if (!definition) return;
          remaining.delete(definition.id);
          let unlockGlobal: (() => void) | undefined;
          let unlockLocal: (() => void) | undefined;
          const executionId = id();
          let execution: ExecutionControl | undefined;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            // Quotas are always acquired in this order: global case, then group case.
            unlockGlobal = await caseSlots.acquire(control.signal);
            unlockLocal = await groupCaseSlots.acquire(control.signal);
            if (group.failFast && failed) {
              cases.push(statusResult(group.id, definition, 'skipped', 'Stopped by failFast', () => executionId));
              continue;
            }
            execution = control.forExecution(executionId);
            execution.start();
            const timeoutMs = definition.timeoutMs ?? project.timeouts.case ?? 600_000;
            timer = setTimeout(() => execution!.cancel(new Error('Case timeout exceeded')), timeoutMs);
            const result = await deps.runCase(group, definition, session!, request.mode === 'replay' ? 'replay' : request.mode === 'model' ? 'model' : 'model', execution);
            const completed = { ...result, executionId, groupId: group.id, activeMs: execution.activeClock.elapsedMs, handoffMs: execution.handoffMs };
            cases.push(completed);
            if (result.status !== 'passed' && group.failFast) failed = true;
            await recordRepair(completed, group, definition);
          } catch (error) {
            const wasCancelled = execution?.signal.aborted || control.signal.aborted;
            const result = statusResult(group.id, definition, wasCancelled ? 'cancelled' : 'error', errorMessage(error), () => executionId);
            cases.push(result);
            if (!wasCancelled && group.failFast) failed = true;
          } finally { if (timer) clearTimeout(timer); unlockLocal?.(); unlockGlobal?.(); }
        }
      });
      await Promise.all(workers);
      for (const definition of selected) if (remaining.has(definition.id)) {
        remaining.delete(definition.id);
        cases.push(statusResult(group.id, definition, group.failFast && failed ? 'skipped' : 'cancelled', group.failFast && failed ? 'Stopped by failFast' : 'Run cancelled', id));
      }
    } catch (error) {
      if (!control.signal.aborted) {
        errors.push(`Group '${group.id}' could not start: ${errorMessage(error)}`);
        for (const definition of selected) if (remaining.delete(definition.id)) cases.push(statusResult(group.id, definition, 'blocked', errorMessage(error), id));
      } else for (const definition of selected) if (remaining.delete(definition.id)) cases.push(statusResult(group.id, definition, 'cancelled', 'Run cancelled', id));
    } finally {
      if (session) {
        let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
        let rejectDeadline!: (error: Error) => void;
        const cleanupController = new AbortController();
        const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
        const deadlineError = new Error(`Group teardown incomplete: cleanup deadline exceeded after ${project.timeouts.cleanup ?? 60_000}ms`);
        let deadlineExceeded = false;
        let deadlineRecorded = false;
        cleanupTimer = setTimeout(() => {
          deadlineExceeded = true;
          cleanupController.abort(new Error('Group teardown incomplete: cleanup deadline exceeded'));
          rejectDeadline(deadlineError);
        }, project.timeouts.cleanup ?? 60_000);
        let incomplete = false;
        for (const ref of group.teardown) {
          if (incomplete) break;
          try {
            const work = deps.runGroupScript(group, 'teardown', ref, session, cleanupController.signal);
            await Promise.race([work, deadline]);
          } catch (error) {
            const message = errorMessage(error);
            if (error === deadlineError || deadlineExceeded) {
              const reason = errorMessage(deadlineError);
              if (!deadlineRecorded) {
                groupIssues.push({ groupId: group.id, phase: 'teardown', message: reason });
                errors.push(`Group '${group.id}' teardown failed: ${reason}`);
                deadlineRecorded = true;
              }
              incomplete = true;
            } else {
              groupIssues.push({ groupId: group.id, phase: 'teardown', message });
              errors.push(`Group '${group.id}' teardown failed: ${message}`);
            }
          }
        }
        let closeWork: Promise<void>;
        try { closeWork = session.close(); }
        catch (error) { closeWork = Promise.reject(error); }
        try { await Promise.race([closeWork, deadline]); }
        catch (error) {
          if (error === deadlineError || deadlineExceeded) {
            if (!deadlineRecorded) {
              const reason = errorMessage(deadlineError);
              groupIssues.push({ groupId: group.id, phase: 'teardown', message: reason });
              errors.push(`Group '${group.id}' teardown failed: ${reason}`);
              deadlineRecorded = true;
            }
          } else groupIssues.push({ groupId: group.id, phase: 'teardown', message: errorMessage(error) });
        } finally { if (cleanupTimer) clearTimeout(cleanupTimer); }
      }
      releaseGroup?.();
    }
  };

  await Promise.all(groups.map(runGroup));
  if (request.standalone) {
    const standalone = Object.values(project.cases).filter((definition) => definition.enabled && !groupedCases.has(definition.id) && (!request.caseIds || request.caseIds.includes(definition.id)));
    const jobs = standalone.flatMap<{ definition: CaseDefinition; row?: InputRow }>(definition => {
      const rows = request.rows?.[definition.id];
      return rows
        ? rows.map((inputs, offset) => ({ definition, row: { index: offset + 1, inputs, variables: request.rowVariables?.[definition.id]?.[offset] } }))
        : [{ definition, row: undefined }];
    });
    const results = await Promise.all(jobs.map(async ({ definition, row }): Promise<CaseResult> => {
      if (!deps.openStandalone) return statusResult('', definition, 'blocked', 'Standalone execution requires a browser session dependency', id);
      const group: GroupDefinition = { id: '', name: '', enabled: true, session: 'isolated', execution: 'serial', concurrency: 1, setup: [], teardown: [], beforeEach: [], cases: [definition.id], failFast: false, video: false, repair: project.repair, sessionStorage: [] };
      let session: SchedulerSession | undefined;
      let unlockGroup: (() => void) | undefined;
      let unlockCase: (() => void) | undefined;
      const executionId = id();
      let execution: ExecutionControl | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        unlockGroup = await groupSlots.acquire(control.signal);
        unlockCase = await caseSlots.acquire(control.signal);
        execution = control.forExecution(executionId);
        execution.start();
        timer = setTimeout(() => execution!.cancel(new Error('Case timeout exceeded')), definition.timeoutMs ?? project.timeouts.case ?? 600_000);
        session = await deps.openStandalone(definition, snapshot, execution.signal);
        const result = await deps.runCase(group, definition, session, request.mode === 'replay' ? 'replay' : 'model', execution, row);
        const completed = { ...result, executionId, groupId: '', activeMs: execution.activeClock.elapsedMs, handoffMs: execution.handoffMs };
        if (!row) await recordRepair(completed, group, definition);
        return completed;
      } catch (error) {
        return statusResult('', definition, execution?.signal.aborted || control.signal.aborted ? 'cancelled' : 'error', errorMessage(error), () => executionId);
      } finally { if (timer) clearTimeout(timer); if (session) try { await session.close(); } catch (error) { errors.push(`Standalone '${definition.id}' cleanup failed: ${errorMessage(error)}`); } unlockCase?.(); unlockGroup?.(); }
    }));
    cases.push(...results.map((result, offset) => jobs[offset]?.row ? { ...result, rowIndex: jobs[offset]!.row!.index } : result));
  }
  return { runId, cases, ...(repairs.length ? { repairs } : {}), errors, groupIssues };
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
