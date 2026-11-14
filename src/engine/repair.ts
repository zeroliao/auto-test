import { randomUUID } from 'node:crypto';
import type { CaseDefinition, Json, RepairPolicy } from '../domain/definitions.js';
import type { CaseResult } from '../domain/execution.js';
import type { CandidateVersion } from '../domain/recording.js';

export interface RepairDiagnosis { diagnosis: Json; candidate?: CandidateVersion }
export interface RepairDependencies<Context = unknown> {
  caseAllowsSideEffects: boolean;
  signal: AbortSignal;
  currentContext?: Context;
  diagnose(original: Readonly<CaseResult>, previous?: Readonly<CaseResult>): Promise<RepairDiagnosis>;
  createFreshContext(signal: AbortSignal): Promise<Context>;
  executeAttempt(context: Context, attemptNumber: number, diagnosis: Json, candidate?: CandidateVersion): Promise<CaseResult>;
  closeFreshContext?(context: Context): Promise<void>;
}
export interface RepairResult { diagnosis: Json; attempt?: CaseResult; candidate?: CandidateVersion; reason?: string }

function cancelledResult(): RepairResult { return { diagnosis: null }; }
function errorDiagnosis(error: unknown): Json { return { error: error instanceof Error ? error.message : String(error) }; }
function cancelledAttempt(original: Readonly<CaseResult>): CaseResult {
  const now = new Date().toISOString();
  return {
    executionId: randomUUID(), parentExecutionId: original.executionId, groupId: original.groupId, caseId: original.caseId,
    mode: 'model', status: 'cancelled', reason: 'Repair cancelled', cleanup: { status: 'passed', errors: [] },
    assertions: [], artifacts: [], usage: { inputTokens: null, outputTokens: null }, modelCalls: 0,
    startedAt: now, endedAt: now, activeMs: 0, handoffMs: 0,
  };
}

export async function diagnoseAndRepair<Context>(
  original: Readonly<CaseResult>,
  policy: RepairPolicy,
  deps: RepairDependencies<Context>,
): Promise<RepairResult> {
  if (deps.signal.aborted) return cancelledResult();
  if (original.parentExecutionId) return { diagnosis: null, reason: 'repair_not_recursive' };
  if (original.status === 'passed' || !policy.enabled) return { diagnosis: null };
  let diagnosis: Json;
  let candidate: CandidateVersion | undefined;
  let attempt: CaseResult | undefined;
  try {
    const result = await deps.diagnose(structuredClone(original));
    diagnosis = result.diagnosis;
    candidate = result.candidate ? { ...result.candidate, sourceExecutionId: original.executionId } : undefined;
  } catch (error) {
    return { diagnosis: errorDiagnosis(error) };
  }

  const canExecuteAgain = policy.enabled && policy.allowSideEffects && deps.caseAllowsSideEffects;
  if (!canExecuteAgain) return { diagnosis, ...(candidate ? { candidate } : {}) };
  const limit = Math.max(0, Math.floor(policy.maxAttempts));
  let attemptsStarted = 0;
  const contexts = new Set<Context>();
  const executionIds = new Set([original.executionId]);
  for (let attemptNumber = 1; attemptNumber <= limit; attemptNumber++) {
    if (deps.signal.aborted) break;
    try {
      const context = await deps.createFreshContext(deps.signal);
      if (context === deps.currentContext || contexts.has(context)) throw new Error('Repair attempts require a fresh execution context');
      contexts.add(context);
      let result: CaseResult;
      try {
        if (deps.signal.aborted) break;
        attemptsStarted++;
        result = await deps.executeAttempt(context, attemptNumber, diagnosis, candidate);
      }
      finally { await deps.closeFreshContext?.(context); }
      if (!result.executionId || executionIds.has(result.executionId)) throw new Error('Repair attempts require a new execution ID');
      executionIds.add(result.executionId);
      attempt = { ...result, parentExecutionId: original.executionId };
      if (candidate) candidate = { ...candidate, repairExecutionId: attempt.executionId };
      if (attempt.status === 'passed') break;
      if (attemptNumber < limit && !deps.signal.aborted) {
        const next = await deps.diagnose(structuredClone(original), structuredClone(attempt));
        diagnosis = next.diagnosis;
        candidate = next.candidate ? { ...next.candidate, sourceExecutionId: original.executionId, ...(attempt ? { repairExecutionId: attempt.executionId } : {}) } : candidate;
      }
    } catch (error) {
      if (deps.signal.aborted) {
        attempt = cancelledAttempt(original);
        if (candidate) candidate = { ...candidate, repairExecutionId: attempt.executionId };
        break;
      }
      diagnosis = errorDiagnosis(error);
      break;
    }
  }
  return { diagnosis, ...(attempt ? { attempt } : {}), ...(candidate ? { candidate } : {}), ...(!deps.signal.aborted && attemptsStarted === limit && attempt?.status !== 'passed' ? { reason: 'repair_attempt_limit_reached' } : {}) };
}

export function repairPolicyFor(group: { repair: RepairPolicy }, project: { repair: RepairPolicy }): RepairPolicy {
  return { ...group.repair, enabled: group.repair.enabled && project.repair.enabled, maxAttempts: Math.min(group.repair.maxAttempts, project.repair.maxAttempts), allowSideEffects: group.repair.allowSideEffects && project.repair.allowSideEffects };
}

export function caseRepairAllowed(definition: CaseDefinition): boolean { return definition.allowReplaySideEffects; }
