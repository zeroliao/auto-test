// 9208cafb921d15ce0a7a0abec6dbd230a0ef876b
import { randomUUID } from 'node:crypto';
import { OperationRecorder } from '../reports/recording.js';
import { describeAction, failureSuggestion, localizeFailure, localizeStatus } from '../reports/summary.js';
import { runAssertion, runNaturalAgent, runStep } from './step-runner.js';
function message(error) {
  return error instanceof Error ? error.message : String(error);
}
function cancelled(error, signal) {
  return signal.aborted || error instanceof Error && error.name === 'AbortError';
}
function redactJson(value) {
  if (Array.isArray(value)) return value.map(redactJson);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /password|secret|token|credential/i.test(key) ? '[REDACTED]' : redactJson(item)]));
  return value;
}
export async function runCase(definition, options, deps) {
  var _deps$now, _ref, _deps$executionId, _deps$id, _ref2, _definition$timeoutMs, _ref3, _definition$logging, _deps$groupId, _deps$now2;
  const started = new Date().toISOString();
  const start = ((_deps$now = deps.now) !== null && _deps$now !== void 0 ? _deps$now : Date.now)();
  const executionId = (_ref = (_deps$executionId = deps.executionId) !== null && _deps$executionId !== void 0 ? _deps$executionId : (_deps$id = deps.id) === null || _deps$id === void 0 ? void 0 : _deps$id.call(deps)) !== null && _ref !== void 0 ? _ref : randomUUID();
  const primaryController = new AbortController();
  const parentSignal = deps.context.signal;
  const relayAbort = () => primaryController.abort(parentSignal.reason);
  if (parentSignal.aborted) relayAbort();else parentSignal.addEventListener('abort', relayAbort, {
    once: true
  });
  const ctx = {
    ...deps.context,
    executionId,
    signal: primaryController.signal
  };
  const recorder = new OperationRecorder({
    runId: ctx.runId,
    executionId,
    caseId: definition.id,
    mode: options.mode
  });
  const timeout = setTimeout(() => primaryController.abort(new Error('Case timeout exceeded')), (_ref2 = (_definition$timeoutMs = definition.timeoutMs) !== null && _definition$timeoutMs !== void 0 ? _definition$timeoutMs : deps.caseTimeoutMs) !== null && _ref2 !== void 0 ? _ref2 : 600000);
  const assertions = [];
  const plans = [];
  let modelCalls = 0;
  let usage = {
    inputTokens: 0,
    outputTokens: 0
  };
  const addUsage = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const candidate = value;
    if (typeof candidate.inputTokens === 'number' && typeof usage.inputTokens === 'number') usage.inputTokens += candidate.inputTokens;else if (candidate.inputTokens === null) usage.inputTokens = null;
    if (typeof candidate.outputTokens === 'number' && typeof usage.outputTokens === 'number') usage.outputTokens += candidate.outputTokens;else if (candidate.outputTokens === null) usage.outputTokens = null;
  };
  const collectAgentResult = result => {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return;
    if ('plan' in result) plans.push(result.plan);
    if ('usage' in result) addUsage(result.usage);
    if ('modelCalls' in result && typeof result.modelCalls === 'number') modelCalls += result.modelCalls;
    if ('assertions' in result && Array.isArray(result.assertions)) assertions.push(...result.assertions.map(item => ({
      ...item,
      evidence: redactJson(item.evidence)
    })));
  };
  const fixed = deps.runFixedScript;
  const trackedScriptContext = target => {
    var _target$replay;
    return {
      ...target,
      ...((_target$replay = target.replay) !== null && _target$replay !== void 0 && _target$replay.runAI ? {
        replay: {
          ...target.replay,
          runAI: async (instruction, scriptContext) => {
            // Agent results already aggregate assertions and their semantic usage.
            const result = await target.replay.runAI(instruction, {
              ...scriptContext,
              assert: target.assert
            });
            collectAgentResult(result);
            return result;
          }
        }
      } : {}),
      assert: async assertion => {
        const result = await target.assert(assertion);
        assertions.push({
          ...result,
          evidence: redactJson(result.evidence)
        });
        if (result.evidence && typeof result.evidence === 'object' && !Array.isArray(result.evidence)) {
          if ('usage' in result.evidence) addUsage(result.evidence.usage);
          if ('modelCalls' in result.evidence && typeof result.evidence.modelCalls === 'number') modelCalls += result.evidence.modelCalls;
        }
        return result;
      }
    };
  };
  let primaryError;
  let status = 'pending';
  const stepDeps = {
    ...deps,
    runFixedScript: fixed ? (ref, target, args) => fixed(ref, trackedScriptContext(target), args) : undefined
  };
  const runScripts = async (refs, phase, target) => {
    for (const ref of refs) {
      if (!fixed) throw new Error(`${phase} phase failed for ${ref.ref}: fixed script runner is not configured`);
      try {
        await fixed(ref, trackedScriptContext(target));
        if (target.signal.aborted && phase !== 'cleanup') throw Object.assign(new Error('Case execution was cancelled'), {
          name: 'AbortError'
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        throw new Error(`${phase} phase failed for ${ref.ref}: ${message(error)}`, {
          cause: error
        });
      }
    }
  };
  const record = async (assertion, stepIndex = 0) => {
    const {
      type: _stepType,
      ...pureAssertion
    } = assertion;
    const checked = pureAssertion;
    const result = await runAssertion(checked, ctx, stepDeps);
    recorder.record(ctx, stepIndex, {
      op: 'assert',
      assertion: checked
    }, result);
    if (result.evidence && typeof result.evidence === 'object' && !Array.isArray(result.evidence)) {
      if ('usage' in result.evidence) addUsage(result.evidence.usage);
      if ('modelCalls' in result.evidence && typeof result.evidence.modelCalls === 'number') modelCalls += result.evidence.modelCalls;
    }
    assertions.push({
      ...result,
      evidence: redactJson(result.evidence)
    });
  };
  const executeMainSteps = async () => {
    var _definition$expected, _deps$groupBeforeEach;
    if (definition.mode === 'natural' && !((_definition$expected = definition.expected) !== null && _definition$expected !== void 0 && _definition$expected.trim())) {
      const result = await runNaturalAgent(definition.description, definition.expected, recorder.wrapContext(ctx, 0), stepDeps);
      assertions.push(...result.assertions);
      plans.push(result.plan);
      return;
    }
    await runScripts((_deps$groupBeforeEach = deps.groupBeforeEach) !== null && _deps$groupBeforeEach !== void 0 ? _deps$groupBeforeEach : [], 'group beforeEach', ctx);
    await runScripts(definition.beforeEach, 'case beforeEach', ctx);
    if (definition.mode === 'natural') {
      const result = await runNaturalAgent(definition.description, definition.expected, recorder.wrapContext(ctx, 0), stepDeps);
      addUsage(result.usage);
      modelCalls += result.modelCalls;
      plans.push(result.plan);
      assertions.push(...result.assertions.map(item => ({
        ...item,
        evidence: redactJson(item.evidence)
      })));
      if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), {
        name: 'AbortError'
      });
      if (definition.expected && result.assertions.length === 0) await record({
        kind: 'semantic',
        expected: definition.expected
      }, 0);
      return;
    }
    for (const [stepIndex, step] of definition.steps.entries()) {
      if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), {
        name: 'AbortError'
      });
      if (step.type === 'assert') await record(step, stepIndex);else {
        const stepContext = recorder.wrapContext(ctx, stepIndex);
        const stepResult = await runStep(step, stepContext, stepDeps);
        if (stepResult && typeof stepResult === 'object' && !Array.isArray(stepResult)) {
          if ('plan' in stepResult) plans.push(stepResult.plan);
          if ('usage' in stepResult) addUsage(stepResult.usage);
          if ('modelCalls' in stepResult && typeof stepResult.modelCalls === 'number') modelCalls += stepResult.modelCalls;
          if ('assertions' in stepResult && Array.isArray(stepResult.assertions)) assertions.push(...stepResult.assertions);
        }
      }
      if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), {
        name: 'AbortError'
      });
    }
  };
  let cleanup = {
    status: 'passed',
    errors: []
  };
  try {
    try {
      await executeMainSteps();
      if (assertions.some(item => item.status === 'failed')) status = 'failed';else if (assertions.some(item => item.status === 'pending') || assertions.length === 0) status = 'pending';else status = 'passed';
    } catch (error) {
      primaryError = error;
      status = cancelled(error, ctx.signal) ? 'cancelled' : assertions.some(item => item.status === 'failed') ? 'failed' : 'error';
    }
  } finally {
    var _deps$cleanupTimeoutM;
    clearTimeout(timeout);
    parentSignal.removeEventListener('abort', relayAbort);
    const cleanupController = new AbortController();
    let expireCleanup;
    const cleanupDeadline = new Promise(resolve => {
      expireCleanup = resolve;
    });
    const cleanupTimer = setTimeout(() => {
      cleanupController.abort(new Error('Cleanup deadline exceeded'));
      expireCleanup();
    }, (_deps$cleanupTimeoutM = deps.cleanupTimeoutMs) !== null && _deps$cleanupTimeoutM !== void 0 ? _deps$cleanupTimeoutM : 60000);
    const cleanupCtx = {
      ...ctx,
      signal: cleanupController.signal
    };
    const errors = [];
    const cleanupWork = (async () => {
      for (const ref of definition.cleanup) {
        if (cleanupCtx.signal.aborted) break;
        try {
          if (!fixed) throw new Error('fixed script runner is not configured');
          await fixed(ref, cleanupCtx);
        } catch (error) {
          errors.push(message(error));
        }
        if (cleanupCtx.signal.aborted) break;
      }
    })();
    try {
      await Promise.race([cleanupWork, cleanupDeadline]);
      if (cleanupController.signal.aborted) errors.push('Cleanup deadline exceeded');
    } finally {
      clearTimeout(cleanupTimer);
    }
    if (errors.length) cleanup = {
      status: 'error',
      errors: errors.map(localizeFailure)
    };
  }
  if (cleanup.status === 'error' && status === 'passed') status = 'error';
  if (primaryError && status !== 'failed' && status !== 'cancelled') status = 'error';
  if (assertions.some(item => item.status === 'pending') && status === 'passed') status = 'pending';
  const logging = (_ref3 = (_definition$logging = definition.logging) !== null && _definition$logging !== void 0 ? _definition$logging : options.logging) !== null && _ref3 !== void 0 ? _ref3 : {
    success: false,
    failure: true
  };
  const includeSummary = status === 'passed' ? logging.success : logging.failure;
  const operationRecord = recorder.snapshot(status);
  const executionSummary = operationRecord.operations.map((operation, index) => ({
    seq: index + 1,
    purpose: describeAction(operation.action),
    result: operation.replayable === false ? '已完成（不可安全回放）' : localizeStatus('passed')
  }));
  if (status !== 'passed') {
    var _ref4;
    const failedAssertion = assertions.some(item => item.status === 'failed');
    const pendingAssertion = assertions.some(item => item.status === 'pending');
    const cleanupFailed = cleanup.status === 'error';
    const failure = (_ref4 = primaryError !== null && primaryError !== void 0 ? primaryError : cleanup.errors[0]) !== null && _ref4 !== void 0 ? _ref4 : failedAssertion ? 'Case assertion failed' : pendingAssertion ? 'Case assertion pending' : 'Case did not complete with passing evidence';
    const visionCheck = /model does not support vision screenshots/i.test(message(failure));
    executionSummary.push({
      seq: executionSummary.length + 1,
      purpose: visionCheck ? '模型请求截图观察' : failedAssertion || pendingAssertion ? '验证用例断言' : cleanupFailed ? '清理运行资源' : '完成用例',
      result: localizeStatus(status),
      reason: localizeFailure(failure),
      fixSuggestion: failureSuggestion(failure)
    });
  }
  return {
    executionId,
    groupId: (_deps$groupId = deps.groupId) !== null && _deps$groupId !== void 0 ? _deps$groupId : '',
    caseId: definition.id,
    mode: options.mode,
    status,
    ...(primaryError ? {
      reason: localizeFailure(primaryError)
    } : cleanup.status === 'error' && status === 'error' ? {
      reason: cleanup.errors.join('；')
    } : {}),
    cleanup,
    assertions,
    plans,
    artifacts: [],
    usage,
    modelCalls,
    operationRecord,
    ...(includeSummary ? {
      executionSummary
    } : {}),
    startedAt: started,
    endedAt: new Date().toISOString(),
    activeMs: Math.max(0, ((_deps$now2 = deps.now) !== null && _deps$now2 !== void 0 ? _deps$now2 : Date.now)() - start),
    handoffMs: 0,
    ...(options.sourceVersion ? {
      sourceVersion: options.sourceVersion
    } : {})
  };
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJyYW5kb21VVUlEIiwiT3BlcmF0aW9uUmVjb3JkZXIiLCJkZXNjcmliZUFjdGlvbiIsImZhaWx1cmVTdWdnZXN0aW9uIiwibG9jYWxpemVGYWlsdXJlIiwibG9jYWxpemVTdGF0dXMiLCJydW5Bc3NlcnRpb24iLCJydW5OYXR1cmFsQWdlbnQiLCJydW5TdGVwIiwibWVzc2FnZSIsImVycm9yIiwiRXJyb3IiLCJTdHJpbmciLCJjYW5jZWxsZWQiLCJzaWduYWwiLCJhYm9ydGVkIiwibmFtZSIsInJlZGFjdEpzb24iLCJ2YWx1ZSIsIkFycmF5IiwiaXNBcnJheSIsIm1hcCIsIk9iamVjdCIsImZyb21FbnRyaWVzIiwiZW50cmllcyIsImtleSIsIml0ZW0iLCJ0ZXN0IiwicnVuQ2FzZSIsImRlZmluaXRpb24iLCJvcHRpb25zIiwiZGVwcyIsIl9kZXBzJG5vdyIsIl9yZWYiLCJfZGVwcyRleGVjdXRpb25JZCIsIl9kZXBzJGlkIiwiX3JlZjIiLCJfZGVmaW5pdGlvbiR0aW1lb3V0TXMiLCJfcmVmMyIsIl9kZWZpbml0aW9uJGxvZ2dpbmciLCJfZGVwcyRncm91cElkIiwiX2RlcHMkbm93MiIsInN0YXJ0ZWQiLCJEYXRlIiwidG9JU09TdHJpbmciLCJzdGFydCIsIm5vdyIsImV4ZWN1dGlvbklkIiwiaWQiLCJjYWxsIiwicHJpbWFyeUNvbnRyb2xsZXIiLCJBYm9ydENvbnRyb2xsZXIiLCJwYXJlbnRTaWduYWwiLCJjb250ZXh0IiwicmVsYXlBYm9ydCIsImFib3J0IiwicmVhc29uIiwiYWRkRXZlbnRMaXN0ZW5lciIsIm9uY2UiLCJjdHgiLCJyZWNvcmRlciIsInJ1bklkIiwiY2FzZUlkIiwibW9kZSIsInRpbWVvdXQiLCJzZXRUaW1lb3V0IiwidGltZW91dE1zIiwiY2FzZVRpbWVvdXRNcyIsImFzc2VydGlvbnMiLCJwbGFucyIsIm1vZGVsQ2FsbHMiLCJ1c2FnZSIsImlucHV0VG9rZW5zIiwib3V0cHV0VG9rZW5zIiwiYWRkVXNhZ2UiLCJjYW5kaWRhdGUiLCJjb2xsZWN0QWdlbnRSZXN1bHQiLCJyZXN1bHQiLCJwdXNoIiwicGxhbiIsImV2aWRlbmNlIiwiZml4ZWQiLCJydW5GaXhlZFNjcmlwdCIsInRyYWNrZWRTY3JpcHRDb250ZXh0IiwidGFyZ2V0IiwiX3RhcmdldCRyZXBsYXkiLCJyZXBsYXkiLCJydW5BSSIsImluc3RydWN0aW9uIiwic2NyaXB0Q29udGV4dCIsImFzc2VydCIsImFzc2VydGlvbiIsInByaW1hcnlFcnJvciIsInN0YXR1cyIsInN0ZXBEZXBzIiwicmVmIiwiYXJncyIsInVuZGVmaW5lZCIsInJ1blNjcmlwdHMiLCJyZWZzIiwicGhhc2UiLCJhc3NpZ24iLCJjYXVzZSIsInJlY29yZCIsInN0ZXBJbmRleCIsInR5cGUiLCJfc3RlcFR5cGUiLCJwdXJlQXNzZXJ0aW9uIiwiY2hlY2tlZCIsIm9wIiwiZXhlY3V0ZU1haW5TdGVwcyIsIl9kZWZpbml0aW9uJGV4cGVjdGVkIiwiX2RlcHMkZ3JvdXBCZWZvcmVFYWNoIiwiZXhwZWN0ZWQiLCJ0cmltIiwiZGVzY3JpcHRpb24iLCJ3cmFwQ29udGV4dCIsImdyb3VwQmVmb3JlRWFjaCIsImJlZm9yZUVhY2giLCJsZW5ndGgiLCJraW5kIiwic3RlcCIsInN0ZXBzIiwic3RlcENvbnRleHQiLCJzdGVwUmVzdWx0IiwiY2xlYW51cCIsImVycm9ycyIsInNvbWUiLCJfZGVwcyRjbGVhbnVwVGltZW91dE0iLCJjbGVhclRpbWVvdXQiLCJyZW1vdmVFdmVudExpc3RlbmVyIiwiY2xlYW51cENvbnRyb2xsZXIiLCJleHBpcmVDbGVhbnVwIiwiY2xlYW51cERlYWRsaW5lIiwiUHJvbWlzZSIsInJlc29sdmUiLCJjbGVhbnVwVGltZXIiLCJjbGVhbnVwVGltZW91dE1zIiwiY2xlYW51cEN0eCIsImNsZWFudXBXb3JrIiwicmFjZSIsImxvZ2dpbmciLCJzdWNjZXNzIiwiZmFpbHVyZSIsImluY2x1ZGVTdW1tYXJ5Iiwib3BlcmF0aW9uUmVjb3JkIiwic25hcHNob3QiLCJleGVjdXRpb25TdW1tYXJ5Iiwib3BlcmF0aW9ucyIsIm9wZXJhdGlvbiIsImluZGV4Iiwic2VxIiwicHVycG9zZSIsImFjdGlvbiIsInJlcGxheWFibGUiLCJfcmVmNCIsImZhaWxlZEFzc2VydGlvbiIsInBlbmRpbmdBc3NlcnRpb24iLCJjbGVhbnVwRmFpbGVkIiwidmlzaW9uQ2hlY2siLCJmaXhTdWdnZXN0aW9uIiwiZ3JvdXBJZCIsImpvaW4iLCJhcnRpZmFjdHMiLCJzdGFydGVkQXQiLCJlbmRlZEF0IiwiYWN0aXZlTXMiLCJNYXRoIiwibWF4IiwiaGFuZG9mZk1zIiwic291cmNlVmVyc2lvbiJdLCJzb3VyY2VzIjpbImNhc2UtcnVubmVyLnRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHJhbmRvbVVVSUQgfSBmcm9tICdub2RlOmNyeXB0byc7XG5pbXBvcnQgdHlwZSB7IEFzc2VydGlvbiwgQ2FzZURlZmluaXRpb24sIEpzb24sIFNjcmlwdFJlZiwgU3RlcCB9IGZyb20gJy4uL2RvbWFpbi9kZWZpbml0aW9ucy5qcyc7XG5pbXBvcnQgdHlwZSB7IEFzc2VydGlvblJlc3VsdCwgQ2FzZVJlc3VsdCwgQ2FzZUNvbnRleHQsIENsZWFudXBSZXN1bHQsIEV4ZWN1dGlvbk1vZGUsIEV4ZWN1dGlvblN1bW1hcnlTdGVwLCBTdGF0dXMgfSBmcm9tICcuLi9kb21haW4vZXhlY3V0aW9uLmpzJztcbmltcG9ydCB7IE9wZXJhdGlvblJlY29yZGVyIH0gZnJvbSAnLi4vcmVwb3J0cy9yZWNvcmRpbmcuanMnO1xuaW1wb3J0IHsgZGVzY3JpYmVBY3Rpb24sIGZhaWx1cmVTdWdnZXN0aW9uLCBsb2NhbGl6ZUZhaWx1cmUsIGxvY2FsaXplU3RhdHVzIH0gZnJvbSAnLi4vcmVwb3J0cy9zdW1tYXJ5LmpzJztcbmltcG9ydCB7IHJ1bkFzc2VydGlvbiwgcnVuTmF0dXJhbEFnZW50LCBydW5TdGVwLCB0eXBlIFN0ZXBSdW5uZXJEZXBlbmRlbmNpZXMgfSBmcm9tICcuL3N0ZXAtcnVubmVyLmpzJztcblxuZXhwb3J0IGludGVyZmFjZSBDYXNlUnVuT3B0aW9ucyB7IG1vZGU6IEV4ZWN1dGlvbk1vZGU7IHNvdXJjZVZlcnNpb24/OiBzdHJpbmc7IGxvZ2dpbmc/OiB7IHN1Y2Nlc3M6IGJvb2xlYW47IGZhaWx1cmU6IGJvb2xlYW4gfSB9XG5leHBvcnQgaW50ZXJmYWNlIENhc2VSdW5uZXJEZXBlbmRlbmNpZXMgZXh0ZW5kcyBTdGVwUnVubmVyRGVwZW5kZW5jaWVzIHtcbiAgY29udGV4dDogQ2FzZUNvbnRleHQ7XG4gIGdyb3VwQmVmb3JlRWFjaD86IFNjcmlwdFJlZltdO1xuICBydW5GaXhlZFNjcmlwdD86IChyZWY6IHN0cmluZyB8IFNjcmlwdFJlZiwgY3R4OiBDYXNlQ29udGV4dCwgYXJncz86IFJlY29yZDxzdHJpbmcsIEpzb24+KSA9PiBQcm9taXNlPEpzb24+O1xuICBydW5BZ2VudD86IChpbnN0cnVjdGlvbjogc3RyaW5nLCBjdHg6IENhc2VDb250ZXh0LCBleHBlY3RlZD86IHN0cmluZykgPT4gUHJvbWlzZTxKc29uPjtcbiAgYXNzZXJ0U2VtYW50aWM/OiAoZXhwZWN0ZWQ6IHN0cmluZywgY3R4OiBDYXNlQ29udGV4dCwgc2NyZWVuc2hvdD86IGJvb2xlYW4pID0+IFByb21pc2U8QXNzZXJ0aW9uUmVzdWx0PjtcbiAgZ3JvdXBJZD86IHN0cmluZztcbiAgZXhlY3V0aW9uSWQ/OiBzdHJpbmc7XG4gIGNsZWFudXBUaW1lb3V0TXM/OiBudW1iZXI7XG4gIGNhc2VUaW1lb3V0TXM/OiBudW1iZXI7XG4gIG5vdz86ICgpID0+IG51bWJlcjtcbiAgaWQ/OiAoKSA9PiBzdHJpbmc7XG59XG5cbmZ1bmN0aW9uIG1lc3NhZ2UoZXJyb3I6IHVua25vd24pOiBzdHJpbmcgeyByZXR1cm4gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpOyB9XG5mdW5jdGlvbiBjYW5jZWxsZWQoZXJyb3I6IHVua25vd24sIHNpZ25hbDogQWJvcnRTaWduYWwpOiBib29sZWFuIHsgcmV0dXJuIHNpZ25hbC5hYm9ydGVkIHx8IChlcnJvciBpbnN0YW5jZW9mIEVycm9yICYmIGVycm9yLm5hbWUgPT09ICdBYm9ydEVycm9yJyk7IH1cblxuZnVuY3Rpb24gcmVkYWN0SnNvbih2YWx1ZTogSnNvbik6IEpzb24ge1xuICBpZiAoQXJyYXkuaXNBcnJheSh2YWx1ZSkpIHJldHVybiB2YWx1ZS5tYXAocmVkYWN0SnNvbik7XG4gIGlmICh2YWx1ZSAmJiB0eXBlb2YgdmFsdWUgPT09ICdvYmplY3QnKSByZXR1cm4gT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKHZhbHVlKS5tYXAoKFtrZXksIGl0ZW1dKSA9PiBba2V5LCAvcGFzc3dvcmR8c2VjcmV0fHRva2VufGNyZWRlbnRpYWwvaS50ZXN0KGtleSkgPyAnW1JFREFDVEVEXScgOiByZWRhY3RKc29uKGl0ZW0pXSkpO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5DYXNlKGRlZmluaXRpb246IENhc2VEZWZpbml0aW9uLCBvcHRpb25zOiBDYXNlUnVuT3B0aW9ucywgZGVwczogQ2FzZVJ1bm5lckRlcGVuZGVuY2llcyk6IFByb21pc2U8Q2FzZVJlc3VsdD4ge1xuICBjb25zdCBzdGFydGVkID0gbmV3IERhdGUoKS50b0lTT1N0cmluZygpO1xuICBjb25zdCBzdGFydCA9IChkZXBzLm5vdyA/PyBEYXRlLm5vdykoKTtcbiAgY29uc3QgZXhlY3V0aW9uSWQgPSBkZXBzLmV4ZWN1dGlvbklkID8/IGRlcHMuaWQ/LigpID8/IHJhbmRvbVVVSUQoKTtcbiAgY29uc3QgcHJpbWFyeUNvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IHBhcmVudFNpZ25hbCA9IGRlcHMuY29udGV4dC5zaWduYWw7XG4gIGNvbnN0IHJlbGF5QWJvcnQgPSAoKSA9PiBwcmltYXJ5Q29udHJvbGxlci5hYm9ydChwYXJlbnRTaWduYWwucmVhc29uKTtcbiAgaWYgKHBhcmVudFNpZ25hbC5hYm9ydGVkKSByZWxheUFib3J0KCk7IGVsc2UgcGFyZW50U2lnbmFsLmFkZEV2ZW50TGlzdGVuZXIoJ2Fib3J0JywgcmVsYXlBYm9ydCwgeyBvbmNlOiB0cnVlIH0pO1xuICBjb25zdCBjdHg6IENhc2VDb250ZXh0ID0geyAuLi5kZXBzLmNvbnRleHQsIGV4ZWN1dGlvbklkLCBzaWduYWw6IHByaW1hcnlDb250cm9sbGVyLnNpZ25hbCB9O1xuICBjb25zdCByZWNvcmRlciA9IG5ldyBPcGVyYXRpb25SZWNvcmRlcih7IHJ1bklkOiBjdHgucnVuSWQsIGV4ZWN1dGlvbklkLCBjYXNlSWQ6IGRlZmluaXRpb24uaWQsIG1vZGU6IG9wdGlvbnMubW9kZSB9KTtcbiAgY29uc3QgdGltZW91dCA9IHNldFRpbWVvdXQoKCkgPT4gcHJpbWFyeUNvbnRyb2xsZXIuYWJvcnQobmV3IEVycm9yKCdDYXNlIHRpbWVvdXQgZXhjZWVkZWQnKSksIGRlZmluaXRpb24udGltZW91dE1zID8/IGRlcHMuY2FzZVRpbWVvdXRNcyA/PyA2MDBfMDAwKTtcbiAgY29uc3QgYXNzZXJ0aW9uczogQXNzZXJ0aW9uUmVzdWx0W10gPSBbXTtcbiAgY29uc3QgcGxhbnM6IEpzb25bXSA9IFtdO1xuICBsZXQgbW9kZWxDYWxscyA9IDA7XG4gIGxldCB1c2FnZSA9IHsgaW5wdXRUb2tlbnM6IDAgYXMgbnVtYmVyIHwgbnVsbCwgb3V0cHV0VG9rZW5zOiAwIGFzIG51bWJlciB8IG51bGwgfTtcbiAgY29uc3QgYWRkVXNhZ2UgPSAodmFsdWU6IHVua25vd24pOiB2b2lkID0+IHtcbiAgICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcgfHwgQXJyYXkuaXNBcnJheSh2YWx1ZSkpIHJldHVybjtcbiAgICBjb25zdCBjYW5kaWRhdGUgPSB2YWx1ZSBhcyB7IGlucHV0VG9rZW5zPzogdW5rbm93bjsgb3V0cHV0VG9rZW5zPzogdW5rbm93biB9O1xuICAgIGlmICh0eXBlb2YgY2FuZGlkYXRlLmlucHV0VG9rZW5zID09PSAnbnVtYmVyJyAmJiB0eXBlb2YgdXNhZ2UuaW5wdXRUb2tlbnMgPT09ICdudW1iZXInKSB1c2FnZS5pbnB1dFRva2VucyArPSBjYW5kaWRhdGUuaW5wdXRUb2tlbnM7XG4gICAgZWxzZSBpZiAoY2FuZGlkYXRlLmlucHV0VG9rZW5zID09PSBudWxsKSB1c2FnZS5pbnB1dFRva2VucyA9IG51bGw7XG4gICAgaWYgKHR5cGVvZiBjYW5kaWRhdGUub3V0cHV0VG9rZW5zID09PSAnbnVtYmVyJyAmJiB0eXBlb2YgdXNhZ2Uub3V0cHV0VG9rZW5zID09PSAnbnVtYmVyJykgdXNhZ2Uub3V0cHV0VG9rZW5zICs9IGNhbmRpZGF0ZS5vdXRwdXRUb2tlbnM7XG4gICAgZWxzZSBpZiAoY2FuZGlkYXRlLm91dHB1dFRva2VucyA9PT0gbnVsbCkgdXNhZ2Uub3V0cHV0VG9rZW5zID0gbnVsbDtcbiAgfTtcbiAgY29uc3QgY29sbGVjdEFnZW50UmVzdWx0ID0gKHJlc3VsdDogSnNvbik6IHZvaWQgPT4ge1xuICAgIGlmICghcmVzdWx0IHx8IHR5cGVvZiByZXN1bHQgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkocmVzdWx0KSkgcmV0dXJuO1xuICAgIGlmICgncGxhbicgaW4gcmVzdWx0KSBwbGFucy5wdXNoKHJlc3VsdC5wbGFuKTtcbiAgICBpZiAoJ3VzYWdlJyBpbiByZXN1bHQpIGFkZFVzYWdlKHJlc3VsdC51c2FnZSk7XG4gICAgaWYgKCdtb2RlbENhbGxzJyBpbiByZXN1bHQgJiYgdHlwZW9mIHJlc3VsdC5tb2RlbENhbGxzID09PSAnbnVtYmVyJykgbW9kZWxDYWxscyArPSByZXN1bHQubW9kZWxDYWxscztcbiAgICBpZiAoJ2Fzc2VydGlvbnMnIGluIHJlc3VsdCAmJiBBcnJheS5pc0FycmF5KHJlc3VsdC5hc3NlcnRpb25zKSkgYXNzZXJ0aW9ucy5wdXNoKC4uLihyZXN1bHQuYXNzZXJ0aW9ucyBhcyB1bmtub3duIGFzIEFzc2VydGlvblJlc3VsdFtdKS5tYXAoKGl0ZW0pID0+ICh7IC4uLml0ZW0sIGV2aWRlbmNlOiByZWRhY3RKc29uKGl0ZW0uZXZpZGVuY2UpIH0pKSk7XG4gIH07XG4gIGNvbnN0IGZpeGVkID0gZGVwcy5ydW5GaXhlZFNjcmlwdDtcbiAgY29uc3QgdHJhY2tlZFNjcmlwdENvbnRleHQgPSAodGFyZ2V0OiBDYXNlQ29udGV4dCk6IENhc2VDb250ZXh0ID0+ICh7XG4gICAgLi4udGFyZ2V0LFxuICAgIC4uLih0YXJnZXQucmVwbGF5Py5ydW5BSSA/IHsgcmVwbGF5OiB7XG4gICAgICAuLi50YXJnZXQucmVwbGF5LFxuICAgICAgcnVuQUk6IGFzeW5jIChpbnN0cnVjdGlvbjogc3RyaW5nLCBzY3JpcHRDb250ZXh0OiBDYXNlQ29udGV4dCkgPT4ge1xuICAgICAgICAvLyBBZ2VudCByZXN1bHRzIGFscmVhZHkgYWdncmVnYXRlIGFzc2VydGlvbnMgYW5kIHRoZWlyIHNlbWFudGljIHVzYWdlLlxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB0YXJnZXQucmVwbGF5IS5ydW5BSSEoaW5zdHJ1Y3Rpb24sIHsgLi4uc2NyaXB0Q29udGV4dCwgYXNzZXJ0OiB0YXJnZXQuYXNzZXJ0IH0pO1xuICAgICAgICBjb2xsZWN0QWdlbnRSZXN1bHQocmVzdWx0KTtcbiAgICAgICAgcmV0dXJuIHJlc3VsdDtcbiAgICAgIH0sXG4gICAgfSB9IDoge30pLFxuICAgIGFzc2VydDogYXN5bmMgKGFzc2VydGlvbikgPT4ge1xuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgdGFyZ2V0LmFzc2VydChhc3NlcnRpb24pO1xuICAgICAgYXNzZXJ0aW9ucy5wdXNoKHsgLi4ucmVzdWx0LCBldmlkZW5jZTogcmVkYWN0SnNvbihyZXN1bHQuZXZpZGVuY2UpIH0pO1xuICAgICAgaWYgKHJlc3VsdC5ldmlkZW5jZSAmJiB0eXBlb2YgcmVzdWx0LmV2aWRlbmNlID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShyZXN1bHQuZXZpZGVuY2UpKSB7XG4gICAgICAgIGlmICgndXNhZ2UnIGluIHJlc3VsdC5ldmlkZW5jZSkgYWRkVXNhZ2UocmVzdWx0LmV2aWRlbmNlLnVzYWdlKTtcbiAgICAgICAgaWYgKCdtb2RlbENhbGxzJyBpbiByZXN1bHQuZXZpZGVuY2UgJiYgdHlwZW9mIHJlc3VsdC5ldmlkZW5jZS5tb2RlbENhbGxzID09PSAnbnVtYmVyJykgbW9kZWxDYWxscyArPSByZXN1bHQuZXZpZGVuY2UubW9kZWxDYWxscztcbiAgICAgIH1cbiAgICAgIHJldHVybiByZXN1bHQ7XG4gICAgfSxcbiAgfSk7XG4gIGxldCBwcmltYXJ5RXJyb3I6IHVua25vd247XG4gIGxldCBzdGF0dXM6IFN0YXR1cyA9ICdwZW5kaW5nJztcbiAgY29uc3Qgc3RlcERlcHM6IFN0ZXBSdW5uZXJEZXBlbmRlbmNpZXMgPSB7XG4gICAgLi4uZGVwcyxcbiAgICBydW5GaXhlZFNjcmlwdDogZml4ZWQgPyAocmVmLCB0YXJnZXQsIGFyZ3MpID0+IGZpeGVkKHJlZiwgdHJhY2tlZFNjcmlwdENvbnRleHQodGFyZ2V0KSwgYXJncykgOiB1bmRlZmluZWQsXG4gIH07XG5cbiAgY29uc3QgcnVuU2NyaXB0cyA9IGFzeW5jIChyZWZzOiBTY3JpcHRSZWZbXSwgcGhhc2U6IHN0cmluZywgdGFyZ2V0OiBDYXNlQ29udGV4dCk6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgIGZvciAoY29uc3QgcmVmIG9mIHJlZnMpIHtcbiAgICAgIGlmICghZml4ZWQpIHRocm93IG5ldyBFcnJvcihgJHtwaGFzZX0gcGhhc2UgZmFpbGVkIGZvciAke3JlZi5yZWZ9OiBmaXhlZCBzY3JpcHQgcnVubmVyIGlzIG5vdCBjb25maWd1cmVkYCk7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBmaXhlZChyZWYsIHRyYWNrZWRTY3JpcHRDb250ZXh0KHRhcmdldCkpO1xuICAgICAgICBpZiAodGFyZ2V0LnNpZ25hbC5hYm9ydGVkICYmIHBoYXNlICE9PSAnY2xlYW51cCcpIHRocm93IE9iamVjdC5hc3NpZ24obmV3IEVycm9yKCdDYXNlIGV4ZWN1dGlvbiB3YXMgY2FuY2VsbGVkJyksIHsgbmFtZTogJ0Fib3J0RXJyb3InIH0pO1xuICAgICAgfVxuICAgICAgY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGlmIChlcnJvciBpbnN0YW5jZW9mIEVycm9yICYmIGVycm9yLm5hbWUgPT09ICdBYm9ydEVycm9yJykgdGhyb3cgZXJyb3I7XG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgJHtwaGFzZX0gcGhhc2UgZmFpbGVkIGZvciAke3JlZi5yZWZ9OiAke21lc3NhZ2UoZXJyb3IpfWAsIHsgY2F1c2U6IGVycm9yIH0pO1xuICAgICAgfVxuICAgIH1cbiAgfTtcblxuICBjb25zdCByZWNvcmQgPSBhc3luYyAoYXNzZXJ0aW9uOiBBc3NlcnRpb24sIHN0ZXBJbmRleCA9IDApOiBQcm9taXNlPHZvaWQ+ID0+IHtcbiAgICBjb25zdCB7IHR5cGU6IF9zdGVwVHlwZSwgLi4ucHVyZUFzc2VydGlvbiB9ID0gYXNzZXJ0aW9uIGFzIEFzc2VydGlvbiAmIHsgdHlwZT86IHN0cmluZyB9O1xuICAgIGNvbnN0IGNoZWNrZWQgPSBwdXJlQXNzZXJ0aW9uIGFzIEFzc2VydGlvbjtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBydW5Bc3NlcnRpb24oY2hlY2tlZCwgY3R4LCBzdGVwRGVwcyk7XG4gICAgcmVjb3JkZXIucmVjb3JkKGN0eCwgc3RlcEluZGV4LCB7IG9wOiAnYXNzZXJ0JywgYXNzZXJ0aW9uOiBjaGVja2VkIH0sIHJlc3VsdCBhcyB1bmtub3duIGFzIEpzb24pO1xuICAgIGlmIChyZXN1bHQuZXZpZGVuY2UgJiYgdHlwZW9mIHJlc3VsdC5ldmlkZW5jZSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkocmVzdWx0LmV2aWRlbmNlKSkge1xuICAgICAgaWYgKCd1c2FnZScgaW4gcmVzdWx0LmV2aWRlbmNlKSBhZGRVc2FnZShyZXN1bHQuZXZpZGVuY2UudXNhZ2UpO1xuICAgICAgaWYgKCdtb2RlbENhbGxzJyBpbiByZXN1bHQuZXZpZGVuY2UgJiYgdHlwZW9mIHJlc3VsdC5ldmlkZW5jZS5tb2RlbENhbGxzID09PSAnbnVtYmVyJykgbW9kZWxDYWxscyArPSByZXN1bHQuZXZpZGVuY2UubW9kZWxDYWxscztcbiAgICB9XG4gICAgYXNzZXJ0aW9ucy5wdXNoKHsgLi4ucmVzdWx0LCBldmlkZW5jZTogcmVkYWN0SnNvbihyZXN1bHQuZXZpZGVuY2UpIH0pO1xuICB9O1xuXG4gIGNvbnN0IGV4ZWN1dGVNYWluU3RlcHMgPSBhc3luYyAoKTogUHJvbWlzZTx2b2lkPiA9PiB7XG4gICAgaWYgKGRlZmluaXRpb24ubW9kZSA9PT0gJ25hdHVyYWwnICYmICFkZWZpbml0aW9uLmV4cGVjdGVkPy50cmltKCkpIHtcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHJ1bk5hdHVyYWxBZ2VudChkZWZpbml0aW9uLmRlc2NyaXB0aW9uLCBkZWZpbml0aW9uLmV4cGVjdGVkLCByZWNvcmRlci53cmFwQ29udGV4dChjdHgsIDApLCBzdGVwRGVwcyk7XG4gICAgICBhc3NlcnRpb25zLnB1c2goLi4ucmVzdWx0LmFzc2VydGlvbnMpO1xuICAgICAgcGxhbnMucHVzaChyZXN1bHQucGxhbik7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGF3YWl0IHJ1blNjcmlwdHMoZGVwcy5ncm91cEJlZm9yZUVhY2ggPz8gW10sICdncm91cCBiZWZvcmVFYWNoJywgY3R4KTtcbiAgICBhd2FpdCBydW5TY3JpcHRzKGRlZmluaXRpb24uYmVmb3JlRWFjaCwgJ2Nhc2UgYmVmb3JlRWFjaCcsIGN0eCk7XG4gICAgaWYgKGRlZmluaXRpb24ubW9kZSA9PT0gJ25hdHVyYWwnKSB7XG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBydW5OYXR1cmFsQWdlbnQoZGVmaW5pdGlvbi5kZXNjcmlwdGlvbiwgZGVmaW5pdGlvbi5leHBlY3RlZCwgcmVjb3JkZXIud3JhcENvbnRleHQoY3R4LCAwKSwgc3RlcERlcHMpO1xuICAgICAgYWRkVXNhZ2UocmVzdWx0LnVzYWdlKTtcbiAgICAgIG1vZGVsQ2FsbHMgKz0gcmVzdWx0Lm1vZGVsQ2FsbHM7XG4gICAgICBwbGFucy5wdXNoKHJlc3VsdC5wbGFuKTtcbiAgICAgIGFzc2VydGlvbnMucHVzaCguLi5yZXN1bHQuYXNzZXJ0aW9ucy5tYXAoKGl0ZW0pID0+ICh7IC4uLml0ZW0sIGV2aWRlbmNlOiByZWRhY3RKc29uKGl0ZW0uZXZpZGVuY2UpIH0pKSk7XG4gICAgICBpZiAoY3R4LnNpZ25hbC5hYm9ydGVkKSB0aHJvdyBPYmplY3QuYXNzaWduKG5ldyBFcnJvcignQ2FzZSBleGVjdXRpb24gd2FzIGNhbmNlbGxlZCcpLCB7IG5hbWU6ICdBYm9ydEVycm9yJyB9KTtcbiAgICAgIGlmIChkZWZpbml0aW9uLmV4cGVjdGVkICYmIHJlc3VsdC5hc3NlcnRpb25zLmxlbmd0aCA9PT0gMCkgYXdhaXQgcmVjb3JkKHsga2luZDogJ3NlbWFudGljJywgZXhwZWN0ZWQ6IGRlZmluaXRpb24uZXhwZWN0ZWQgfSwgMCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGZvciAoY29uc3QgW3N0ZXBJbmRleCwgc3RlcF0gb2YgZGVmaW5pdGlvbi5zdGVwcy5lbnRyaWVzKCkpIHtcbiAgICAgIGlmIChjdHguc2lnbmFsLmFib3J0ZWQpIHRocm93IE9iamVjdC5hc3NpZ24obmV3IEVycm9yKCdDYXNlIGV4ZWN1dGlvbiB3YXMgY2FuY2VsbGVkJyksIHsgbmFtZTogJ0Fib3J0RXJyb3InIH0pO1xuICAgICAgaWYgKHN0ZXAudHlwZSA9PT0gJ2Fzc2VydCcpIGF3YWl0IHJlY29yZChzdGVwLCBzdGVwSW5kZXgpO1xuICAgICAgZWxzZSB7XG4gICAgICAgIGNvbnN0IHN0ZXBDb250ZXh0ID0gcmVjb3JkZXIud3JhcENvbnRleHQoY3R4LCBzdGVwSW5kZXgpO1xuICAgICAgICBjb25zdCBzdGVwUmVzdWx0ID0gYXdhaXQgcnVuU3RlcChzdGVwLCBzdGVwQ29udGV4dCwgc3RlcERlcHMpO1xuICAgICAgICBpZiAoc3RlcFJlc3VsdCAmJiB0eXBlb2Ygc3RlcFJlc3VsdCA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoc3RlcFJlc3VsdCkpIHtcbiAgICAgICAgICBpZiAoJ3BsYW4nIGluIHN0ZXBSZXN1bHQpIHBsYW5zLnB1c2goc3RlcFJlc3VsdC5wbGFuIGFzIEpzb24pO1xuICAgICAgICAgIGlmICgndXNhZ2UnIGluIHN0ZXBSZXN1bHQpIGFkZFVzYWdlKHN0ZXBSZXN1bHQudXNhZ2UpO1xuICAgICAgICAgIGlmICgnbW9kZWxDYWxscycgaW4gc3RlcFJlc3VsdCAmJiB0eXBlb2Ygc3RlcFJlc3VsdC5tb2RlbENhbGxzID09PSAnbnVtYmVyJykgbW9kZWxDYWxscyArPSBzdGVwUmVzdWx0Lm1vZGVsQ2FsbHM7XG4gICAgICAgICAgaWYgKCdhc3NlcnRpb25zJyBpbiBzdGVwUmVzdWx0ICYmIEFycmF5LmlzQXJyYXkoc3RlcFJlc3VsdC5hc3NlcnRpb25zKSkgYXNzZXJ0aW9ucy5wdXNoKC4uLnN0ZXBSZXN1bHQuYXNzZXJ0aW9ucyBhcyB1bmtub3duIGFzIEFzc2VydGlvblJlc3VsdFtdKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGN0eC5zaWduYWwuYWJvcnRlZCkgdGhyb3cgT2JqZWN0LmFzc2lnbihuZXcgRXJyb3IoJ0Nhc2UgZXhlY3V0aW9uIHdhcyBjYW5jZWxsZWQnKSwgeyBuYW1lOiAnQWJvcnRFcnJvcicgfSk7XG4gICAgfVxuICB9O1xuXG4gIGxldCBjbGVhbnVwOiBDbGVhbnVwUmVzdWx0ID0geyBzdGF0dXM6ICdwYXNzZWQnLCBlcnJvcnM6IFtdIH07XG4gIHRyeSB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGV4ZWN1dGVNYWluU3RlcHMoKTtcbiAgICAgIGlmIChhc3NlcnRpb25zLnNvbWUoKGl0ZW0pID0+IGl0ZW0uc3RhdHVzID09PSAnZmFpbGVkJykpIHN0YXR1cyA9ICdmYWlsZWQnO1xuICAgICAgZWxzZSBpZiAoYXNzZXJ0aW9ucy5zb21lKChpdGVtKSA9PiBpdGVtLnN0YXR1cyA9PT0gJ3BlbmRpbmcnKSB8fCBhc3NlcnRpb25zLmxlbmd0aCA9PT0gMCkgc3RhdHVzID0gJ3BlbmRpbmcnO1xuICAgICAgZWxzZSBzdGF0dXMgPSAncGFzc2VkJztcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgcHJpbWFyeUVycm9yID0gZXJyb3I7XG4gICAgICBzdGF0dXMgPSBjYW5jZWxsZWQoZXJyb3IsIGN0eC5zaWduYWwpID8gJ2NhbmNlbGxlZCcgOiAoYXNzZXJ0aW9ucy5zb21lKChpdGVtKSA9PiBpdGVtLnN0YXR1cyA9PT0gJ2ZhaWxlZCcpID8gJ2ZhaWxlZCcgOiAnZXJyb3InKTtcbiAgICB9XG4gIH0gZmluYWxseSB7XG4gICAgY2xlYXJUaW1lb3V0KHRpbWVvdXQpO1xuICAgIHBhcmVudFNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKCdhYm9ydCcsIHJlbGF5QWJvcnQpO1xuICAgIGNvbnN0IGNsZWFudXBDb250cm9sbGVyID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICAgIGxldCBleHBpcmVDbGVhbnVwITogKCkgPT4gdm9pZDtcbiAgICBjb25zdCBjbGVhbnVwRGVhZGxpbmUgPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4geyBleHBpcmVDbGVhbnVwID0gcmVzb2x2ZTsgfSk7XG4gICAgY29uc3QgY2xlYW51cFRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7IGNsZWFudXBDb250cm9sbGVyLmFib3J0KG5ldyBFcnJvcignQ2xlYW51cCBkZWFkbGluZSBleGNlZWRlZCcpKTsgZXhwaXJlQ2xlYW51cCgpOyB9LCBkZXBzLmNsZWFudXBUaW1lb3V0TXMgPz8gNjBfMDAwKTtcbiAgICBjb25zdCBjbGVhbnVwQ3R4OiBDYXNlQ29udGV4dCA9IHsgLi4uY3R4LCBzaWduYWw6IGNsZWFudXBDb250cm9sbGVyLnNpZ25hbCB9O1xuICAgIGNvbnN0IGVycm9yczogc3RyaW5nW10gPSBbXTtcbiAgICBjb25zdCBjbGVhbnVwV29yayA9IChhc3luYyAoKSA9PiB7XG4gICAgICBmb3IgKGNvbnN0IHJlZiBvZiBkZWZpbml0aW9uLmNsZWFudXApIHtcbiAgICAgICAgaWYgKGNsZWFudXBDdHguc2lnbmFsLmFib3J0ZWQpIGJyZWFrO1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGlmICghZml4ZWQpIHRocm93IG5ldyBFcnJvcignZml4ZWQgc2NyaXB0IHJ1bm5lciBpcyBub3QgY29uZmlndXJlZCcpO1xuICAgICAgICAgIGF3YWl0IGZpeGVkKHJlZiwgY2xlYW51cEN0eCk7XG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7IGVycm9ycy5wdXNoKG1lc3NhZ2UoZXJyb3IpKTsgfVxuICAgICAgICBpZiAoY2xlYW51cEN0eC5zaWduYWwuYWJvcnRlZCkgYnJlYWs7XG4gICAgICB9XG4gICAgfSkoKTtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgUHJvbWlzZS5yYWNlKFtjbGVhbnVwV29yaywgY2xlYW51cERlYWRsaW5lXSk7XG4gICAgICBpZiAoY2xlYW51cENvbnRyb2xsZXIuc2lnbmFsLmFib3J0ZWQpIGVycm9ycy5wdXNoKCdDbGVhbnVwIGRlYWRsaW5lIGV4Y2VlZGVkJyk7XG4gICAgfSBmaW5hbGx5IHsgY2xlYXJUaW1lb3V0KGNsZWFudXBUaW1lcik7IH1cbiAgICBpZiAoZXJyb3JzLmxlbmd0aCkgY2xlYW51cCA9IHsgc3RhdHVzOiAnZXJyb3InLCBlcnJvcnM6IGVycm9ycy5tYXAobG9jYWxpemVGYWlsdXJlKSB9O1xuICB9XG4gIGlmIChjbGVhbnVwLnN0YXR1cyA9PT0gJ2Vycm9yJyAmJiBzdGF0dXMgPT09ICdwYXNzZWQnKSBzdGF0dXMgPSAnZXJyb3InO1xuICBpZiAocHJpbWFyeUVycm9yICYmIHN0YXR1cyAhPT0gJ2ZhaWxlZCcgJiYgc3RhdHVzICE9PSAnY2FuY2VsbGVkJykgc3RhdHVzID0gJ2Vycm9yJztcbiAgaWYgKGFzc2VydGlvbnMuc29tZSgoaXRlbSkgPT4gaXRlbS5zdGF0dXMgPT09ICdwZW5kaW5nJykgJiYgc3RhdHVzID09PSAncGFzc2VkJykgc3RhdHVzID0gJ3BlbmRpbmcnO1xuICBjb25zdCBsb2dnaW5nID0gZGVmaW5pdGlvbi5sb2dnaW5nID8/IG9wdGlvbnMubG9nZ2luZyA/PyB7IHN1Y2Nlc3M6IGZhbHNlLCBmYWlsdXJlOiB0cnVlIH07XG4gIGNvbnN0IGluY2x1ZGVTdW1tYXJ5ID0gc3RhdHVzID09PSAncGFzc2VkJyA/IGxvZ2dpbmcuc3VjY2VzcyA6IGxvZ2dpbmcuZmFpbHVyZTtcbiAgY29uc3Qgb3BlcmF0aW9uUmVjb3JkID0gcmVjb3JkZXIuc25hcHNob3Qoc3RhdHVzKTtcbiAgY29uc3QgZXhlY3V0aW9uU3VtbWFyeTogRXhlY3V0aW9uU3VtbWFyeVN0ZXBbXSA9IG9wZXJhdGlvblJlY29yZC5vcGVyYXRpb25zLm1hcCgob3BlcmF0aW9uLCBpbmRleCkgPT4gKHtcbiAgICBzZXE6IGluZGV4ICsgMSxcbiAgICBwdXJwb3NlOiBkZXNjcmliZUFjdGlvbihvcGVyYXRpb24uYWN0aW9uKSxcbiAgICByZXN1bHQ6IG9wZXJhdGlvbi5yZXBsYXlhYmxlID09PSBmYWxzZSA/ICflt7LlrozmiJDvvIjkuI3lj6/lronlhajlm57mlL7vvIknIDogbG9jYWxpemVTdGF0dXMoJ3Bhc3NlZCcpLFxuICB9KSk7XG4gIGlmIChzdGF0dXMgIT09ICdwYXNzZWQnKSB7XG4gICAgY29uc3QgZmFpbGVkQXNzZXJ0aW9uID0gYXNzZXJ0aW9ucy5zb21lKChpdGVtKSA9PiBpdGVtLnN0YXR1cyA9PT0gJ2ZhaWxlZCcpO1xuICAgIGNvbnN0IHBlbmRpbmdBc3NlcnRpb24gPSBhc3NlcnRpb25zLnNvbWUoKGl0ZW0pID0+IGl0ZW0uc3RhdHVzID09PSAncGVuZGluZycpO1xuICAgIGNvbnN0IGNsZWFudXBGYWlsZWQgPSBjbGVhbnVwLnN0YXR1cyA9PT0gJ2Vycm9yJztcbiAgICBjb25zdCBmYWlsdXJlID0gcHJpbWFyeUVycm9yID8/IGNsZWFudXAuZXJyb3JzWzBdID8/IChmYWlsZWRBc3NlcnRpb24gPyAnQ2FzZSBhc3NlcnRpb24gZmFpbGVkJyA6IHBlbmRpbmdBc3NlcnRpb24gPyAnQ2FzZSBhc3NlcnRpb24gcGVuZGluZycgOiAnQ2FzZSBkaWQgbm90IGNvbXBsZXRlIHdpdGggcGFzc2luZyBldmlkZW5jZScpO1xuICAgIGNvbnN0IHZpc2lvbkNoZWNrID0gL21vZGVsIGRvZXMgbm90IHN1cHBvcnQgdmlzaW9uIHNjcmVlbnNob3RzL2kudGVzdChtZXNzYWdlKGZhaWx1cmUpKTtcbiAgICBleGVjdXRpb25TdW1tYXJ5LnB1c2goe1xuICAgICAgc2VxOiBleGVjdXRpb25TdW1tYXJ5Lmxlbmd0aCArIDEsXG4gICAgICBwdXJwb3NlOiB2aXNpb25DaGVjayA/ICfmqKHlnovor7fmsYLmiKrlm77op4Llr58nIDogZmFpbGVkQXNzZXJ0aW9uIHx8IHBlbmRpbmdBc3NlcnRpb24gPyAn6aqM6K+B55So5L6L5pat6KiAJyA6IGNsZWFudXBGYWlsZWQgPyAn5riF55CG6L+Q6KGM6LWE5rqQJyA6ICflrozmiJDnlKjkvosnLFxuICAgICAgcmVzdWx0OiBsb2NhbGl6ZVN0YXR1cyhzdGF0dXMpLFxuICAgICAgcmVhc29uOiBsb2NhbGl6ZUZhaWx1cmUoZmFpbHVyZSksXG4gICAgICBmaXhTdWdnZXN0aW9uOiBmYWlsdXJlU3VnZ2VzdGlvbihmYWlsdXJlKSxcbiAgICB9KTtcbiAgfVxuICByZXR1cm4ge1xuICAgIGV4ZWN1dGlvbklkLCBncm91cElkOiBkZXBzLmdyb3VwSWQgPz8gJycsIGNhc2VJZDogZGVmaW5pdGlvbi5pZCwgbW9kZTogb3B0aW9ucy5tb2RlLCBzdGF0dXMsXG4gICAgLi4uKHByaW1hcnlFcnJvciA/IHsgcmVhc29uOiBsb2NhbGl6ZUZhaWx1cmUocHJpbWFyeUVycm9yKSB9IDogY2xlYW51cC5zdGF0dXMgPT09ICdlcnJvcicgJiYgc3RhdHVzID09PSAnZXJyb3InID8geyByZWFzb246IGNsZWFudXAuZXJyb3JzLmpvaW4oJ++8mycpIH0gOiB7fSksXG4gICAgY2xlYW51cCwgYXNzZXJ0aW9ucywgcGxhbnMsIGFydGlmYWN0czogW10sIHVzYWdlLCBtb2RlbENhbGxzLCBvcGVyYXRpb25SZWNvcmQsXG4gICAgLi4uKGluY2x1ZGVTdW1tYXJ5ID8geyBleGVjdXRpb25TdW1tYXJ5IH0gOiB7fSksXG4gICAgc3RhcnRlZEF0OiBzdGFydGVkLCBlbmRlZEF0OiBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCksIGFjdGl2ZU1zOiBNYXRoLm1heCgwLCAoZGVwcy5ub3cgPz8gRGF0ZS5ub3cpKCkgLSBzdGFydCksIGhhbmRvZmZNczogMCxcbiAgICAuLi4ob3B0aW9ucy5zb3VyY2VWZXJzaW9uID8geyBzb3VyY2VWZXJzaW9uOiBvcHRpb25zLnNvdXJjZVZlcnNpb24gfSA6IHt9KSxcbiAgfTtcbn1cbiJdLCJtYXBwaW5ncyI6IkFBQUEsU0FBU0EsVUFBVSxRQUFRLGFBQWE7QUFHeEMsU0FBU0MsaUJBQWlCLFFBQVEseUJBQXlCO0FBQzNELFNBQVNDLGNBQWMsRUFBRUMsaUJBQWlCLEVBQUVDLGVBQWUsRUFBRUMsY0FBYyxRQUFRLHVCQUF1QjtBQUMxRyxTQUFTQyxZQUFZLEVBQUVDLGVBQWUsRUFBRUMsT0FBTyxRQUFxQyxrQkFBa0I7QUFpQnRHLFNBQVNDLE9BQU9BLENBQUNDLEtBQWMsRUFBVTtFQUFFLE9BQU9BLEtBQUssWUFBWUMsS0FBSyxHQUFHRCxLQUFLLENBQUNELE9BQU8sR0FBR0csTUFBTSxDQUFDRixLQUFLLENBQUM7QUFBRTtBQUMxRyxTQUFTRyxTQUFTQSxDQUFDSCxLQUFjLEVBQUVJLE1BQW1CLEVBQVc7RUFBRSxPQUFPQSxNQUFNLENBQUNDLE9BQU8sSUFBS0wsS0FBSyxZQUFZQyxLQUFLLElBQUlELEtBQUssQ0FBQ00sSUFBSSxLQUFLLFlBQWE7QUFBRTtBQUVySixTQUFTQyxVQUFVQSxDQUFDQyxLQUFXLEVBQVE7RUFDckMsSUFBSUMsS0FBSyxDQUFDQyxPQUFPLENBQUNGLEtBQUssQ0FBQyxFQUFFLE9BQU9BLEtBQUssQ0FBQ0csR0FBRyxDQUFDSixVQUFVLENBQUM7RUFDdEQsSUFBSUMsS0FBSyxJQUFJLE9BQU9BLEtBQUssS0FBSyxRQUFRLEVBQUUsT0FBT0ksTUFBTSxDQUFDQyxXQUFXLENBQUNELE1BQU0sQ0FBQ0UsT0FBTyxDQUFDTixLQUFLLENBQUMsQ0FBQ0csR0FBRyxDQUFDLENBQUMsQ0FBQ0ksR0FBRyxFQUFFQyxJQUFJLENBQUMsS0FBSyxDQUFDRCxHQUFHLEVBQUUsbUNBQW1DLENBQUNFLElBQUksQ0FBQ0YsR0FBRyxDQUFDLEdBQUcsWUFBWSxHQUFHUixVQUFVLENBQUNTLElBQUksQ0FBQyxDQUFDLENBQUMsQ0FBQztFQUNyTSxPQUFPUixLQUFLO0FBQ2Q7QUFFQSxPQUFPLGVBQWVVLE9BQU9BLENBQUNDLFVBQTBCLEVBQUVDLE9BQXVCLEVBQUVDLElBQTRCLEVBQXVCO0VBQUEsSUFBQUMsU0FBQSxFQUFBQyxJQUFBLEVBQUFDLGlCQUFBLEVBQUFDLFFBQUEsRUFBQUMsS0FBQSxFQUFBQyxxQkFBQSxFQUFBQyxLQUFBLEVBQUFDLG1CQUFBLEVBQUFDLGFBQUEsRUFBQUMsVUFBQTtFQUNwSSxNQUFNQyxPQUFPLEdBQUcsSUFBSUMsSUFBSSxDQUFDLENBQUMsQ0FBQ0MsV0FBVyxDQUFDLENBQUM7RUFDeEMsTUFBTUMsS0FBSyxHQUFHLEVBQUFiLFNBQUEsR0FBQ0QsSUFBSSxDQUFDZSxHQUFHLGNBQUFkLFNBQUEsY0FBQUEsU0FBQSxHQUFJVyxJQUFJLENBQUNHLEdBQUcsRUFBRSxDQUFDO0VBQ3RDLE1BQU1DLFdBQVcsSUFBQWQsSUFBQSxJQUFBQyxpQkFBQSxHQUFHSCxJQUFJLENBQUNnQixXQUFXLGNBQUFiLGlCQUFBLGNBQUFBLGlCQUFBLElBQUFDLFFBQUEsR0FBSUosSUFBSSxDQUFDaUIsRUFBRSxjQUFBYixRQUFBLHVCQUFQQSxRQUFBLENBQUFjLElBQUEsQ0FBQWxCLElBQVUsQ0FBQyxjQUFBRSxJQUFBLGNBQUFBLElBQUEsR0FBSWpDLFVBQVUsQ0FBQyxDQUFDO0VBQ25FLE1BQU1rRCxpQkFBaUIsR0FBRyxJQUFJQyxlQUFlLENBQUMsQ0FBQztFQUMvQyxNQUFNQyxZQUFZLEdBQUdyQixJQUFJLENBQUNzQixPQUFPLENBQUN2QyxNQUFNO0VBQ3hDLE1BQU13QyxVQUFVLEdBQUdBLENBQUEsS0FBTUosaUJBQWlCLENBQUNLLEtBQUssQ0FBQ0gsWUFBWSxDQUFDSSxNQUFNLENBQUM7RUFDckUsSUFBSUosWUFBWSxDQUFDckMsT0FBTyxFQUFFdUMsVUFBVSxDQUFDLENBQUMsQ0FBQyxLQUFNRixZQUFZLENBQUNLLGdCQUFnQixDQUFDLE9BQU8sRUFBRUgsVUFBVSxFQUFFO0lBQUVJLElBQUksRUFBRTtFQUFLLENBQUMsQ0FBQztFQUMvRyxNQUFNQyxHQUFnQixHQUFHO0lBQUUsR0FBRzVCLElBQUksQ0FBQ3NCLE9BQU87SUFBRU4sV0FBVztJQUFFakMsTUFBTSxFQUFFb0MsaUJBQWlCLENBQUNwQztFQUFPLENBQUM7RUFDM0YsTUFBTThDLFFBQVEsR0FBRyxJQUFJM0QsaUJBQWlCLENBQUM7SUFBRTRELEtBQUssRUFBRUYsR0FBRyxDQUFDRSxLQUFLO0lBQUVkLFdBQVc7SUFBRWUsTUFBTSxFQUFFakMsVUFBVSxDQUFDbUIsRUFBRTtJQUFFZSxJQUFJLEVBQUVqQyxPQUFPLENBQUNpQztFQUFLLENBQUMsQ0FBQztFQUNwSCxNQUFNQyxPQUFPLEdBQUdDLFVBQVUsQ0FBQyxNQUFNZixpQkFBaUIsQ0FBQ0ssS0FBSyxDQUFDLElBQUk1QyxLQUFLLENBQUMsdUJBQXVCLENBQUMsQ0FBQyxHQUFBeUIsS0FBQSxJQUFBQyxxQkFBQSxHQUFFUixVQUFVLENBQUNxQyxTQUFTLGNBQUE3QixxQkFBQSxjQUFBQSxxQkFBQSxHQUFJTixJQUFJLENBQUNvQyxhQUFhLGNBQUEvQixLQUFBLGNBQUFBLEtBQUEsR0FBSSxNQUFPLENBQUM7RUFDcEosTUFBTWdDLFVBQTZCLEdBQUcsRUFBRTtFQUN4QyxNQUFNQyxLQUFhLEdBQUcsRUFBRTtFQUN4QixJQUFJQyxVQUFVLEdBQUcsQ0FBQztFQUNsQixJQUFJQyxLQUFLLEdBQUc7SUFBRUMsV0FBVyxFQUFFLENBQWtCO0lBQUVDLFlBQVksRUFBRTtFQUFtQixDQUFDO0VBQ2pGLE1BQU1DLFFBQVEsR0FBSXhELEtBQWMsSUFBVztJQUN6QyxJQUFJLENBQUNBLEtBQUssSUFBSSxPQUFPQSxLQUFLLEtBQUssUUFBUSxJQUFJQyxLQUFLLENBQUNDLE9BQU8sQ0FBQ0YsS0FBSyxDQUFDLEVBQUU7SUFDakUsTUFBTXlELFNBQVMsR0FBR3pELEtBQTBEO0lBQzVFLElBQUksT0FBT3lELFNBQVMsQ0FBQ0gsV0FBVyxLQUFLLFFBQVEsSUFBSSxPQUFPRCxLQUFLLENBQUNDLFdBQVcsS0FBSyxRQUFRLEVBQUVELEtBQUssQ0FBQ0MsV0FBVyxJQUFJRyxTQUFTLENBQUNILFdBQVcsQ0FBQyxLQUM5SCxJQUFJRyxTQUFTLENBQUNILFdBQVcsS0FBSyxJQUFJLEVBQUVELEtBQUssQ0FBQ0MsV0FBVyxHQUFHLElBQUk7SUFDakUsSUFBSSxPQUFPRyxTQUFTLENBQUNGLFlBQVksS0FBSyxRQUFRLElBQUksT0FBT0YsS0FBSyxDQUFDRSxZQUFZLEtBQUssUUFBUSxFQUFFRixLQUFLLENBQUNFLFlBQVksSUFBSUUsU0FBUyxDQUFDRixZQUFZLENBQUMsS0FDbEksSUFBSUUsU0FBUyxDQUFDRixZQUFZLEtBQUssSUFBSSxFQUFFRixLQUFLLENBQUNFLFlBQVksR0FBRyxJQUFJO0VBQ3JFLENBQUM7RUFDRCxNQUFNRyxrQkFBa0IsR0FBSUMsTUFBWSxJQUFXO0lBQ2pELElBQUksQ0FBQ0EsTUFBTSxJQUFJLE9BQU9BLE1BQU0sS0FBSyxRQUFRLElBQUkxRCxLQUFLLENBQUNDLE9BQU8sQ0FBQ3lELE1BQU0sQ0FBQyxFQUFFO0lBQ3BFLElBQUksTUFBTSxJQUFJQSxNQUFNLEVBQUVSLEtBQUssQ0FBQ1MsSUFBSSxDQUFDRCxNQUFNLENBQUNFLElBQUksQ0FBQztJQUM3QyxJQUFJLE9BQU8sSUFBSUYsTUFBTSxFQUFFSCxRQUFRLENBQUNHLE1BQU0sQ0FBQ04sS0FBSyxDQUFDO0lBQzdDLElBQUksWUFBWSxJQUFJTSxNQUFNLElBQUksT0FBT0EsTUFBTSxDQUFDUCxVQUFVLEtBQUssUUFBUSxFQUFFQSxVQUFVLElBQUlPLE1BQU0sQ0FBQ1AsVUFBVTtJQUNwRyxJQUFJLFlBQVksSUFBSU8sTUFBTSxJQUFJMUQsS0FBSyxDQUFDQyxPQUFPLENBQUN5RCxNQUFNLENBQUNULFVBQVUsQ0FBQyxFQUFFQSxVQUFVLENBQUNVLElBQUksQ0FBQyxHQUFJRCxNQUFNLENBQUNULFVBQVUsQ0FBa0MvQyxHQUFHLENBQUVLLElBQUksS0FBTTtNQUFFLEdBQUdBLElBQUk7TUFBRXNELFFBQVEsRUFBRS9ELFVBQVUsQ0FBQ1MsSUFBSSxDQUFDc0QsUUFBUTtJQUFFLENBQUMsQ0FBQyxDQUFDLENBQUM7RUFDM00sQ0FBQztFQUNELE1BQU1DLEtBQUssR0FBR2xELElBQUksQ0FBQ21ELGNBQWM7RUFDakMsTUFBTUMsb0JBQW9CLEdBQUlDLE1BQW1CO0lBQUEsSUFBQUMsY0FBQTtJQUFBLE9BQW1CO01BQ2xFLEdBQUdELE1BQU07TUFDVCxJQUFJLENBQUFDLGNBQUEsR0FBQUQsTUFBTSxDQUFDRSxNQUFNLGNBQUFELGNBQUEsZUFBYkEsY0FBQSxDQUFlRSxLQUFLLEdBQUc7UUFBRUQsTUFBTSxFQUFFO1VBQ25DLEdBQUdGLE1BQU0sQ0FBQ0UsTUFBTTtVQUNoQkMsS0FBSyxFQUFFLE1BQUFBLENBQU9DLFdBQW1CLEVBQUVDLGFBQTBCLEtBQUs7WUFDaEU7WUFDQSxNQUFNWixNQUFNLEdBQUcsTUFBTU8sTUFBTSxDQUFDRSxNQUFNLENBQUVDLEtBQUssQ0FBRUMsV0FBVyxFQUFFO2NBQUUsR0FBR0MsYUFBYTtjQUFFQyxNQUFNLEVBQUVOLE1BQU0sQ0FBQ007WUFBTyxDQUFDLENBQUM7WUFDcEdkLGtCQUFrQixDQUFDQyxNQUFNLENBQUM7WUFDMUIsT0FBT0EsTUFBTTtVQUNmO1FBQ0Y7TUFBRSxDQUFDLEdBQUcsQ0FBQyxDQUFDLENBQUM7TUFDVGEsTUFBTSxFQUFFLE1BQU9DLFNBQVMsSUFBSztRQUMzQixNQUFNZCxNQUFNLEdBQUcsTUFBTU8sTUFBTSxDQUFDTSxNQUFNLENBQUNDLFNBQVMsQ0FBQztRQUM3Q3ZCLFVBQVUsQ0FBQ1UsSUFBSSxDQUFDO1VBQUUsR0FBR0QsTUFBTTtVQUFFRyxRQUFRLEVBQUUvRCxVQUFVLENBQUM0RCxNQUFNLENBQUNHLFFBQVE7UUFBRSxDQUFDLENBQUM7UUFDckUsSUFBSUgsTUFBTSxDQUFDRyxRQUFRLElBQUksT0FBT0gsTUFBTSxDQUFDRyxRQUFRLEtBQUssUUFBUSxJQUFJLENBQUM3RCxLQUFLLENBQUNDLE9BQU8sQ0FBQ3lELE1BQU0sQ0FBQ0csUUFBUSxDQUFDLEVBQUU7VUFDN0YsSUFBSSxPQUFPLElBQUlILE1BQU0sQ0FBQ0csUUFBUSxFQUFFTixRQUFRLENBQUNHLE1BQU0sQ0FBQ0csUUFBUSxDQUFDVCxLQUFLLENBQUM7VUFDL0QsSUFBSSxZQUFZLElBQUlNLE1BQU0sQ0FBQ0csUUFBUSxJQUFJLE9BQU9ILE1BQU0sQ0FBQ0csUUFBUSxDQUFDVixVQUFVLEtBQUssUUFBUSxFQUFFQSxVQUFVLElBQUlPLE1BQU0sQ0FBQ0csUUFBUSxDQUFDVixVQUFVO1FBQ2pJO1FBQ0EsT0FBT08sTUFBTTtNQUNmO0lBQ0YsQ0FBQztFQUFBLENBQUM7RUFDRixJQUFJZSxZQUFxQjtFQUN6QixJQUFJQyxNQUFjLEdBQUcsU0FBUztFQUM5QixNQUFNQyxRQUFnQyxHQUFHO0lBQ3ZDLEdBQUcvRCxJQUFJO0lBQ1BtRCxjQUFjLEVBQUVELEtBQUssR0FBRyxDQUFDYyxHQUFHLEVBQUVYLE1BQU0sRUFBRVksSUFBSSxLQUFLZixLQUFLLENBQUNjLEdBQUcsRUFBRVosb0JBQW9CLENBQUNDLE1BQU0sQ0FBQyxFQUFFWSxJQUFJLENBQUMsR0FBR0M7RUFDbEcsQ0FBQztFQUVELE1BQU1DLFVBQVUsR0FBRyxNQUFBQSxDQUFPQyxJQUFpQixFQUFFQyxLQUFhLEVBQUVoQixNQUFtQixLQUFvQjtJQUNqRyxLQUFLLE1BQU1XLEdBQUcsSUFBSUksSUFBSSxFQUFFO01BQ3RCLElBQUksQ0FBQ2xCLEtBQUssRUFBRSxNQUFNLElBQUl0RSxLQUFLLENBQUMsR0FBR3lGLEtBQUsscUJBQXFCTCxHQUFHLENBQUNBLEdBQUcseUNBQXlDLENBQUM7TUFDMUcsSUFBSTtRQUNGLE1BQU1kLEtBQUssQ0FBQ2MsR0FBRyxFQUFFWixvQkFBb0IsQ0FBQ0MsTUFBTSxDQUFDLENBQUM7UUFDOUMsSUFBSUEsTUFBTSxDQUFDdEUsTUFBTSxDQUFDQyxPQUFPLElBQUlxRixLQUFLLEtBQUssU0FBUyxFQUFFLE1BQU05RSxNQUFNLENBQUMrRSxNQUFNLENBQUMsSUFBSTFGLEtBQUssQ0FBQyw4QkFBOEIsQ0FBQyxFQUFFO1VBQUVLLElBQUksRUFBRTtRQUFhLENBQUMsQ0FBQztNQUMxSSxDQUFDLENBQ0QsT0FBT04sS0FBSyxFQUFFO1FBQ1osSUFBSUEsS0FBSyxZQUFZQyxLQUFLLElBQUlELEtBQUssQ0FBQ00sSUFBSSxLQUFLLFlBQVksRUFBRSxNQUFNTixLQUFLO1FBQ3RFLE1BQU0sSUFBSUMsS0FBSyxDQUFDLEdBQUd5RixLQUFLLHFCQUFxQkwsR0FBRyxDQUFDQSxHQUFHLEtBQUt0RixPQUFPLENBQUNDLEtBQUssQ0FBQyxFQUFFLEVBQUU7VUFBRTRGLEtBQUssRUFBRTVGO1FBQU0sQ0FBQyxDQUFDO01BQzlGO0lBQ0Y7RUFDRixDQUFDO0VBRUQsTUFBTTZGLE1BQU0sR0FBRyxNQUFBQSxDQUFPWixTQUFvQixFQUFFYSxTQUFTLEdBQUcsQ0FBQyxLQUFvQjtJQUMzRSxNQUFNO01BQUVDLElBQUksRUFBRUMsU0FBUztNQUFFLEdBQUdDO0lBQWMsQ0FBQyxHQUFHaEIsU0FBMEM7SUFDeEYsTUFBTWlCLE9BQU8sR0FBR0QsYUFBMEI7SUFDMUMsTUFBTTlCLE1BQU0sR0FBRyxNQUFNdkUsWUFBWSxDQUFDc0csT0FBTyxFQUFFakQsR0FBRyxFQUFFbUMsUUFBUSxDQUFDO0lBQ3pEbEMsUUFBUSxDQUFDMkMsTUFBTSxDQUFDNUMsR0FBRyxFQUFFNkMsU0FBUyxFQUFFO01BQUVLLEVBQUUsRUFBRSxRQUFRO01BQUVsQixTQUFTLEVBQUVpQjtJQUFRLENBQUMsRUFBRS9CLE1BQXlCLENBQUM7SUFDaEcsSUFBSUEsTUFBTSxDQUFDRyxRQUFRLElBQUksT0FBT0gsTUFBTSxDQUFDRyxRQUFRLEtBQUssUUFBUSxJQUFJLENBQUM3RCxLQUFLLENBQUNDLE9BQU8sQ0FBQ3lELE1BQU0sQ0FBQ0csUUFBUSxDQUFDLEVBQUU7TUFDN0YsSUFBSSxPQUFPLElBQUlILE1BQU0sQ0FBQ0csUUFBUSxFQUFFTixRQUFRLENBQUNHLE1BQU0sQ0FBQ0csUUFBUSxDQUFDVCxLQUFLLENBQUM7TUFDL0QsSUFBSSxZQUFZLElBQUlNLE1BQU0sQ0FBQ0csUUFBUSxJQUFJLE9BQU9ILE1BQU0sQ0FBQ0csUUFBUSxDQUFDVixVQUFVLEtBQUssUUFBUSxFQUFFQSxVQUFVLElBQUlPLE1BQU0sQ0FBQ0csUUFBUSxDQUFDVixVQUFVO0lBQ2pJO0lBQ0FGLFVBQVUsQ0FBQ1UsSUFBSSxDQUFDO01BQUUsR0FBR0QsTUFBTTtNQUFFRyxRQUFRLEVBQUUvRCxVQUFVLENBQUM0RCxNQUFNLENBQUNHLFFBQVE7SUFBRSxDQUFDLENBQUM7RUFDdkUsQ0FBQztFQUVELE1BQU04QixnQkFBZ0IsR0FBRyxNQUFBQSxDQUFBLEtBQTJCO0lBQUEsSUFBQUMsb0JBQUEsRUFBQUMscUJBQUE7SUFDbEQsSUFBSW5GLFVBQVUsQ0FBQ2tDLElBQUksS0FBSyxTQUFTLElBQUksR0FBQWdELG9CQUFBLEdBQUNsRixVQUFVLENBQUNvRixRQUFRLGNBQUFGLG9CQUFBLGVBQW5CQSxvQkFBQSxDQUFxQkcsSUFBSSxDQUFDLENBQUMsR0FBRTtNQUNqRSxNQUFNckMsTUFBTSxHQUFHLE1BQU10RSxlQUFlLENBQUNzQixVQUFVLENBQUNzRixXQUFXLEVBQUV0RixVQUFVLENBQUNvRixRQUFRLEVBQUVyRCxRQUFRLENBQUN3RCxXQUFXLENBQUN6RCxHQUFHLEVBQUUsQ0FBQyxDQUFDLEVBQUVtQyxRQUFRLENBQUM7TUFDekgxQixVQUFVLENBQUNVLElBQUksQ0FBQyxHQUFHRCxNQUFNLENBQUNULFVBQVUsQ0FBQztNQUNyQ0MsS0FBSyxDQUFDUyxJQUFJLENBQUNELE1BQU0sQ0FBQ0UsSUFBSSxDQUFDO01BQ3ZCO0lBQ0Y7SUFDQSxNQUFNbUIsVUFBVSxFQUFBYyxxQkFBQSxHQUFDakYsSUFBSSxDQUFDc0YsZUFBZSxjQUFBTCxxQkFBQSxjQUFBQSxxQkFBQSxHQUFJLEVBQUUsRUFBRSxrQkFBa0IsRUFBRXJELEdBQUcsQ0FBQztJQUNyRSxNQUFNdUMsVUFBVSxDQUFDckUsVUFBVSxDQUFDeUYsVUFBVSxFQUFFLGlCQUFpQixFQUFFM0QsR0FBRyxDQUFDO0lBQy9ELElBQUk5QixVQUFVLENBQUNrQyxJQUFJLEtBQUssU0FBUyxFQUFFO01BQ2pDLE1BQU1jLE1BQU0sR0FBRyxNQUFNdEUsZUFBZSxDQUFDc0IsVUFBVSxDQUFDc0YsV0FBVyxFQUFFdEYsVUFBVSxDQUFDb0YsUUFBUSxFQUFFckQsUUFBUSxDQUFDd0QsV0FBVyxDQUFDekQsR0FBRyxFQUFFLENBQUMsQ0FBQyxFQUFFbUMsUUFBUSxDQUFDO01BQ3pIcEIsUUFBUSxDQUFDRyxNQUFNLENBQUNOLEtBQUssQ0FBQztNQUN0QkQsVUFBVSxJQUFJTyxNQUFNLENBQUNQLFVBQVU7TUFDL0JELEtBQUssQ0FBQ1MsSUFBSSxDQUFDRCxNQUFNLENBQUNFLElBQUksQ0FBQztNQUN2QlgsVUFBVSxDQUFDVSxJQUFJLENBQUMsR0FBR0QsTUFBTSxDQUFDVCxVQUFVLENBQUMvQyxHQUFHLENBQUVLLElBQUksS0FBTTtRQUFFLEdBQUdBLElBQUk7UUFBRXNELFFBQVEsRUFBRS9ELFVBQVUsQ0FBQ1MsSUFBSSxDQUFDc0QsUUFBUTtNQUFFLENBQUMsQ0FBQyxDQUFDLENBQUM7TUFDdkcsSUFBSXJCLEdBQUcsQ0FBQzdDLE1BQU0sQ0FBQ0MsT0FBTyxFQUFFLE1BQU1PLE1BQU0sQ0FBQytFLE1BQU0sQ0FBQyxJQUFJMUYsS0FBSyxDQUFDLDhCQUE4QixDQUFDLEVBQUU7UUFBRUssSUFBSSxFQUFFO01BQWEsQ0FBQyxDQUFDO01BQzlHLElBQUlhLFVBQVUsQ0FBQ29GLFFBQVEsSUFBSXBDLE1BQU0sQ0FBQ1QsVUFBVSxDQUFDbUQsTUFBTSxLQUFLLENBQUMsRUFBRSxNQUFNaEIsTUFBTSxDQUFDO1FBQUVpQixJQUFJLEVBQUUsVUFBVTtRQUFFUCxRQUFRLEVBQUVwRixVQUFVLENBQUNvRjtNQUFTLENBQUMsRUFBRSxDQUFDLENBQUM7TUFDL0g7SUFDRjtJQUNBLEtBQUssTUFBTSxDQUFDVCxTQUFTLEVBQUVpQixJQUFJLENBQUMsSUFBSTVGLFVBQVUsQ0FBQzZGLEtBQUssQ0FBQ2xHLE9BQU8sQ0FBQyxDQUFDLEVBQUU7TUFDMUQsSUFBSW1DLEdBQUcsQ0FBQzdDLE1BQU0sQ0FBQ0MsT0FBTyxFQUFFLE1BQU1PLE1BQU0sQ0FBQytFLE1BQU0sQ0FBQyxJQUFJMUYsS0FBSyxDQUFDLDhCQUE4QixDQUFDLEVBQUU7UUFBRUssSUFBSSxFQUFFO01BQWEsQ0FBQyxDQUFDO01BQzlHLElBQUl5RyxJQUFJLENBQUNoQixJQUFJLEtBQUssUUFBUSxFQUFFLE1BQU1GLE1BQU0sQ0FBQ2tCLElBQUksRUFBRWpCLFNBQVMsQ0FBQyxDQUFDLEtBQ3JEO1FBQ0gsTUFBTW1CLFdBQVcsR0FBRy9ELFFBQVEsQ0FBQ3dELFdBQVcsQ0FBQ3pELEdBQUcsRUFBRTZDLFNBQVMsQ0FBQztRQUN4RCxNQUFNb0IsVUFBVSxHQUFHLE1BQU1wSCxPQUFPLENBQUNpSCxJQUFJLEVBQUVFLFdBQVcsRUFBRTdCLFFBQVEsQ0FBQztRQUM3RCxJQUFJOEIsVUFBVSxJQUFJLE9BQU9BLFVBQVUsS0FBSyxRQUFRLElBQUksQ0FBQ3pHLEtBQUssQ0FBQ0MsT0FBTyxDQUFDd0csVUFBVSxDQUFDLEVBQUU7VUFDOUUsSUFBSSxNQUFNLElBQUlBLFVBQVUsRUFBRXZELEtBQUssQ0FBQ1MsSUFBSSxDQUFDOEMsVUFBVSxDQUFDN0MsSUFBWSxDQUFDO1VBQzdELElBQUksT0FBTyxJQUFJNkMsVUFBVSxFQUFFbEQsUUFBUSxDQUFDa0QsVUFBVSxDQUFDckQsS0FBSyxDQUFDO1VBQ3JELElBQUksWUFBWSxJQUFJcUQsVUFBVSxJQUFJLE9BQU9BLFVBQVUsQ0FBQ3RELFVBQVUsS0FBSyxRQUFRLEVBQUVBLFVBQVUsSUFBSXNELFVBQVUsQ0FBQ3RELFVBQVU7VUFDaEgsSUFBSSxZQUFZLElBQUlzRCxVQUFVLElBQUl6RyxLQUFLLENBQUNDLE9BQU8sQ0FBQ3dHLFVBQVUsQ0FBQ3hELFVBQVUsQ0FBQyxFQUFFQSxVQUFVLENBQUNVLElBQUksQ0FBQyxHQUFHOEMsVUFBVSxDQUFDeEQsVUFBMEMsQ0FBQztRQUNuSjtNQUNGO01BQ0EsSUFBSVQsR0FBRyxDQUFDN0MsTUFBTSxDQUFDQyxPQUFPLEVBQUUsTUFBTU8sTUFBTSxDQUFDK0UsTUFBTSxDQUFDLElBQUkxRixLQUFLLENBQUMsOEJBQThCLENBQUMsRUFBRTtRQUFFSyxJQUFJLEVBQUU7TUFBYSxDQUFDLENBQUM7SUFDaEg7RUFDRixDQUFDO0VBRUQsSUFBSTZHLE9BQXNCLEdBQUc7SUFBRWhDLE1BQU0sRUFBRSxRQUFRO0lBQUVpQyxNQUFNLEVBQUU7RUFBRyxDQUFDO0VBQzdELElBQUk7SUFDRixJQUFJO01BQ0YsTUFBTWhCLGdCQUFnQixDQUFDLENBQUM7TUFDeEIsSUFBSTFDLFVBQVUsQ0FBQzJELElBQUksQ0FBRXJHLElBQUksSUFBS0EsSUFBSSxDQUFDbUUsTUFBTSxLQUFLLFFBQVEsQ0FBQyxFQUFFQSxNQUFNLEdBQUcsUUFBUSxDQUFDLEtBQ3RFLElBQUl6QixVQUFVLENBQUMyRCxJQUFJLENBQUVyRyxJQUFJLElBQUtBLElBQUksQ0FBQ21FLE1BQU0sS0FBSyxTQUFTLENBQUMsSUFBSXpCLFVBQVUsQ0FBQ21ELE1BQU0sS0FBSyxDQUFDLEVBQUUxQixNQUFNLEdBQUcsU0FBUyxDQUFDLEtBQ3hHQSxNQUFNLEdBQUcsUUFBUTtJQUN4QixDQUFDLENBQUMsT0FBT25GLEtBQUssRUFBRTtNQUNka0YsWUFBWSxHQUFHbEYsS0FBSztNQUNwQm1GLE1BQU0sR0FBR2hGLFNBQVMsQ0FBQ0gsS0FBSyxFQUFFaUQsR0FBRyxDQUFDN0MsTUFBTSxDQUFDLEdBQUcsV0FBVyxHQUFJc0QsVUFBVSxDQUFDMkQsSUFBSSxDQUFFckcsSUFBSSxJQUFLQSxJQUFJLENBQUNtRSxNQUFNLEtBQUssUUFBUSxDQUFDLEdBQUcsUUFBUSxHQUFHLE9BQVE7SUFDbEk7RUFDRixDQUFDLFNBQVM7SUFBQSxJQUFBbUMscUJBQUE7SUFDUkMsWUFBWSxDQUFDakUsT0FBTyxDQUFDO0lBQ3JCWixZQUFZLENBQUM4RSxtQkFBbUIsQ0FBQyxPQUFPLEVBQUU1RSxVQUFVLENBQUM7SUFDckQsTUFBTTZFLGlCQUFpQixHQUFHLElBQUloRixlQUFlLENBQUMsQ0FBQztJQUMvQyxJQUFJaUYsYUFBMEI7SUFDOUIsTUFBTUMsZUFBZSxHQUFHLElBQUlDLE9BQU8sQ0FBUUMsT0FBTyxJQUFLO01BQUVILGFBQWEsR0FBR0csT0FBTztJQUFFLENBQUMsQ0FBQztJQUNwRixNQUFNQyxZQUFZLEdBQUd2RSxVQUFVLENBQUMsTUFBTTtNQUFFa0UsaUJBQWlCLENBQUM1RSxLQUFLLENBQUMsSUFBSTVDLEtBQUssQ0FBQywyQkFBMkIsQ0FBQyxDQUFDO01BQUV5SCxhQUFhLENBQUMsQ0FBQztJQUFFLENBQUMsR0FBQUoscUJBQUEsR0FBRWpHLElBQUksQ0FBQzBHLGdCQUFnQixjQUFBVCxxQkFBQSxjQUFBQSxxQkFBQSxHQUFJLEtBQU0sQ0FBQztJQUM3SixNQUFNVSxVQUF1QixHQUFHO01BQUUsR0FBRy9FLEdBQUc7TUFBRTdDLE1BQU0sRUFBRXFILGlCQUFpQixDQUFDckg7SUFBTyxDQUFDO0lBQzVFLE1BQU1nSCxNQUFnQixHQUFHLEVBQUU7SUFDM0IsTUFBTWEsV0FBVyxHQUFHLENBQUMsWUFBWTtNQUMvQixLQUFLLE1BQU01QyxHQUFHLElBQUlsRSxVQUFVLENBQUNnRyxPQUFPLEVBQUU7UUFDcEMsSUFBSWEsVUFBVSxDQUFDNUgsTUFBTSxDQUFDQyxPQUFPLEVBQUU7UUFDL0IsSUFBSTtVQUNGLElBQUksQ0FBQ2tFLEtBQUssRUFBRSxNQUFNLElBQUl0RSxLQUFLLENBQUMsdUNBQXVDLENBQUM7VUFDcEUsTUFBTXNFLEtBQUssQ0FBQ2MsR0FBRyxFQUFFMkMsVUFBVSxDQUFDO1FBQzlCLENBQUMsQ0FBQyxPQUFPaEksS0FBSyxFQUFFO1VBQUVvSCxNQUFNLENBQUNoRCxJQUFJLENBQUNyRSxPQUFPLENBQUNDLEtBQUssQ0FBQyxDQUFDO1FBQUU7UUFDL0MsSUFBSWdJLFVBQVUsQ0FBQzVILE1BQU0sQ0FBQ0MsT0FBTyxFQUFFO01BQ2pDO0lBQ0YsQ0FBQyxFQUFFLENBQUM7SUFDSixJQUFJO01BQ0YsTUFBTXVILE9BQU8sQ0FBQ00sSUFBSSxDQUFDLENBQUNELFdBQVcsRUFBRU4sZUFBZSxDQUFDLENBQUM7TUFDbEQsSUFBSUYsaUJBQWlCLENBQUNySCxNQUFNLENBQUNDLE9BQU8sRUFBRStHLE1BQU0sQ0FBQ2hELElBQUksQ0FBQywyQkFBMkIsQ0FBQztJQUNoRixDQUFDLFNBQVM7TUFBRW1ELFlBQVksQ0FBQ08sWUFBWSxDQUFDO0lBQUU7SUFDeEMsSUFBSVYsTUFBTSxDQUFDUCxNQUFNLEVBQUVNLE9BQU8sR0FBRztNQUFFaEMsTUFBTSxFQUFFLE9BQU87TUFBRWlDLE1BQU0sRUFBRUEsTUFBTSxDQUFDekcsR0FBRyxDQUFDakIsZUFBZTtJQUFFLENBQUM7RUFDdkY7RUFDQSxJQUFJeUgsT0FBTyxDQUFDaEMsTUFBTSxLQUFLLE9BQU8sSUFBSUEsTUFBTSxLQUFLLFFBQVEsRUFBRUEsTUFBTSxHQUFHLE9BQU87RUFDdkUsSUFBSUQsWUFBWSxJQUFJQyxNQUFNLEtBQUssUUFBUSxJQUFJQSxNQUFNLEtBQUssV0FBVyxFQUFFQSxNQUFNLEdBQUcsT0FBTztFQUNuRixJQUFJekIsVUFBVSxDQUFDMkQsSUFBSSxDQUFFckcsSUFBSSxJQUFLQSxJQUFJLENBQUNtRSxNQUFNLEtBQUssU0FBUyxDQUFDLElBQUlBLE1BQU0sS0FBSyxRQUFRLEVBQUVBLE1BQU0sR0FBRyxTQUFTO0VBQ25HLE1BQU1nRCxPQUFPLElBQUF2RyxLQUFBLElBQUFDLG1CQUFBLEdBQUdWLFVBQVUsQ0FBQ2dILE9BQU8sY0FBQXRHLG1CQUFBLGNBQUFBLG1CQUFBLEdBQUlULE9BQU8sQ0FBQytHLE9BQU8sY0FBQXZHLEtBQUEsY0FBQUEsS0FBQSxHQUFJO0lBQUV3RyxPQUFPLEVBQUUsS0FBSztJQUFFQyxPQUFPLEVBQUU7RUFBSyxDQUFDO0VBQzFGLE1BQU1DLGNBQWMsR0FBR25ELE1BQU0sS0FBSyxRQUFRLEdBQUdnRCxPQUFPLENBQUNDLE9BQU8sR0FBR0QsT0FBTyxDQUFDRSxPQUFPO0VBQzlFLE1BQU1FLGVBQWUsR0FBR3JGLFFBQVEsQ0FBQ3NGLFFBQVEsQ0FBQ3JELE1BQU0sQ0FBQztFQUNqRCxNQUFNc0QsZ0JBQXdDLEdBQUdGLGVBQWUsQ0FBQ0csVUFBVSxDQUFDL0gsR0FBRyxDQUFDLENBQUNnSSxTQUFTLEVBQUVDLEtBQUssTUFBTTtJQUNyR0MsR0FBRyxFQUFFRCxLQUFLLEdBQUcsQ0FBQztJQUNkRSxPQUFPLEVBQUV0SixjQUFjLENBQUNtSixTQUFTLENBQUNJLE1BQU0sQ0FBQztJQUN6QzVFLE1BQU0sRUFBRXdFLFNBQVMsQ0FBQ0ssVUFBVSxLQUFLLEtBQUssR0FBRyxhQUFhLEdBQUdySixjQUFjLENBQUMsUUFBUTtFQUNsRixDQUFDLENBQUMsQ0FBQztFQUNILElBQUl3RixNQUFNLEtBQUssUUFBUSxFQUFFO0lBQUEsSUFBQThELEtBQUE7SUFDdkIsTUFBTUMsZUFBZSxHQUFHeEYsVUFBVSxDQUFDMkQsSUFBSSxDQUFFckcsSUFBSSxJQUFLQSxJQUFJLENBQUNtRSxNQUFNLEtBQUssUUFBUSxDQUFDO0lBQzNFLE1BQU1nRSxnQkFBZ0IsR0FBR3pGLFVBQVUsQ0FBQzJELElBQUksQ0FBRXJHLElBQUksSUFBS0EsSUFBSSxDQUFDbUUsTUFBTSxLQUFLLFNBQVMsQ0FBQztJQUM3RSxNQUFNaUUsYUFBYSxHQUFHakMsT0FBTyxDQUFDaEMsTUFBTSxLQUFLLE9BQU87SUFDaEQsTUFBTWtELE9BQU8sSUFBQVksS0FBQSxHQUFHL0QsWUFBWSxhQUFaQSxZQUFZLGNBQVpBLFlBQVksR0FBSWlDLE9BQU8sQ0FBQ0MsTUFBTSxDQUFDLENBQUMsQ0FBQyxjQUFBNkIsS0FBQSxjQUFBQSxLQUFBLEdBQUtDLGVBQWUsR0FBRyx1QkFBdUIsR0FBR0MsZ0JBQWdCLEdBQUcsd0JBQXdCLEdBQUcsNkNBQThDO0lBQzlMLE1BQU1FLFdBQVcsR0FBRyw0Q0FBNEMsQ0FBQ3BJLElBQUksQ0FBQ2xCLE9BQU8sQ0FBQ3NJLE9BQU8sQ0FBQyxDQUFDO0lBQ3ZGSSxnQkFBZ0IsQ0FBQ3JFLElBQUksQ0FBQztNQUNwQnlFLEdBQUcsRUFBRUosZ0JBQWdCLENBQUM1QixNQUFNLEdBQUcsQ0FBQztNQUNoQ2lDLE9BQU8sRUFBRU8sV0FBVyxHQUFHLFVBQVUsR0FBR0gsZUFBZSxJQUFJQyxnQkFBZ0IsR0FBRyxRQUFRLEdBQUdDLGFBQWEsR0FBRyxRQUFRLEdBQUcsTUFBTTtNQUN0SGpGLE1BQU0sRUFBRXhFLGNBQWMsQ0FBQ3dGLE1BQU0sQ0FBQztNQUM5QnJDLE1BQU0sRUFBRXBELGVBQWUsQ0FBQzJJLE9BQU8sQ0FBQztNQUNoQ2lCLGFBQWEsRUFBRTdKLGlCQUFpQixDQUFDNEksT0FBTztJQUMxQyxDQUFDLENBQUM7RUFDSjtFQUNBLE9BQU87SUFDTGhHLFdBQVc7SUFBRWtILE9BQU8sR0FBQXpILGFBQUEsR0FBRVQsSUFBSSxDQUFDa0ksT0FBTyxjQUFBekgsYUFBQSxjQUFBQSxhQUFBLEdBQUksRUFBRTtJQUFFc0IsTUFBTSxFQUFFakMsVUFBVSxDQUFDbUIsRUFBRTtJQUFFZSxJQUFJLEVBQUVqQyxPQUFPLENBQUNpQyxJQUFJO0lBQUU4QixNQUFNO0lBQzNGLElBQUlELFlBQVksR0FBRztNQUFFcEMsTUFBTSxFQUFFcEQsZUFBZSxDQUFDd0YsWUFBWTtJQUFFLENBQUMsR0FBR2lDLE9BQU8sQ0FBQ2hDLE1BQU0sS0FBSyxPQUFPLElBQUlBLE1BQU0sS0FBSyxPQUFPLEdBQUc7TUFBRXJDLE1BQU0sRUFBRXFFLE9BQU8sQ0FBQ0MsTUFBTSxDQUFDb0MsSUFBSSxDQUFDLEdBQUc7SUFBRSxDQUFDLEdBQUcsQ0FBQyxDQUFDLENBQUM7SUFDNUpyQyxPQUFPO0lBQUV6RCxVQUFVO0lBQUVDLEtBQUs7SUFBRThGLFNBQVMsRUFBRSxFQUFFO0lBQUU1RixLQUFLO0lBQUVELFVBQVU7SUFBRTJFLGVBQWU7SUFDN0UsSUFBSUQsY0FBYyxHQUFHO01BQUVHO0lBQWlCLENBQUMsR0FBRyxDQUFDLENBQUMsQ0FBQztJQUMvQ2lCLFNBQVMsRUFBRTFILE9BQU87SUFBRTJILE9BQU8sRUFBRSxJQUFJMUgsSUFBSSxDQUFDLENBQUMsQ0FBQ0MsV0FBVyxDQUFDLENBQUM7SUFBRTBILFFBQVEsRUFBRUMsSUFBSSxDQUFDQyxHQUFHLENBQUMsQ0FBQyxFQUFFLEVBQUEvSCxVQUFBLEdBQUNWLElBQUksQ0FBQ2UsR0FBRyxjQUFBTCxVQUFBLGNBQUFBLFVBQUEsR0FBSUUsSUFBSSxDQUFDRyxHQUFHLEVBQUUsQ0FBQyxHQUFHRCxLQUFLLENBQUM7SUFBRTRILFNBQVMsRUFBRSxDQUFDO0lBQzVILElBQUkzSSxPQUFPLENBQUM0SSxhQUFhLEdBQUc7TUFBRUEsYUFBYSxFQUFFNUksT0FBTyxDQUFDNEk7SUFBYyxDQUFDLEdBQUcsQ0FBQyxDQUFDO0VBQzNFLENBQUM7QUFDSCIsImlnbm9yZUxpc3QiOltdfQ==