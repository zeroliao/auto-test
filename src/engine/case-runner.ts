import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AssertionSchema, type Assertion, type CaseDefinition, type CaseStep, type Json, type ScriptRef, type Step, type WorkflowStep } from '../domain/definitions.js';
import type { AssertionResult, CaseResult, CaseContext, CleanupResult, ExecutionMode, ExecutionSummaryStep, Status, WorkflowResult } from '../domain/execution.js';
import { resolveVariables } from '../project/variables.js';
import { OperationRecorder } from '../reports/recording.js';
import { describeAction, failureSuggestion, localizeFailure, localizeStatus } from '../reports/summary.js';
import { runAssertion, runNaturalAgent, runStep, type StepRunnerDependencies } from './step-runner.js';

export interface CaseRunOptions { mode: ExecutionMode; sourceVersion?: string; logging?: { success: boolean; failure: boolean }; operationOnlyReplay?: boolean }
export interface CaseRunnerDependencies extends StepRunnerDependencies {
  context: CaseContext;
  groupBeforeEach?: ScriptRef[];
  runFixedScript?: (ref: string | ScriptRef, ctx: CaseContext, args?: Record<string, Json>) => Promise<Json>;
  runAgent?: (instruction: string, ctx: CaseContext, expected?: string) => Promise<Json>;
  assertSemantic?: (expected: string, ctx: CaseContext, screenshot?: boolean) => Promise<AssertionResult>;
  groupId?: string;
  executionId?: string;
  cleanupTimeoutMs?: number;
  caseTimeoutMs?: number;
  completionDelayMs?: number;
  now?: () => number;
  id?: () => string;
  runChild?(step: CaseStep, context: CaseContext): Promise<CaseResult>;
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function cancelled(error: unknown, signal: AbortSignal): boolean { return signal.aborted || (error instanceof Error && error.name === 'AbortError'); }

function redactJson(value: Json): Json {
  if (Array.isArray(value)) return value.map(redactJson);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /password|secret|token|credential/i.test(key) ? '[REDACTED]' : redactJson(item)]));
  return value;
}

export async function runCase(definition: CaseDefinition, options: CaseRunOptions, deps: CaseRunnerDependencies): Promise<CaseResult> {
  const started = new Date().toISOString();
  const start = (deps.now ?? Date.now)();
  const executionId = deps.executionId ?? deps.id?.() ?? randomUUID();
  const primaryController = new AbortController();
  const parentSignal = deps.context.signal;
  const relayAbort = () => primaryController.abort(parentSignal.reason);
  if (parentSignal.aborted) relayAbort(); else parentSignal.addEventListener('abort', relayAbort, { once: true });
  const ctx: CaseContext = { ...deps.context, executionId, signal: primaryController.signal };
  ctx.tools = ctx.scopedTools?.(ctx) ?? ctx.tools;
  const recorder = new OperationRecorder({ runId: ctx.runId, executionId, caseId: definition.id, mode: options.mode, secretRefs: ctx.secretRefs });
  const caseTimeoutMs = definition.timeoutMs ?? deps.caseTimeoutMs ?? 600_000;
  let remainingTimeoutMs = caseTimeoutMs;
  let timeoutStartedAt = Date.now();
  let timeout!: ReturnType<typeof setTimeout>;
  const scheduleTimeout = (): void => {
    timeoutStartedAt = Date.now();
    timeout = setTimeout(() => primaryController.abort(new Error('Case timeout exceeded')), remainingTimeoutMs);
  };
  const pauseTimeout = (): void => {
    clearTimeout(timeout);
    remainingTimeoutMs = Math.max(0, remainingTimeoutMs - (Date.now() - timeoutStartedAt));
  };
  scheduleTimeout();
  const handoff = ctx.handoff;
  ctx.handoff = async (reason) => {
    pauseTimeout();
    try { await handoff(reason); }
    finally { if (!primaryController.signal.aborted) scheduleTimeout(); }
  };
  const assertions: AssertionResult[] = [];
  const plans: Json[] = [];
  let modelCalls = 0;
  let usage = { inputTokens: 0 as number | null, outputTokens: 0 as number | null };
  const addUsage = (value: unknown): void => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const candidate = value as { inputTokens?: unknown; outputTokens?: unknown };
    if (typeof candidate.inputTokens === 'number' && typeof usage.inputTokens === 'number') usage.inputTokens += candidate.inputTokens;
    else if (candidate.inputTokens === null) usage.inputTokens = null;
    if (typeof candidate.outputTokens === 'number' && typeof usage.outputTokens === 'number') usage.outputTokens += candidate.outputTokens;
    else if (candidate.outputTokens === null) usage.outputTokens = null;
  };
  const collectAgentResult = (result: Json): void => {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return;
    if ('plan' in result) plans.push(result.plan);
    if ('usage' in result) addUsage(result.usage);
    if ('modelCalls' in result && typeof result.modelCalls === 'number') modelCalls += result.modelCalls;
    if ('assertions' in result && Array.isArray(result.assertions)) assertions.push(...(result.assertions as unknown as AssertionResult[]).map((item) => ({ ...item, evidence: redactJson(item.evidence) })));
  };
  const fixed = deps.runFixedScript;
  const trackedScriptContext = (target: CaseContext): CaseContext => ({
    ...target,
    ...(target.replay?.runAI ? { replay: {
      ...target.replay,
      runAI: async (instruction: string, scriptContext: CaseContext) => {
        // Agent results already aggregate assertions and their semantic usage.
        const result = await target.replay!.runAI!(instruction, { ...scriptContext, assert: target.assert });
        collectAgentResult(result);
        return result;
      },
    } } : {}),
    assert: async (assertion) => {
      const result = await target.assert(assertion);
      assertions.push({ ...result, evidence: redactJson(result.evidence) });
      if (result.evidence && typeof result.evidence === 'object' && !Array.isArray(result.evidence)) {
        if ('usage' in result.evidence) addUsage(result.evidence.usage);
        if ('modelCalls' in result.evidence && typeof result.evidence.modelCalls === 'number') modelCalls += result.evidence.modelCalls;
      }
      return result;
    },
  });
  let primaryError: unknown;
  let status: Status = 'pending';
  const stepDeps: StepRunnerDependencies = {
    ...deps,
    runFixedScript: fixed ? (ref, target, args) => fixed(ref, trackedScriptContext(target), args) : undefined,
  };

  const runScripts = async (refs: ScriptRef[], phase: string, target: CaseContext): Promise<void> => {
    for (const ref of refs) {
      if (!fixed) throw new Error(`${phase} phase failed for ${ref.ref}: fixed script runner is not configured`);
      try {
        await fixed(ref, trackedScriptContext(target));
        if (target.signal.aborted && phase !== 'cleanup') throw Object.assign(new Error('Case execution was cancelled'), { name: 'AbortError' });
      }
      catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        throw new Error(`${phase} phase failed for ${ref.ref}: ${message(error)}`, { cause: error });
      }
    }
  };

  const record = async (assertion: Assertion, stepIndex = 0): Promise<void> => {
    const { type: _stepType, ...pureAssertion } = assertion as Assertion & { type?: string };
    const checked = AssertionSchema.parse(resolveVariables(pureAssertion as Json, { ...ctx.groupVars, ...ctx.vars }, {}));
    const result = await runAssertion(checked, ctx, stepDeps);
    recorder.record(ctx, stepIndex, { op: 'assert', assertion: checked }, result as unknown as Json);
    if (result.evidence && typeof result.evidence === 'object' && !Array.isArray(result.evidence)) {
      if ('usage' in result.evidence) addUsage(result.evidence.usage);
      if ('modelCalls' in result.evidence && typeof result.evidence.modelCalls === 'number') modelCalls += result.evidence.modelCalls;
    }
    assertions.push({ ...result, evidence: redactJson(result.evidence) });
  };

  const iterations: WorkflowResult[] = [];
  let workflowStatus: Status = 'passed';
  let workflowReason: string | undefined;
  const statusPriority: Status[] = ['passed', 'skipped', 'pending', 'blocked', 'failed', 'error', 'cancelled'];
  const combine = (left: Status, right: Status) => statusPriority.indexOf(right) > statusPriority.indexOf(left) ? right : left;
  const executeMainSteps = async (): Promise<void> => {
    await runScripts(deps.groupBeforeEach ?? [], 'group beforeEach', ctx);
    await runScripts(definition.beforeEach, 'case beforeEach', ctx);
    if (definition.mode === 'natural') {
      const result = await runNaturalAgent(definition.description, recorder.wrapContext(ctx, 0), stepDeps);
      addUsage(result.usage);
      modelCalls += result.modelCalls;
      plans.push(result.plan);
      assertions.push(...result.assertions.map((item) => ({ ...item, evidence: redactJson(item.evidence) })));
      if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), { name: 'AbortError' });
      return;
    }
    for (const [stepIndex, step] of definition.steps.entries()) {
      if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), { name: 'AbortError' });
      if (step.type === 'foreach' || step.type === 'case') {
        if (!await executeWorkflow(step, ctx, String(stepIndex + 1))) break;
      } else if (step.type === 'assert') await record(step, stepIndex);
      else {
        const stepContext = recorder.wrapContext(ctx, stepIndex);
        const stepResult = await runStep(step, stepContext, stepDeps);
        if (stepResult && typeof stepResult === 'object' && !Array.isArray(stepResult)) {
          if ('plan' in stepResult) plans.push(stepResult.plan as Json);
          if ('usage' in stepResult) addUsage(stepResult.usage);
          if ('modelCalls' in stepResult && typeof stepResult.modelCalls === 'number') modelCalls += stepResult.modelCalls;
          if ('assertions' in stepResult && Array.isArray(stepResult.assertions)) assertions.push(...stepResult.assertions as unknown as AssertionResult[]);
        }
      }
      if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), { name: 'AbortError' });
    }
  };

  const runWorkflow = async (step: WorkflowStep, target: CaseContext, path: string, index?: number): Promise<Status> => {
    target.signal.throwIfAborted();
    if (step.type === 'case') {
      if (!deps.runChild) throw new Error('Referenced case runner is not configured');
      const child = await deps.runChild(step, target);
      iterations.push({ step: path, index, caseId: child.caseId, status: child.status, reason: child.reason, activeMs: child.activeMs, assertions: child.assertions });
      for (const item of child.iterations ?? []) iterations.push({ ...item, step: `${path}.${item.step}` });
      assertions.push(...child.assertions);
      addUsage(child.usage);
      modelCalls += child.modelCalls;
      return child.status;
    }

    const items = resolveVariables(step.items, { ...target.groupVars, ...target.vars }, {});
    if (!Array.isArray(items)) throw new Error(`步骤 ${path} 的 foreach 需要数组`);
    if (!items.length && !step.allowEmpty) throw new Error(`步骤 ${path} 的 foreach 数据为空`);
    let loopStatus: Status = 'passed';
    for (const [offset, item] of items.entries()) {
      target.signal.throwIfAborted();
      const iteration = offset + 1;
      const rowPath = `${path}[${iteration}]`;
      const values = { ...target.vars, [step.as]: item };
      const rowContext = { ...target, vars: values };
      rowContext.tools = target.scopedTools?.(rowContext) ?? target.tools;
      const rowStart = Date.now();
      let rowStatus: Status = 'passed';
      let reason: string | undefined;
      const assertionStart = assertions.length;
      try {
        for (const [offset, entry] of step.steps.entries()) {
          rowContext.signal.throwIfAborted();
          if (entry.type === 'foreach' || entry.type === 'case') {
            const nestedStart = iterations.length;
            const nested = await runWorkflow(entry, rowContext, `${rowPath}.${offset + 1}`, iteration);
            rowStatus = combine(rowStatus, nested);
            reason ??= iterations.slice(nestedStart).find(result => result.reason)?.reason;
            if (nested === 'cancelled' || (nested !== 'passed' && (entry.type === 'case' || entry.onError !== 'continue'))) break;
          } else if (entry.type === 'assert') {
            const { type: _type, ...raw } = entry;
            const assertion = AssertionSchema.parse(resolveVariables(raw, { ...rowContext.groupVars, ...values }, {}));
            const result = await runAssertion(assertion, rowContext, stepDeps);
            assertions.push(result);
            if (result.status !== 'passed') { rowStatus = result.status; break; }
          } else {
            const result = await runStep(entry, rowContext, stepDeps);
            collectAgentResult(result);
            const failed = assertions.slice(assertionStart).find(assertion => assertion.status !== 'passed');
            if (failed) { rowStatus = failed.status; break; }
          }
        }
      } catch (error) {
        rowStatus = cancelled(error, target.signal) ? 'cancelled' : 'error';
        reason = message(error);
      }
      const label = step.key && item && typeof item === 'object' && !Array.isArray(item) ? item[step.key] : undefined;
      iterations.push({ step: rowPath, index: iteration, ...(typeof label === 'string' || typeof label === 'number' ? { label: String(label) } : {}),
        status: rowStatus, reason, activeMs: Date.now() - rowStart, assertions: assertions.slice(assertionStart) });
      if (rowStatus !== 'passed') {
        loopStatus = combine(loopStatus, rowStatus);
        if (rowStatus === 'cancelled' || step.onError !== 'continue') break;
      }
    }
    return loopStatus;
  };
  const executeWorkflow = async (step: WorkflowStep, target: CaseContext, path: string): Promise<boolean> => {
    const start = iterations.length;
    const outcome = await runWorkflow(step, target, path);
    if (combine(workflowStatus, outcome) !== workflowStatus) {
      workflowStatus = outcome;
      workflowReason = iterations.slice(start).find(item => item.status === outcome && item.reason)?.reason;
    }
    return outcome === 'passed' || (outcome !== 'cancelled' && step.type === 'foreach' && step.onError === 'continue');
  };
  let replayWorkflowIndex = 0;
  ctx.replay = { ...ctx.replay, runWorkflow: (step, target) => executeWorkflow(step, target, String(++replayWorkflowIndex)) };

  let cleanup: CleanupResult = { status: 'passed', errors: [] };
  try {
    try {
      await executeMainSteps();
      if (ctx.signal.aborted) { status = 'cancelled'; primaryError = ctx.signal.reason; }
      else if (assertions.some((item) => item.status === 'failed')) status = combine('failed', workflowStatus);
      else if (assertions.some((item) => item.status === 'pending') || (assertions.length === 0 && definition.mode !== 'natural' && !options.operationOnlyReplay)) status = combine('pending', workflowStatus);
      else status = workflowStatus;
    } catch (error) {
      primaryError = error;
      status = cancelled(error, ctx.signal) ? 'cancelled' : (assertions.some((item) => item.status === 'failed') ? 'failed' : 'error');
    }
  } finally {
    clearTimeout(timeout);
    parentSignal.removeEventListener('abort', relayAbort);
    const cleanupController = new AbortController();
    let expireCleanup!: () => void;
    const cleanupDeadline = new Promise<void>((resolve) => { expireCleanup = resolve; });
    const cleanupTimer = setTimeout(() => { cleanupController.abort(new Error('Cleanup deadline exceeded')); expireCleanup(); }, deps.cleanupTimeoutMs ?? 60_000);
    const cleanupCtx: CaseContext = { ...ctx, signal: cleanupController.signal };
    cleanupCtx.tools = ctx.scopedTools?.(cleanupCtx) ?? ctx.tools;
    const errors: string[] = [];
    const cleanupWork = (async () => {
      for (const ref of definition.cleanup) {
        if (cleanupCtx.signal.aborted) break;
        try {
          if (!fixed) throw new Error('fixed script runner is not configured');
          await fixed(ref, cleanupCtx);
        } catch (error) { errors.push(message(error)); }
        if (cleanupCtx.signal.aborted) break;
      }
    })();
    try {
      await Promise.race([cleanupWork, cleanupDeadline]);
      if (cleanupController.signal.aborted) errors.push('Cleanup deadline exceeded');
    } finally { clearTimeout(cleanupTimer); }
    if (errors.length) cleanup = { status: 'error', errors: errors.map(localizeFailure) };
  }
  if (status === 'passed' && cleanup.status === 'passed' && deps.completionDelayMs) {
    try { await delay(deps.completionDelayMs, undefined, { signal: parentSignal }); }
    catch (error) {
      if (!parentSignal.aborted) throw error;
      status = 'cancelled';
      primaryError = parentSignal.reason;
    }
  }
  if (cleanup.status === 'error' && status === 'passed') status = 'error';
  if (primaryError && status !== 'failed' && status !== 'cancelled') status = 'error';
  if (assertions.some((item) => item.status === 'pending') && status === 'passed') status = 'pending';
  const logging = definition.logging ?? options.logging ?? { success: false, failure: true };
  const includeSummary = status === 'passed' ? logging.success : logging.failure;
  const operationRecord = recorder.snapshot(status);
  const executionSummary: ExecutionSummaryStep[] = operationRecord.operations.map((operation, index) => ({
    seq: index + 1,
    purpose: describeAction(operation.action),
    result: operation.replayable === false ? '已完成（不可安全回放）' : localizeStatus('passed'),
  }));
  if (status !== 'passed') {
    const failedAssertion = assertions.some((item) => item.status === 'failed');
    const pendingAssertion = assertions.some((item) => item.status === 'pending');
    const cleanupFailed = cleanup.status === 'error';
    const failure = primaryError ?? cleanup.errors[0] ?? workflowReason ?? (failedAssertion ? 'Case assertion failed' : pendingAssertion ? 'Case assertion pending' : 'Case did not complete with passing evidence');
    const visionCheck = /model does not support vision screenshots/i.test(message(failure));
    executionSummary.push({
      seq: executionSummary.length + 1,
      purpose: visionCheck ? '模型请求截图观察' : failedAssertion || pendingAssertion ? '验证用例断言' : cleanupFailed ? '清理运行资源' : '完成用例',
      result: localizeStatus(status),
      reason: localizeFailure(failure),
      fixSuggestion: failureSuggestion(failure),
    });
  }
  return {
    executionId, groupId: deps.groupId ?? '', caseId: definition.id, mode: options.mode, status,
    ...(primaryError ? { reason: localizeFailure(primaryError) } : cleanup.status === 'error' && status === 'error' ? { reason: cleanup.errors.join('；') } : workflowReason ? { reason: workflowReason } : {}),
    cleanup, assertions, plans, artifacts: [], usage, modelCalls, operationRecord,
    ...(iterations.length ? { iterations } : {}),
    ...(includeSummary ? { executionSummary } : {}),
    startedAt: started, endedAt: new Date().toISOString(), activeMs: Math.max(0, (deps.now ?? Date.now)() - start), handoffMs: 0,
    ...(options.sourceVersion ? { sourceVersion: options.sourceVersion } : {}),
  };
}
