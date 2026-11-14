// 48efbcb27b3bf3552037e4f121f2d108083084e1
import { randomUUID } from 'node:crypto';
import { RunControl } from './control.js';
import { repairPolicyFor } from './repair.js';
class Semaphore {
  active = 0;
  queue = [];
  constructor(limit) {
    this.limit = limit;
  }
  acquire(signal) {
    if (signal.aborted) return Promise.reject(abortError(signal.reason));
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        signal,
        abort: () => {}
      };
      waiter.abort = () => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) this.queue.splice(index, 1);
        reject(abortError(signal.reason));
      };
      signal.addEventListener('abort', waiter.abort, {
        once: true
      });
      this.queue.push(waiter);
      this.drain();
    });
  }
  drain() {
    while (this.active < this.limit && this.queue.length) {
      const waiter = this.queue.shift();
      waiter.signal.removeEventListener('abort', waiter.abort);
      if (waiter.signal.aborted) {
        waiter.reject(abortError(waiter.signal.reason));
        continue;
      }
      this.active++;
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        this.active--;
        this.drain();
      });
    }
  }
}
function abortError(reason) {
  const e = reason instanceof Error ? reason : new Error(reason === undefined ? 'Run cancelled' : String(reason));
  if (!e.name || e.name === 'Error') e.name = 'AbortError';
  return e;
}
function statusResult(groupId, definition, status, reason, id) {
  const now = new Date().toISOString();
  return {
    executionId: id(),
    groupId,
    caseId: definition.id,
    mode: 'model',
    status,
    reason,
    cleanup: {
      status: 'passed',
      errors: []
    },
    assertions: [],
    artifacts: [],
    usage: {
      inputTokens: null,
      outputTokens: null
    },
    modelCalls: 0,
    startedAt: now,
    endedAt: now,
    activeMs: 0,
    handoffMs: 0
  };
}
export async function schedule(snapshot, request, deps) {
  var _ref, _ref2, _deps$runId, _deps$id, _deps$id2, _deps$control;
  const project = snapshot.project;
  const runId = (_ref = (_ref2 = (_deps$runId = deps.runId) !== null && _deps$runId !== void 0 ? _deps$runId : snapshot.runId) !== null && _ref2 !== void 0 ? _ref2 : (_deps$id = deps.id) === null || _deps$id === void 0 ? void 0 : _deps$id.call(deps)) !== null && _ref !== void 0 ? _ref : randomUUID();
  const id = (_deps$id2 = deps.id) !== null && _deps$id2 !== void 0 ? _deps$id2 : randomUUID;
  const control = (_deps$control = deps.control) !== null && _deps$control !== void 0 ? _deps$control : new RunControl();
  const groups = Object.values(project.groups).filter(group => group.enabled && (!request.groupIds || request.groupIds.includes(group.id)));
  const groupedCases = new Set(Object.values(project.groups).flatMap(group => group.cases));
  const groupSlots = new Semaphore(project.maxGroups);
  const caseSlots = new Semaphore(project.maxCases);
  const cases = [];
  const errors = [];
  const groupIssues = [];
  const repairs = [];
  const recordRepair = async (original, group, definition) => {
    if (!['failed', 'error'].includes(original.status) || original.mode !== 'replay' || original.parentExecutionId || control.signal.aborted || !deps.repairCase) return;
    const inheritedPolicy = repairPolicyFor(group, project);
    if (!inheritedPolicy.enabled || inheritedPolicy.maxAttempts <= 0) return;
    const policy = {
      ...inheritedPolicy,
      allowSideEffects: inheritedPolicy.allowSideEffects && definition.allowReplaySideEffects
    };
    try {
      const result = await deps.repairCase(structuredClone(original), group, definition, policy, control.signal);
      repairs.push({
        originalExecutionId: original.executionId,
        groupId: group.id,
        caseId: definition.id,
        ...result
      });
    } catch (error) {
      if (!control.signal.aborted) repairs.push({
        originalExecutionId: original.executionId,
        groupId: group.id,
        caseId: definition.id,
        diagnosis: {
          error: errorMessage(error)
        }
      });
    }
  };
  const runGroup = async group => {
    let releaseGroup;
    let session;
    let setupFailed = false;
    const selected = group.cases.map(caseId => project.cases[caseId]).filter(definition => Boolean(definition === null || definition === void 0 ? void 0 : definition.enabled) && (!request.caseIds || request.caseIds.includes(definition.id)));
    const groupCaseSlots = new Semaphore(group.execution === 'serial' ? 1 : group.concurrency);
    const remaining = new Set(selected.map(item => item.id));
    try {
      releaseGroup = await groupSlots.acquire(control.signal);
      if (control.signal.aborted) throw abortError(control.signal.reason);
      session = await deps.openGroup(group, snapshot, control.signal);
      for (const ref of group.setup) {
        if (control.signal.aborted) break;
        try {
          await deps.runGroupScript(group, 'setup', ref, session, control.signal);
        } catch (error) {
          if (!control.signal.aborted) {
            setupFailed = true;
            groupIssues.push({
              groupId: group.id,
              phase: 'setup',
              message: errorMessage(error)
            });
            errors.push(`Group '${group.id}' setup failed: ${errorMessage(error)}`);
          }
          break;
        }
      }
      if (setupFailed) {
        for (const definition of selected) {
          remaining.delete(definition.id);
          cases.push(statusResult(group.id, definition, 'blocked', 'Group setup failed', id));
        }
        return;
      }
      let failed = false;
      const workers = Array.from({
        length: Math.min(selected.length, group.execution === 'serial' ? 1 : group.concurrency)
      }, async () => {
        while (remaining.size && !control.signal.aborted && !(group.failFast && failed)) {
          const definition = selected.find(item => remaining.has(item.id));
          if (!definition) return;
          remaining.delete(definition.id);
          let unlockGlobal;
          let unlockLocal;
          const executionId = id();
          let execution;
          let timer;
          try {
            var _ref3, _definition$timeoutMs;
            // Quotas are always acquired in this order: global case, then group case.
            unlockGlobal = await caseSlots.acquire(control.signal);
            unlockLocal = await groupCaseSlots.acquire(control.signal);
            if (group.failFast && failed) {
              cases.push(statusResult(group.id, definition, 'skipped', 'Stopped by failFast', () => executionId));
              continue;
            }
            execution = control.forExecution(executionId);
            execution.start();
            const timeoutMs = (_ref3 = (_definition$timeoutMs = definition.timeoutMs) !== null && _definition$timeoutMs !== void 0 ? _definition$timeoutMs : project.timeouts.case) !== null && _ref3 !== void 0 ? _ref3 : 600000;
            timer = setTimeout(() => execution.cancel(new Error('Case timeout exceeded')), timeoutMs);
            const result = await deps.runCase(group, definition, session, request.mode === 'replay' ? 'replay' : request.mode === 'model' ? 'model' : 'model', execution);
            const completed = {
              ...result,
              executionId,
              groupId: group.id,
              activeMs: execution.activeClock.elapsedMs,
              handoffMs: execution.handoffMs
            };
            cases.push(completed);
            if (result.status !== 'passed' && group.failFast) failed = true;
            await recordRepair(completed, group, definition);
          } catch (error) {
            var _execution;
            const wasCancelled = ((_execution = execution) === null || _execution === void 0 ? void 0 : _execution.signal.aborted) || control.signal.aborted;
            const result = statusResult(group.id, definition, wasCancelled ? 'cancelled' : 'error', errorMessage(error), () => executionId);
            cases.push(result);
            if (!wasCancelled && group.failFast) failed = true;
          } finally {
            var _unlockLocal, _unlockGlobal;
            if (timer) clearTimeout(timer);
            (_unlockLocal = unlockLocal) === null || _unlockLocal === void 0 || _unlockLocal();
            (_unlockGlobal = unlockGlobal) === null || _unlockGlobal === void 0 || _unlockGlobal();
          }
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
      var _releaseGroup;
      if (session) {
        var _project$timeouts$cle, _project$timeouts$cle2;
        let cleanupTimer;
        let rejectDeadline;
        const cleanupController = new AbortController();
        const deadline = new Promise((_resolve, reject) => {
          rejectDeadline = reject;
        });
        const deadlineError = new Error(`Group teardown incomplete: cleanup deadline exceeded after ${(_project$timeouts$cle = project.timeouts.cleanup) !== null && _project$timeouts$cle !== void 0 ? _project$timeouts$cle : 60000}ms`);
        let deadlineExceeded = false;
        let deadlineRecorded = false;
        cleanupTimer = setTimeout(() => {
          deadlineExceeded = true;
          cleanupController.abort(new Error('Group teardown incomplete: cleanup deadline exceeded'));
          rejectDeadline(deadlineError);
        }, (_project$timeouts$cle2 = project.timeouts.cleanup) !== null && _project$timeouts$cle2 !== void 0 ? _project$timeouts$cle2 : 60000);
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
                groupIssues.push({
                  groupId: group.id,
                  phase: 'teardown',
                  message: reason
                });
                errors.push(`Group '${group.id}' teardown failed: ${reason}`);
                deadlineRecorded = true;
              }
              incomplete = true;
            } else {
              groupIssues.push({
                groupId: group.id,
                phase: 'teardown',
                message
              });
              errors.push(`Group '${group.id}' teardown failed: ${message}`);
            }
          }
        }
        let closeWork;
        try {
          closeWork = session.close();
        } catch (error) {
          closeWork = Promise.reject(error);
        }
        try {
          await Promise.race([closeWork, deadline]);
        } catch (error) {
          if (error === deadlineError || deadlineExceeded) {
            if (!deadlineRecorded) {
              const reason = errorMessage(deadlineError);
              groupIssues.push({
                groupId: group.id,
                phase: 'teardown',
                message: reason
              });
              errors.push(`Group '${group.id}' teardown failed: ${reason}`);
              deadlineRecorded = true;
            }
          } else groupIssues.push({
            groupId: group.id,
            phase: 'teardown',
            message: errorMessage(error)
          });
        } finally {
          if (cleanupTimer) clearTimeout(cleanupTimer);
        }
      }
      (_releaseGroup = releaseGroup) === null || _releaseGroup === void 0 || _releaseGroup();
    }
  };
  await Promise.all(groups.map(runGroup));
  if (request.standalone) {
    const standalone = Object.values(project.cases).filter(definition => definition.enabled && !groupedCases.has(definition.id) && (!request.caseIds || request.caseIds.includes(definition.id)));
    await Promise.all(standalone.map(async definition => {
      if (!deps.openStandalone) {
        cases.push(statusResult('', definition, 'blocked', 'Standalone execution requires a browser session dependency', id));
        return;
      }
      const group = {
        id: '',
        name: '',
        enabled: true,
        session: 'isolated',
        execution: 'serial',
        concurrency: 1,
        setup: [],
        teardown: [],
        beforeEach: [],
        cases: [definition.id],
        failFast: false,
        video: false,
        repair: project.repair,
        sessionStorage: []
      };
      let session;
      let unlockGroup;
      let unlockCase;
      const executionId = id();
      let execution;
      let timer;
      try {
        var _ref4, _definition$timeoutMs2;
        unlockGroup = await groupSlots.acquire(control.signal);
        unlockCase = await caseSlots.acquire(control.signal);
        execution = control.forExecution(executionId);
        execution.start();
        timer = setTimeout(() => execution.cancel(new Error('Case timeout exceeded')), (_ref4 = (_definition$timeoutMs2 = definition.timeoutMs) !== null && _definition$timeoutMs2 !== void 0 ? _definition$timeoutMs2 : project.timeouts.case) !== null && _ref4 !== void 0 ? _ref4 : 600000);
        session = await deps.openStandalone(definition, snapshot, execution.signal);
        const result = await deps.runCase(group, definition, session, request.mode === 'replay' ? 'replay' : 'model', execution);
        const completed = {
          ...result,
          executionId,
          groupId: '',
          activeMs: execution.activeClock.elapsedMs,
          handoffMs: execution.handoffMs
        };
        cases.push(completed);
        await recordRepair(completed, group, definition);
      } catch (error) {
        var _execution2;
        cases.push(statusResult('', definition, (_execution2 = execution) !== null && _execution2 !== void 0 && _execution2.signal.aborted || control.signal.aborted ? 'cancelled' : 'error', errorMessage(error), () => executionId));
      } finally {
        var _unlockCase, _unlockGroup;
        if (timer) clearTimeout(timer);
        if (session) try {
          await session.close();
        } catch (error) {
          errors.push(`Standalone '${definition.id}' cleanup failed: ${errorMessage(error)}`);
        }
        (_unlockCase = unlockCase) === null || _unlockCase === void 0 || _unlockCase();
        (_unlockGroup = unlockGroup) === null || _unlockGroup === void 0 || _unlockGroup();
      }
    }));
  }
  return {
    runId,
    cases,
    ...(repairs.length ? {
      repairs
    } : {}),
    errors,
    groupIssues
  };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJyYW5kb21VVUlEIiwiUnVuQ29udHJvbCIsInJlcGFpclBvbGljeUZvciIsIlNlbWFwaG9yZSIsImFjdGl2ZSIsInF1ZXVlIiwiY29uc3RydWN0b3IiLCJsaW1pdCIsImFjcXVpcmUiLCJzaWduYWwiLCJhYm9ydGVkIiwiUHJvbWlzZSIsInJlamVjdCIsImFib3J0RXJyb3IiLCJyZWFzb24iLCJyZXNvbHZlIiwid2FpdGVyIiwiYWJvcnQiLCJpbmRleCIsImluZGV4T2YiLCJzcGxpY2UiLCJhZGRFdmVudExpc3RlbmVyIiwib25jZSIsInB1c2giLCJkcmFpbiIsImxlbmd0aCIsInNoaWZ0IiwicmVtb3ZlRXZlbnRMaXN0ZW5lciIsInJlbGVhc2VkIiwiZSIsIkVycm9yIiwidW5kZWZpbmVkIiwiU3RyaW5nIiwibmFtZSIsInN0YXR1c1Jlc3VsdCIsImdyb3VwSWQiLCJkZWZpbml0aW9uIiwic3RhdHVzIiwiaWQiLCJub3ciLCJEYXRlIiwidG9JU09TdHJpbmciLCJleGVjdXRpb25JZCIsImNhc2VJZCIsIm1vZGUiLCJjbGVhbnVwIiwiZXJyb3JzIiwiYXNzZXJ0aW9ucyIsImFydGlmYWN0cyIsInVzYWdlIiwiaW5wdXRUb2tlbnMiLCJvdXRwdXRUb2tlbnMiLCJtb2RlbENhbGxzIiwic3RhcnRlZEF0IiwiZW5kZWRBdCIsImFjdGl2ZU1zIiwiaGFuZG9mZk1zIiwic2NoZWR1bGUiLCJzbmFwc2hvdCIsInJlcXVlc3QiLCJkZXBzIiwiX3JlZiIsIl9yZWYyIiwiX2RlcHMkcnVuSWQiLCJfZGVwcyRpZCIsIl9kZXBzJGlkMiIsIl9kZXBzJGNvbnRyb2wiLCJwcm9qZWN0IiwicnVuSWQiLCJjYWxsIiwiY29udHJvbCIsImdyb3VwcyIsIk9iamVjdCIsInZhbHVlcyIsImZpbHRlciIsImdyb3VwIiwiZW5hYmxlZCIsImdyb3VwSWRzIiwiaW5jbHVkZXMiLCJncm91cGVkQ2FzZXMiLCJTZXQiLCJmbGF0TWFwIiwiY2FzZXMiLCJncm91cFNsb3RzIiwibWF4R3JvdXBzIiwiY2FzZVNsb3RzIiwibWF4Q2FzZXMiLCJncm91cElzc3VlcyIsInJlcGFpcnMiLCJyZWNvcmRSZXBhaXIiLCJvcmlnaW5hbCIsInBhcmVudEV4ZWN1dGlvbklkIiwicmVwYWlyQ2FzZSIsImluaGVyaXRlZFBvbGljeSIsIm1heEF0dGVtcHRzIiwicG9saWN5IiwiYWxsb3dTaWRlRWZmZWN0cyIsImFsbG93UmVwbGF5U2lkZUVmZmVjdHMiLCJyZXN1bHQiLCJzdHJ1Y3R1cmVkQ2xvbmUiLCJvcmlnaW5hbEV4ZWN1dGlvbklkIiwiZXJyb3IiLCJkaWFnbm9zaXMiLCJlcnJvck1lc3NhZ2UiLCJydW5Hcm91cCIsInJlbGVhc2VHcm91cCIsInNlc3Npb24iLCJzZXR1cEZhaWxlZCIsInNlbGVjdGVkIiwibWFwIiwiQm9vbGVhbiIsImNhc2VJZHMiLCJncm91cENhc2VTbG90cyIsImV4ZWN1dGlvbiIsImNvbmN1cnJlbmN5IiwicmVtYWluaW5nIiwiaXRlbSIsIm9wZW5Hcm91cCIsInJlZiIsInNldHVwIiwicnVuR3JvdXBTY3JpcHQiLCJwaGFzZSIsIm1lc3NhZ2UiLCJkZWxldGUiLCJmYWlsZWQiLCJ3b3JrZXJzIiwiQXJyYXkiLCJmcm9tIiwiTWF0aCIsIm1pbiIsInNpemUiLCJmYWlsRmFzdCIsImZpbmQiLCJoYXMiLCJ1bmxvY2tHbG9iYWwiLCJ1bmxvY2tMb2NhbCIsInRpbWVyIiwiX3JlZjMiLCJfZGVmaW5pdGlvbiR0aW1lb3V0TXMiLCJmb3JFeGVjdXRpb24iLCJzdGFydCIsInRpbWVvdXRNcyIsInRpbWVvdXRzIiwiY2FzZSIsInNldFRpbWVvdXQiLCJjYW5jZWwiLCJydW5DYXNlIiwiY29tcGxldGVkIiwiYWN0aXZlQ2xvY2siLCJlbGFwc2VkTXMiLCJfZXhlY3V0aW9uIiwid2FzQ2FuY2VsbGVkIiwiX3VubG9ja0xvY2FsIiwiX3VubG9ja0dsb2JhbCIsImNsZWFyVGltZW91dCIsImFsbCIsIl9yZWxlYXNlR3JvdXAiLCJfcHJvamVjdCR0aW1lb3V0cyRjbGUiLCJfcHJvamVjdCR0aW1lb3V0cyRjbGUyIiwiY2xlYW51cFRpbWVyIiwicmVqZWN0RGVhZGxpbmUiLCJjbGVhbnVwQ29udHJvbGxlciIsIkFib3J0Q29udHJvbGxlciIsImRlYWRsaW5lIiwiX3Jlc29sdmUiLCJkZWFkbGluZUVycm9yIiwiZGVhZGxpbmVFeGNlZWRlZCIsImRlYWRsaW5lUmVjb3JkZWQiLCJpbmNvbXBsZXRlIiwidGVhcmRvd24iLCJ3b3JrIiwicmFjZSIsImNsb3NlV29yayIsImNsb3NlIiwic3RhbmRhbG9uZSIsIm9wZW5TdGFuZGFsb25lIiwiYmVmb3JlRWFjaCIsInZpZGVvIiwicmVwYWlyIiwic2Vzc2lvblN0b3JhZ2UiLCJ1bmxvY2tHcm91cCIsInVubG9ja0Nhc2UiLCJfcmVmNCIsIl9kZWZpbml0aW9uJHRpbWVvdXRNczIiLCJfZXhlY3V0aW9uMiIsIl91bmxvY2tDYXNlIiwiX3VubG9ja0dyb3VwIl0sInNvdXJjZXMiOlsic2NoZWR1bGVyLnRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHJhbmRvbVVVSUQgfSBmcm9tICdub2RlOmNyeXB0byc7XG5pbXBvcnQgdHlwZSB7IENhc2VEZWZpbml0aW9uLCBHcm91cERlZmluaXRpb24sIEpzb24sIFJlcGFpclBvbGljeSwgU2NyaXB0UmVmIH0gZnJvbSAnLi4vZG9tYWluL2RlZmluaXRpb25zLmpzJztcbmltcG9ydCB0eXBlIHsgQ2FzZVJlc3VsdCwgRXhlY3V0aW9uTW9kZSwgR3JvdXBJc3N1ZSwgUmVwYWlyUmVjb3JkLCBSdW5SZXF1ZXN0LCBSdW5SZXN1bHQsIFN0YXR1cyB9IGZyb20gJy4uL2RvbWFpbi9leGVjdXRpb24uanMnO1xuaW1wb3J0IHR5cGUgeyBSZXBhaXJSZXN1bHQgfSBmcm9tICcuL3JlcGFpci5qcyc7XG5pbXBvcnQgdHlwZSB7IFByb2plY3RTbmFwc2hvdCB9IGZyb20gJy4uL3NjcmlwdHMvc25hcHNob3QuanMnO1xuaW1wb3J0IHsgRXhlY3V0aW9uQ29udHJvbCwgUnVuQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcyc7XG5pbXBvcnQgeyByZXBhaXJQb2xpY3lGb3IgfSBmcm9tICcuL3JlcGFpci5qcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2NoZWR1bGVyU2Vzc2lvbiB7XG4gIHNldHVwUGFnZT86IHVua25vd247XG4gIHNldHVwQ29udGV4dD86IHVua25vd247XG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD47XG59XG5leHBvcnQgaW50ZXJmYWNlIFNjaGVkdWxlckRlcGVuZGVuY2llcyB7XG4gIG9wZW5Hcm91cChncm91cDogR3JvdXBEZWZpbml0aW9uLCBzbmFwc2hvdDogUHJvamVjdFNuYXBzaG90LCBzaWduYWw6IEFib3J0U2lnbmFsKTogUHJvbWlzZTxTY2hlZHVsZXJTZXNzaW9uPjtcbiAgb3BlblN0YW5kYWxvbmU/KGRlZmluaXRpb246IENhc2VEZWZpbml0aW9uLCBzbmFwc2hvdDogUHJvamVjdFNuYXBzaG90LCBzaWduYWw6IEFib3J0U2lnbmFsKTogUHJvbWlzZTxTY2hlZHVsZXJTZXNzaW9uPjtcbiAgcnVuR3JvdXBTY3JpcHQoZ3JvdXA6IEdyb3VwRGVmaW5pdGlvbiwgcGhhc2U6ICdzZXR1cCcgfCAndGVhcmRvd24nLCByZWY6IFNjcmlwdFJlZiwgc2Vzc2lvbjogU2NoZWR1bGVyU2Vzc2lvbiwgc2lnbmFsOiBBYm9ydFNpZ25hbCk6IFByb21pc2U8SnNvbj47XG4gIHJ1bkNhc2UoZ3JvdXA6IEdyb3VwRGVmaW5pdGlvbiwgZGVmaW5pdGlvbjogQ2FzZURlZmluaXRpb24sIHNlc3Npb246IFNjaGVkdWxlclNlc3Npb24sIG1vZGU6IEV4ZWN1dGlvbk1vZGUsIGNvbnRyb2w6IEV4ZWN1dGlvbkNvbnRyb2wpOiBQcm9taXNlPENhc2VSZXN1bHQ+O1xuICByZXBhaXJDYXNlPyhvcmlnaW5hbDogUmVhZG9ubHk8Q2FzZVJlc3VsdD4sIGdyb3VwOiBHcm91cERlZmluaXRpb24sIGRlZmluaXRpb246IENhc2VEZWZpbml0aW9uLCBwb2xpY3k6IFJlcGFpclBvbGljeSwgc2lnbmFsOiBBYm9ydFNpZ25hbCk6IFByb21pc2U8UmVwYWlyUmVzdWx0PjtcbiAgY29udHJvbD86IFJ1bkNvbnRyb2w7XG4gIHJ1bklkPzogc3RyaW5nO1xuICBpZD86ICgpID0+IHN0cmluZztcbiAgbm93PzogKCkgPT4gbnVtYmVyO1xufVxuXG5jbGFzcyBTZW1hcGhvcmUge1xuICBwcml2YXRlIGFjdGl2ZSA9IDA7XG4gIHByaXZhdGUgcmVhZG9ubHkgcXVldWU6IEFycmF5PHsgcmVzb2x2ZTogKHJlbGVhc2U6ICgpID0+IHZvaWQpID0+IHZvaWQ7IHJlamVjdDogKGVycm9yOiBFcnJvcikgPT4gdm9pZDsgc2lnbmFsOiBBYm9ydFNpZ25hbDsgYWJvcnQ6ICgpID0+IHZvaWQgfT4gPSBbXTtcbiAgY29uc3RydWN0b3IocHJpdmF0ZSByZWFkb25seSBsaW1pdDogbnVtYmVyKSB7fVxuICBhY3F1aXJlKHNpZ25hbDogQWJvcnRTaWduYWwpOiBQcm9taXNlPCgpID0+IHZvaWQ+IHtcbiAgICBpZiAoc2lnbmFsLmFib3J0ZWQpIHJldHVybiBQcm9taXNlLnJlamVjdChhYm9ydEVycm9yKHNpZ25hbC5yZWFzb24pKTtcbiAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUsIHJlamVjdCkgPT4ge1xuICAgICAgY29uc3Qgd2FpdGVyID0geyByZXNvbHZlLCByZWplY3QsIHNpZ25hbCwgYWJvcnQ6ICgpID0+IHt9IH07XG4gICAgICB3YWl0ZXIuYWJvcnQgPSAoKSA9PiB7IGNvbnN0IGluZGV4ID0gdGhpcy5xdWV1ZS5pbmRleE9mKHdhaXRlcik7IGlmIChpbmRleCA+PSAwKSB0aGlzLnF1ZXVlLnNwbGljZShpbmRleCwgMSk7IHJlamVjdChhYm9ydEVycm9yKHNpZ25hbC5yZWFzb24pKTsgfTtcbiAgICAgIHNpZ25hbC5hZGRFdmVudExpc3RlbmVyKCdhYm9ydCcsIHdhaXRlci5hYm9ydCwgeyBvbmNlOiB0cnVlIH0pO1xuICAgICAgdGhpcy5xdWV1ZS5wdXNoKHdhaXRlcik7IHRoaXMuZHJhaW4oKTtcbiAgICB9KTtcbiAgfVxuICBwcml2YXRlIGRyYWluKCk6IHZvaWQge1xuICAgIHdoaWxlICh0aGlzLmFjdGl2ZSA8IHRoaXMubGltaXQgJiYgdGhpcy5xdWV1ZS5sZW5ndGgpIHtcbiAgICAgIGNvbnN0IHdhaXRlciA9IHRoaXMucXVldWUuc2hpZnQoKSE7XG4gICAgICB3YWl0ZXIuc2lnbmFsLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ2Fib3J0Jywgd2FpdGVyLmFib3J0KTtcbiAgICAgIGlmICh3YWl0ZXIuc2lnbmFsLmFib3J0ZWQpIHsgd2FpdGVyLnJlamVjdChhYm9ydEVycm9yKHdhaXRlci5zaWduYWwucmVhc29uKSk7IGNvbnRpbnVlOyB9XG4gICAgICB0aGlzLmFjdGl2ZSsrO1xuICAgICAgbGV0IHJlbGVhc2VkID0gZmFsc2U7XG4gICAgICB3YWl0ZXIucmVzb2x2ZSgoKSA9PiB7IGlmIChyZWxlYXNlZCkgcmV0dXJuOyByZWxlYXNlZCA9IHRydWU7IHRoaXMuYWN0aXZlLS07IHRoaXMuZHJhaW4oKTsgfSk7XG4gICAgfVxuICB9XG59XG5cbmZ1bmN0aW9uIGFib3J0RXJyb3IocmVhc29uOiB1bmtub3duKTogRXJyb3IgeyBjb25zdCBlID0gcmVhc29uIGluc3RhbmNlb2YgRXJyb3IgPyByZWFzb24gOiBuZXcgRXJyb3IocmVhc29uID09PSB1bmRlZmluZWQgPyAnUnVuIGNhbmNlbGxlZCcgOiBTdHJpbmcocmVhc29uKSk7IGlmICghZS5uYW1lIHx8IGUubmFtZSA9PT0gJ0Vycm9yJykgZS5uYW1lID0gJ0Fib3J0RXJyb3InOyByZXR1cm4gZTsgfVxuZnVuY3Rpb24gc3RhdHVzUmVzdWx0KGdyb3VwSWQ6IHN0cmluZywgZGVmaW5pdGlvbjogQ2FzZURlZmluaXRpb24sIHN0YXR1czogU3RhdHVzLCByZWFzb246IHN0cmluZywgaWQ6ICgpID0+IHN0cmluZyk6IENhc2VSZXN1bHQge1xuICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCk7XG4gIHJldHVybiB7IGV4ZWN1dGlvbklkOiBpZCgpLCBncm91cElkLCBjYXNlSWQ6IGRlZmluaXRpb24uaWQsIG1vZGU6ICdtb2RlbCcsIHN0YXR1cywgcmVhc29uLCBjbGVhbnVwOiB7IHN0YXR1czogJ3Bhc3NlZCcsIGVycm9yczogW10gfSwgYXNzZXJ0aW9uczogW10sIGFydGlmYWN0czogW10sIHVzYWdlOiB7IGlucHV0VG9rZW5zOiBudWxsLCBvdXRwdXRUb2tlbnM6IG51bGwgfSwgbW9kZWxDYWxsczogMCwgc3RhcnRlZEF0OiBub3csIGVuZGVkQXQ6IG5vdywgYWN0aXZlTXM6IDAsIGhhbmRvZmZNczogMCB9O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2NoZWR1bGUoc25hcHNob3Q6IFByb2plY3RTbmFwc2hvdCwgcmVxdWVzdDogUnVuUmVxdWVzdCwgZGVwczogU2NoZWR1bGVyRGVwZW5kZW5jaWVzKTogUHJvbWlzZTxSdW5SZXN1bHQ+IHtcbiAgY29uc3QgcHJvamVjdCA9IHNuYXBzaG90LnByb2plY3Q7XG4gIGNvbnN0IHJ1bklkID0gZGVwcy5ydW5JZCA/PyBzbmFwc2hvdC5ydW5JZCA/PyBkZXBzLmlkPy4oKSA/PyByYW5kb21VVUlEKCk7XG4gIGNvbnN0IGlkID0gZGVwcy5pZCA/PyByYW5kb21VVUlEO1xuICBjb25zdCBjb250cm9sID0gZGVwcy5jb250cm9sID8/IG5ldyBSdW5Db250cm9sKCk7XG4gIGNvbnN0IGdyb3VwcyA9IE9iamVjdC52YWx1ZXMocHJvamVjdC5ncm91cHMpLmZpbHRlcigoZ3JvdXApID0+IGdyb3VwLmVuYWJsZWQgJiYgKCFyZXF1ZXN0Lmdyb3VwSWRzIHx8IHJlcXVlc3QuZ3JvdXBJZHMuaW5jbHVkZXMoZ3JvdXAuaWQpKSk7XG4gIGNvbnN0IGdyb3VwZWRDYXNlcyA9IG5ldyBTZXQoT2JqZWN0LnZhbHVlcyhwcm9qZWN0Lmdyb3VwcykuZmxhdE1hcCgoZ3JvdXApID0+IGdyb3VwLmNhc2VzKSk7XG4gIGNvbnN0IGdyb3VwU2xvdHMgPSBuZXcgU2VtYXBob3JlKHByb2plY3QubWF4R3JvdXBzKTtcbiAgY29uc3QgY2FzZVNsb3RzID0gbmV3IFNlbWFwaG9yZShwcm9qZWN0Lm1heENhc2VzKTtcbiAgY29uc3QgY2FzZXM6IENhc2VSZXN1bHRbXSA9IFtdO1xuICBjb25zdCBlcnJvcnM6IHN0cmluZ1tdID0gW107XG4gIGNvbnN0IGdyb3VwSXNzdWVzOiBHcm91cElzc3VlW10gPSBbXTtcbiAgY29uc3QgcmVwYWlyczogUmVwYWlyUmVjb3JkW10gPSBbXTtcbiAgY29uc3QgcmVjb3JkUmVwYWlyID0gYXN5bmMgKG9yaWdpbmFsOiBDYXNlUmVzdWx0LCBncm91cDogR3JvdXBEZWZpbml0aW9uLCBkZWZpbml0aW9uOiBDYXNlRGVmaW5pdGlvbik6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgIGlmICghWydmYWlsZWQnLCAnZXJyb3InXS5pbmNsdWRlcyhvcmlnaW5hbC5zdGF0dXMpIHx8IG9yaWdpbmFsLm1vZGUgIT09ICdyZXBsYXknIHx8IG9yaWdpbmFsLnBhcmVudEV4ZWN1dGlvbklkIHx8IGNvbnRyb2wuc2lnbmFsLmFib3J0ZWQgfHwgIWRlcHMucmVwYWlyQ2FzZSkgcmV0dXJuO1xuICAgIGNvbnN0IGluaGVyaXRlZFBvbGljeSA9IHJlcGFpclBvbGljeUZvcihncm91cCwgcHJvamVjdCk7XG4gICAgaWYgKCFpbmhlcml0ZWRQb2xpY3kuZW5hYmxlZCB8fCBpbmhlcml0ZWRQb2xpY3kubWF4QXR0ZW1wdHMgPD0gMCkgcmV0dXJuO1xuICAgIGNvbnN0IHBvbGljeSA9IHsgLi4uaW5oZXJpdGVkUG9saWN5LCBhbGxvd1NpZGVFZmZlY3RzOiBpbmhlcml0ZWRQb2xpY3kuYWxsb3dTaWRlRWZmZWN0cyAmJiBkZWZpbml0aW9uLmFsbG93UmVwbGF5U2lkZUVmZmVjdHMgfTtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZGVwcy5yZXBhaXJDYXNlKHN0cnVjdHVyZWRDbG9uZShvcmlnaW5hbCksIGdyb3VwLCBkZWZpbml0aW9uLCBwb2xpY3ksIGNvbnRyb2wuc2lnbmFsKTtcbiAgICAgIHJlcGFpcnMucHVzaCh7IG9yaWdpbmFsRXhlY3V0aW9uSWQ6IG9yaWdpbmFsLmV4ZWN1dGlvbklkLCBncm91cElkOiBncm91cC5pZCwgY2FzZUlkOiBkZWZpbml0aW9uLmlkLCAuLi5yZXN1bHQgfSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGlmICghY29udHJvbC5zaWduYWwuYWJvcnRlZCkgcmVwYWlycy5wdXNoKHsgb3JpZ2luYWxFeGVjdXRpb25JZDogb3JpZ2luYWwuZXhlY3V0aW9uSWQsIGdyb3VwSWQ6IGdyb3VwLmlkLCBjYXNlSWQ6IGRlZmluaXRpb24uaWQsIGRpYWdub3NpczogeyBlcnJvcjogZXJyb3JNZXNzYWdlKGVycm9yKSB9IH0pO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBydW5Hcm91cCA9IGFzeW5jIChncm91cDogR3JvdXBEZWZpbml0aW9uKTogUHJvbWlzZTx2b2lkPiA9PiB7XG4gICAgbGV0IHJlbGVhc2VHcm91cDogKCgpID0+IHZvaWQpIHwgdW5kZWZpbmVkO1xuICAgIGxldCBzZXNzaW9uOiBTY2hlZHVsZXJTZXNzaW9uIHwgdW5kZWZpbmVkO1xuICAgIGxldCBzZXR1cEZhaWxlZCA9IGZhbHNlO1xuICAgIGNvbnN0IHNlbGVjdGVkID0gZ3JvdXAuY2FzZXMubWFwKChjYXNlSWQpID0+IHByb2plY3QuY2FzZXNbY2FzZUlkXSkuZmlsdGVyKChkZWZpbml0aW9uKTogZGVmaW5pdGlvbiBpcyBDYXNlRGVmaW5pdGlvbiA9PiBCb29sZWFuKGRlZmluaXRpb24/LmVuYWJsZWQpICYmICghcmVxdWVzdC5jYXNlSWRzIHx8IHJlcXVlc3QuY2FzZUlkcy5pbmNsdWRlcyhkZWZpbml0aW9uLmlkKSkpO1xuICAgIGNvbnN0IGdyb3VwQ2FzZVNsb3RzID0gbmV3IFNlbWFwaG9yZShncm91cC5leGVjdXRpb24gPT09ICdzZXJpYWwnID8gMSA6IGdyb3VwLmNvbmN1cnJlbmN5KTtcbiAgICBjb25zdCByZW1haW5pbmcgPSBuZXcgU2V0KHNlbGVjdGVkLm1hcCgoaXRlbSkgPT4gaXRlbS5pZCkpO1xuICAgIHRyeSB7XG4gICAgICByZWxlYXNlR3JvdXAgPSBhd2FpdCBncm91cFNsb3RzLmFjcXVpcmUoY29udHJvbC5zaWduYWwpO1xuICAgICAgaWYgKGNvbnRyb2wuc2lnbmFsLmFib3J0ZWQpIHRocm93IGFib3J0RXJyb3IoY29udHJvbC5zaWduYWwucmVhc29uKTtcbiAgICAgIHNlc3Npb24gPSBhd2FpdCBkZXBzLm9wZW5Hcm91cChncm91cCwgc25hcHNob3QsIGNvbnRyb2wuc2lnbmFsKTtcbiAgICAgIGZvciAoY29uc3QgcmVmIG9mIGdyb3VwLnNldHVwKSB7XG4gICAgICAgIGlmIChjb250cm9sLnNpZ25hbC5hYm9ydGVkKSBicmVhaztcbiAgICAgICAgdHJ5IHsgYXdhaXQgZGVwcy5ydW5Hcm91cFNjcmlwdChncm91cCwgJ3NldHVwJywgcmVmLCBzZXNzaW9uLCBjb250cm9sLnNpZ25hbCk7IH1cbiAgICAgICAgY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgICAgaWYgKCFjb250cm9sLnNpZ25hbC5hYm9ydGVkKSB7IHNldHVwRmFpbGVkID0gdHJ1ZTsgZ3JvdXBJc3N1ZXMucHVzaCh7IGdyb3VwSWQ6IGdyb3VwLmlkLCBwaGFzZTogJ3NldHVwJywgbWVzc2FnZTogZXJyb3JNZXNzYWdlKGVycm9yKSB9KTsgZXJyb3JzLnB1c2goYEdyb3VwICcke2dyb3VwLmlkfScgc2V0dXAgZmFpbGVkOiAke2Vycm9yTWVzc2FnZShlcnJvcil9YCk7IH1cbiAgICAgICAgICBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKHNldHVwRmFpbGVkKSB7XG4gICAgICAgIGZvciAoY29uc3QgZGVmaW5pdGlvbiBvZiBzZWxlY3RlZCkgeyByZW1haW5pbmcuZGVsZXRlKGRlZmluaXRpb24uaWQpOyBjYXNlcy5wdXNoKHN0YXR1c1Jlc3VsdChncm91cC5pZCwgZGVmaW5pdGlvbiwgJ2Jsb2NrZWQnLCAnR3JvdXAgc2V0dXAgZmFpbGVkJywgaWQpKTsgfVxuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBsZXQgZmFpbGVkID0gZmFsc2U7XG4gICAgICBjb25zdCB3b3JrZXJzID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogTWF0aC5taW4oc2VsZWN0ZWQubGVuZ3RoLCBncm91cC5leGVjdXRpb24gPT09ICdzZXJpYWwnID8gMSA6IGdyb3VwLmNvbmN1cnJlbmN5KSB9LCBhc3luYyAoKSA9PiB7XG4gICAgICAgIHdoaWxlIChyZW1haW5pbmcuc2l6ZSAmJiAhY29udHJvbC5zaWduYWwuYWJvcnRlZCAmJiAhKGdyb3VwLmZhaWxGYXN0ICYmIGZhaWxlZCkpIHtcbiAgICAgICAgICBjb25zdCBkZWZpbml0aW9uID0gc2VsZWN0ZWQuZmluZCgoaXRlbSkgPT4gcmVtYWluaW5nLmhhcyhpdGVtLmlkKSk7XG4gICAgICAgICAgaWYgKCFkZWZpbml0aW9uKSByZXR1cm47XG4gICAgICAgICAgcmVtYWluaW5nLmRlbGV0ZShkZWZpbml0aW9uLmlkKTtcbiAgICAgICAgICBsZXQgdW5sb2NrR2xvYmFsOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gICAgICAgICAgbGV0IHVubG9ja0xvY2FsOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gICAgICAgICAgY29uc3QgZXhlY3V0aW9uSWQgPSBpZCgpO1xuICAgICAgICAgIGxldCBleGVjdXRpb246IEV4ZWN1dGlvbkNvbnRyb2wgfCB1bmRlZmluZWQ7XG4gICAgICAgICAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IHVuZGVmaW5lZDtcbiAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgLy8gUXVvdGFzIGFyZSBhbHdheXMgYWNxdWlyZWQgaW4gdGhpcyBvcmRlcjogZ2xvYmFsIGNhc2UsIHRoZW4gZ3JvdXAgY2FzZS5cbiAgICAgICAgICAgIHVubG9ja0dsb2JhbCA9IGF3YWl0IGNhc2VTbG90cy5hY3F1aXJlKGNvbnRyb2wuc2lnbmFsKTtcbiAgICAgICAgICAgIHVubG9ja0xvY2FsID0gYXdhaXQgZ3JvdXBDYXNlU2xvdHMuYWNxdWlyZShjb250cm9sLnNpZ25hbCk7XG4gICAgICAgICAgICBpZiAoZ3JvdXAuZmFpbEZhc3QgJiYgZmFpbGVkKSB7XG4gICAgICAgICAgICAgIGNhc2VzLnB1c2goc3RhdHVzUmVzdWx0KGdyb3VwLmlkLCBkZWZpbml0aW9uLCAnc2tpcHBlZCcsICdTdG9wcGVkIGJ5IGZhaWxGYXN0JywgKCkgPT4gZXhlY3V0aW9uSWQpKTtcbiAgICAgICAgICAgICAgY29udGludWU7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBleGVjdXRpb24gPSBjb250cm9sLmZvckV4ZWN1dGlvbihleGVjdXRpb25JZCk7XG4gICAgICAgICAgICBleGVjdXRpb24uc3RhcnQoKTtcbiAgICAgICAgICAgIGNvbnN0IHRpbWVvdXRNcyA9IGRlZmluaXRpb24udGltZW91dE1zID8/IHByb2plY3QudGltZW91dHMuY2FzZSA/PyA2MDBfMDAwO1xuICAgICAgICAgICAgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IGV4ZWN1dGlvbiEuY2FuY2VsKG5ldyBFcnJvcignQ2FzZSB0aW1lb3V0IGV4Y2VlZGVkJykpLCB0aW1lb3V0TXMpO1xuICAgICAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZGVwcy5ydW5DYXNlKGdyb3VwLCBkZWZpbml0aW9uLCBzZXNzaW9uISwgcmVxdWVzdC5tb2RlID09PSAncmVwbGF5JyA/ICdyZXBsYXknIDogcmVxdWVzdC5tb2RlID09PSAnbW9kZWwnID8gJ21vZGVsJyA6ICdtb2RlbCcsIGV4ZWN1dGlvbik7XG4gICAgICAgICAgICBjb25zdCBjb21wbGV0ZWQgPSB7IC4uLnJlc3VsdCwgZXhlY3V0aW9uSWQsIGdyb3VwSWQ6IGdyb3VwLmlkLCBhY3RpdmVNczogZXhlY3V0aW9uLmFjdGl2ZUNsb2NrLmVsYXBzZWRNcywgaGFuZG9mZk1zOiBleGVjdXRpb24uaGFuZG9mZk1zIH07XG4gICAgICAgICAgICBjYXNlcy5wdXNoKGNvbXBsZXRlZCk7XG4gICAgICAgICAgICBpZiAocmVzdWx0LnN0YXR1cyAhPT0gJ3Bhc3NlZCcgJiYgZ3JvdXAuZmFpbEZhc3QpIGZhaWxlZCA9IHRydWU7XG4gICAgICAgICAgICBhd2FpdCByZWNvcmRSZXBhaXIoY29tcGxldGVkLCBncm91cCwgZGVmaW5pdGlvbik7XG4gICAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICAgIGNvbnN0IHdhc0NhbmNlbGxlZCA9IGV4ZWN1dGlvbj8uc2lnbmFsLmFib3J0ZWQgfHwgY29udHJvbC5zaWduYWwuYWJvcnRlZDtcbiAgICAgICAgICAgIGNvbnN0IHJlc3VsdCA9IHN0YXR1c1Jlc3VsdChncm91cC5pZCwgZGVmaW5pdGlvbiwgd2FzQ2FuY2VsbGVkID8gJ2NhbmNlbGxlZCcgOiAnZXJyb3InLCBlcnJvck1lc3NhZ2UoZXJyb3IpLCAoKSA9PiBleGVjdXRpb25JZCk7XG4gICAgICAgICAgICBjYXNlcy5wdXNoKHJlc3VsdCk7XG4gICAgICAgICAgICBpZiAoIXdhc0NhbmNlbGxlZCAmJiBncm91cC5mYWlsRmFzdCkgZmFpbGVkID0gdHJ1ZTtcbiAgICAgICAgICB9IGZpbmFsbHkgeyBpZiAodGltZXIpIGNsZWFyVGltZW91dCh0aW1lcik7IHVubG9ja0xvY2FsPy4oKTsgdW5sb2NrR2xvYmFsPy4oKTsgfVxuICAgICAgICB9XG4gICAgICB9KTtcbiAgICAgIGF3YWl0IFByb21pc2UuYWxsKHdvcmtlcnMpO1xuICAgICAgZm9yIChjb25zdCBkZWZpbml0aW9uIG9mIHNlbGVjdGVkKSBpZiAocmVtYWluaW5nLmhhcyhkZWZpbml0aW9uLmlkKSkge1xuICAgICAgICByZW1haW5pbmcuZGVsZXRlKGRlZmluaXRpb24uaWQpO1xuICAgICAgICBjYXNlcy5wdXNoKHN0YXR1c1Jlc3VsdChncm91cC5pZCwgZGVmaW5pdGlvbiwgZ3JvdXAuZmFpbEZhc3QgJiYgZmFpbGVkID8gJ3NraXBwZWQnIDogJ2NhbmNlbGxlZCcsIGdyb3VwLmZhaWxGYXN0ICYmIGZhaWxlZCA/ICdTdG9wcGVkIGJ5IGZhaWxGYXN0JyA6ICdSdW4gY2FuY2VsbGVkJywgaWQpKTtcbiAgICAgIH1cbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgaWYgKCFjb250cm9sLnNpZ25hbC5hYm9ydGVkKSB7XG4gICAgICAgIGVycm9ycy5wdXNoKGBHcm91cCAnJHtncm91cC5pZH0nIGNvdWxkIG5vdCBzdGFydDogJHtlcnJvck1lc3NhZ2UoZXJyb3IpfWApO1xuICAgICAgICBmb3IgKGNvbnN0IGRlZmluaXRpb24gb2Ygc2VsZWN0ZWQpIGlmIChyZW1haW5pbmcuZGVsZXRlKGRlZmluaXRpb24uaWQpKSBjYXNlcy5wdXNoKHN0YXR1c1Jlc3VsdChncm91cC5pZCwgZGVmaW5pdGlvbiwgJ2Jsb2NrZWQnLCBlcnJvck1lc3NhZ2UoZXJyb3IpLCBpZCkpO1xuICAgICAgfSBlbHNlIGZvciAoY29uc3QgZGVmaW5pdGlvbiBvZiBzZWxlY3RlZCkgaWYgKHJlbWFpbmluZy5kZWxldGUoZGVmaW5pdGlvbi5pZCkpIGNhc2VzLnB1c2goc3RhdHVzUmVzdWx0KGdyb3VwLmlkLCBkZWZpbml0aW9uLCAnY2FuY2VsbGVkJywgJ1J1biBjYW5jZWxsZWQnLCBpZCkpO1xuICAgIH0gZmluYWxseSB7XG4gICAgICBpZiAoc2Vzc2lvbikge1xuICAgICAgICBsZXQgY2xlYW51cFRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IHVuZGVmaW5lZDtcbiAgICAgICAgbGV0IHJlamVjdERlYWRsaW5lITogKGVycm9yOiBFcnJvcikgPT4gdm9pZDtcbiAgICAgICAgY29uc3QgY2xlYW51cENvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gICAgICAgIGNvbnN0IGRlYWRsaW5lID0gbmV3IFByb21pc2U8bmV2ZXI+KChfcmVzb2x2ZSwgcmVqZWN0KSA9PiB7IHJlamVjdERlYWRsaW5lID0gcmVqZWN0OyB9KTtcbiAgICAgICAgY29uc3QgZGVhZGxpbmVFcnJvciA9IG5ldyBFcnJvcihgR3JvdXAgdGVhcmRvd24gaW5jb21wbGV0ZTogY2xlYW51cCBkZWFkbGluZSBleGNlZWRlZCBhZnRlciAke3Byb2plY3QudGltZW91dHMuY2xlYW51cCA/PyA2MF8wMDB9bXNgKTtcbiAgICAgICAgbGV0IGRlYWRsaW5lRXhjZWVkZWQgPSBmYWxzZTtcbiAgICAgICAgbGV0IGRlYWRsaW5lUmVjb3JkZWQgPSBmYWxzZTtcbiAgICAgICAgY2xlYW51cFRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAgICAgZGVhZGxpbmVFeGNlZWRlZCA9IHRydWU7XG4gICAgICAgICAgY2xlYW51cENvbnRyb2xsZXIuYWJvcnQobmV3IEVycm9yKCdHcm91cCB0ZWFyZG93biBpbmNvbXBsZXRlOiBjbGVhbnVwIGRlYWRsaW5lIGV4Y2VlZGVkJykpO1xuICAgICAgICAgIHJlamVjdERlYWRsaW5lKGRlYWRsaW5lRXJyb3IpO1xuICAgICAgICB9LCBwcm9qZWN0LnRpbWVvdXRzLmNsZWFudXAgPz8gNjBfMDAwKTtcbiAgICAgICAgbGV0IGluY29tcGxldGUgPSBmYWxzZTtcbiAgICAgICAgZm9yIChjb25zdCByZWYgb2YgZ3JvdXAudGVhcmRvd24pIHtcbiAgICAgICAgICBpZiAoaW5jb21wbGV0ZSkgYnJlYWs7XG4gICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IHdvcmsgPSBkZXBzLnJ1bkdyb3VwU2NyaXB0KGdyb3VwLCAndGVhcmRvd24nLCByZWYsIHNlc3Npb24sIGNsZWFudXBDb250cm9sbGVyLnNpZ25hbCk7XG4gICAgICAgICAgICBhd2FpdCBQcm9taXNlLnJhY2UoW3dvcmssIGRlYWRsaW5lXSk7XG4gICAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICAgIGNvbnN0IG1lc3NhZ2UgPSBlcnJvck1lc3NhZ2UoZXJyb3IpO1xuICAgICAgICAgICAgaWYgKGVycm9yID09PSBkZWFkbGluZUVycm9yIHx8IGRlYWRsaW5lRXhjZWVkZWQpIHtcbiAgICAgICAgICAgICAgY29uc3QgcmVhc29uID0gZXJyb3JNZXNzYWdlKGRlYWRsaW5lRXJyb3IpO1xuICAgICAgICAgICAgICBpZiAoIWRlYWRsaW5lUmVjb3JkZWQpIHtcbiAgICAgICAgICAgICAgICBncm91cElzc3Vlcy5wdXNoKHsgZ3JvdXBJZDogZ3JvdXAuaWQsIHBoYXNlOiAndGVhcmRvd24nLCBtZXNzYWdlOiByZWFzb24gfSk7XG4gICAgICAgICAgICAgICAgZXJyb3JzLnB1c2goYEdyb3VwICcke2dyb3VwLmlkfScgdGVhcmRvd24gZmFpbGVkOiAke3JlYXNvbn1gKTtcbiAgICAgICAgICAgICAgICBkZWFkbGluZVJlY29yZGVkID0gdHJ1ZTtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICBpbmNvbXBsZXRlID0gdHJ1ZTtcbiAgICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAgIGdyb3VwSXNzdWVzLnB1c2goeyBncm91cElkOiBncm91cC5pZCwgcGhhc2U6ICd0ZWFyZG93bicsIG1lc3NhZ2UgfSk7XG4gICAgICAgICAgICAgIGVycm9ycy5wdXNoKGBHcm91cCAnJHtncm91cC5pZH0nIHRlYXJkb3duIGZhaWxlZDogJHttZXNzYWdlfWApO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgICBsZXQgY2xvc2VXb3JrOiBQcm9taXNlPHZvaWQ+O1xuICAgICAgICB0cnkgeyBjbG9zZVdvcmsgPSBzZXNzaW9uLmNsb3NlKCk7IH1cbiAgICAgICAgY2F0Y2ggKGVycm9yKSB7IGNsb3NlV29yayA9IFByb21pc2UucmVqZWN0KGVycm9yKTsgfVxuICAgICAgICB0cnkgeyBhd2FpdCBQcm9taXNlLnJhY2UoW2Nsb3NlV29yaywgZGVhZGxpbmVdKTsgfVxuICAgICAgICBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICBpZiAoZXJyb3IgPT09IGRlYWRsaW5lRXJyb3IgfHwgZGVhZGxpbmVFeGNlZWRlZCkge1xuICAgICAgICAgICAgaWYgKCFkZWFkbGluZVJlY29yZGVkKSB7XG4gICAgICAgICAgICAgIGNvbnN0IHJlYXNvbiA9IGVycm9yTWVzc2FnZShkZWFkbGluZUVycm9yKTtcbiAgICAgICAgICAgICAgZ3JvdXBJc3N1ZXMucHVzaCh7IGdyb3VwSWQ6IGdyb3VwLmlkLCBwaGFzZTogJ3RlYXJkb3duJywgbWVzc2FnZTogcmVhc29uIH0pO1xuICAgICAgICAgICAgICBlcnJvcnMucHVzaChgR3JvdXAgJyR7Z3JvdXAuaWR9JyB0ZWFyZG93biBmYWlsZWQ6ICR7cmVhc29ufWApO1xuICAgICAgICAgICAgICBkZWFkbGluZVJlY29yZGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9IGVsc2UgZ3JvdXBJc3N1ZXMucHVzaCh7IGdyb3VwSWQ6IGdyb3VwLmlkLCBwaGFzZTogJ3RlYXJkb3duJywgbWVzc2FnZTogZXJyb3JNZXNzYWdlKGVycm9yKSB9KTtcbiAgICAgICAgfSBmaW5hbGx5IHsgaWYgKGNsZWFudXBUaW1lcikgY2xlYXJUaW1lb3V0KGNsZWFudXBUaW1lcik7IH1cbiAgICAgIH1cbiAgICAgIHJlbGVhc2VHcm91cD8uKCk7XG4gICAgfVxuICB9O1xuXG4gIGF3YWl0IFByb21pc2UuYWxsKGdyb3Vwcy5tYXAocnVuR3JvdXApKTtcbiAgaWYgKHJlcXVlc3Quc3RhbmRhbG9uZSkge1xuICAgIGNvbnN0IHN0YW5kYWxvbmUgPSBPYmplY3QudmFsdWVzKHByb2plY3QuY2FzZXMpLmZpbHRlcigoZGVmaW5pdGlvbikgPT4gZGVmaW5pdGlvbi5lbmFibGVkICYmICFncm91cGVkQ2FzZXMuaGFzKGRlZmluaXRpb24uaWQpICYmICghcmVxdWVzdC5jYXNlSWRzIHx8IHJlcXVlc3QuY2FzZUlkcy5pbmNsdWRlcyhkZWZpbml0aW9uLmlkKSkpO1xuICAgIGF3YWl0IFByb21pc2UuYWxsKHN0YW5kYWxvbmUubWFwKGFzeW5jIChkZWZpbml0aW9uKSA9PiB7XG4gICAgICBpZiAoIWRlcHMub3BlblN0YW5kYWxvbmUpIHsgY2FzZXMucHVzaChzdGF0dXNSZXN1bHQoJycsIGRlZmluaXRpb24sICdibG9ja2VkJywgJ1N0YW5kYWxvbmUgZXhlY3V0aW9uIHJlcXVpcmVzIGEgYnJvd3NlciBzZXNzaW9uIGRlcGVuZGVuY3knLCBpZCkpOyByZXR1cm47IH1cbiAgICAgIGNvbnN0IGdyb3VwOiBHcm91cERlZmluaXRpb24gPSB7IGlkOiAnJywgbmFtZTogJycsIGVuYWJsZWQ6IHRydWUsIHNlc3Npb246ICdpc29sYXRlZCcsIGV4ZWN1dGlvbjogJ3NlcmlhbCcsIGNvbmN1cnJlbmN5OiAxLCBzZXR1cDogW10sIHRlYXJkb3duOiBbXSwgYmVmb3JlRWFjaDogW10sIGNhc2VzOiBbZGVmaW5pdGlvbi5pZF0sIGZhaWxGYXN0OiBmYWxzZSwgdmlkZW86IGZhbHNlLCByZXBhaXI6IHByb2plY3QucmVwYWlyLCBzZXNzaW9uU3RvcmFnZTogW10gfTtcbiAgICAgIGxldCBzZXNzaW9uOiBTY2hlZHVsZXJTZXNzaW9uIHwgdW5kZWZpbmVkO1xuICAgICAgbGV0IHVubG9ja0dyb3VwOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gICAgICBsZXQgdW5sb2NrQ2FzZTogKCgpID0+IHZvaWQpIHwgdW5kZWZpbmVkO1xuICAgICAgY29uc3QgZXhlY3V0aW9uSWQgPSBpZCgpO1xuICAgICAgbGV0IGV4ZWN1dGlvbjogRXhlY3V0aW9uQ29udHJvbCB8IHVuZGVmaW5lZDtcbiAgICAgIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCB1bmRlZmluZWQ7XG4gICAgICB0cnkge1xuICAgICAgICB1bmxvY2tHcm91cCA9IGF3YWl0IGdyb3VwU2xvdHMuYWNxdWlyZShjb250cm9sLnNpZ25hbCk7XG4gICAgICAgIHVubG9ja0Nhc2UgPSBhd2FpdCBjYXNlU2xvdHMuYWNxdWlyZShjb250cm9sLnNpZ25hbCk7XG4gICAgICAgIGV4ZWN1dGlvbiA9IGNvbnRyb2wuZm9yRXhlY3V0aW9uKGV4ZWN1dGlvbklkKTtcbiAgICAgICAgZXhlY3V0aW9uLnN0YXJ0KCk7XG4gICAgICAgIHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiBleGVjdXRpb24hLmNhbmNlbChuZXcgRXJyb3IoJ0Nhc2UgdGltZW91dCBleGNlZWRlZCcpKSwgZGVmaW5pdGlvbi50aW1lb3V0TXMgPz8gcHJvamVjdC50aW1lb3V0cy5jYXNlID8/IDYwMF8wMDApO1xuICAgICAgICBzZXNzaW9uID0gYXdhaXQgZGVwcy5vcGVuU3RhbmRhbG9uZShkZWZpbml0aW9uLCBzbmFwc2hvdCwgZXhlY3V0aW9uLnNpZ25hbCk7XG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGRlcHMucnVuQ2FzZShncm91cCwgZGVmaW5pdGlvbiwgc2Vzc2lvbiwgcmVxdWVzdC5tb2RlID09PSAncmVwbGF5JyA/ICdyZXBsYXknIDogJ21vZGVsJywgZXhlY3V0aW9uKTtcbiAgICAgICAgY29uc3QgY29tcGxldGVkID0geyAuLi5yZXN1bHQsIGV4ZWN1dGlvbklkLCBncm91cElkOiAnJywgYWN0aXZlTXM6IGV4ZWN1dGlvbi5hY3RpdmVDbG9jay5lbGFwc2VkTXMsIGhhbmRvZmZNczogZXhlY3V0aW9uLmhhbmRvZmZNcyB9O1xuICAgICAgICBjYXNlcy5wdXNoKGNvbXBsZXRlZCk7XG4gICAgICAgIGF3YWl0IHJlY29yZFJlcGFpcihjb21wbGV0ZWQsIGdyb3VwLCBkZWZpbml0aW9uKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGNhc2VzLnB1c2goc3RhdHVzUmVzdWx0KCcnLCBkZWZpbml0aW9uLCBleGVjdXRpb24/LnNpZ25hbC5hYm9ydGVkIHx8IGNvbnRyb2wuc2lnbmFsLmFib3J0ZWQgPyAnY2FuY2VsbGVkJyA6ICdlcnJvcicsIGVycm9yTWVzc2FnZShlcnJvciksICgpID0+IGV4ZWN1dGlvbklkKSk7XG4gICAgICB9IGZpbmFsbHkgeyBpZiAodGltZXIpIGNsZWFyVGltZW91dCh0aW1lcik7IGlmIChzZXNzaW9uKSB0cnkgeyBhd2FpdCBzZXNzaW9uLmNsb3NlKCk7IH0gY2F0Y2ggKGVycm9yKSB7IGVycm9ycy5wdXNoKGBTdGFuZGFsb25lICcke2RlZmluaXRpb24uaWR9JyBjbGVhbnVwIGZhaWxlZDogJHtlcnJvck1lc3NhZ2UoZXJyb3IpfWApOyB9IHVubG9ja0Nhc2U/LigpOyB1bmxvY2tHcm91cD8uKCk7IH1cbiAgICB9KSk7XG4gIH1cbiAgcmV0dXJuIHsgcnVuSWQsIGNhc2VzLCAuLi4ocmVwYWlycy5sZW5ndGggPyB7IHJlcGFpcnMgfSA6IHt9KSwgZXJyb3JzLCBncm91cElzc3VlcyB9O1xufVxuXG5mdW5jdGlvbiBlcnJvck1lc3NhZ2UoZXJyb3I6IHVua25vd24pOiBzdHJpbmcgeyByZXR1cm4gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpOyB9XG4iXSwibWFwcGluZ3MiOiJBQUFBLFNBQVNBLFVBQVUsUUFBUSxhQUFhO0FBS3hDLFNBQTJCQyxVQUFVLFFBQVEsY0FBYztBQUMzRCxTQUFTQyxlQUFlLFFBQVEsYUFBYTtBQW1CN0MsTUFBTUMsU0FBUyxDQUFDO0VBQ05DLE1BQU0sR0FBRyxDQUFDO0VBQ0RDLEtBQUssR0FBOEgsRUFBRTtFQUN0SkMsV0FBV0EsQ0FBa0JDLEtBQWEsRUFBRTtJQUFBLEtBQWZBLEtBQWEsR0FBYkEsS0FBYTtFQUFHO0VBQzdDQyxPQUFPQSxDQUFDQyxNQUFtQixFQUF1QjtJQUNoRCxJQUFJQSxNQUFNLENBQUNDLE9BQU8sRUFBRSxPQUFPQyxPQUFPLENBQUNDLE1BQU0sQ0FBQ0MsVUFBVSxDQUFDSixNQUFNLENBQUNLLE1BQU0sQ0FBQyxDQUFDO0lBQ3BFLE9BQU8sSUFBSUgsT0FBTyxDQUFDLENBQUNJLE9BQU8sRUFBRUgsTUFBTSxLQUFLO01BQ3RDLE1BQU1JLE1BQU0sR0FBRztRQUFFRCxPQUFPO1FBQUVILE1BQU07UUFBRUgsTUFBTTtRQUFFUSxLQUFLLEVBQUVBLENBQUEsS0FBTSxDQUFDO01BQUUsQ0FBQztNQUMzREQsTUFBTSxDQUFDQyxLQUFLLEdBQUcsTUFBTTtRQUFFLE1BQU1DLEtBQUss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