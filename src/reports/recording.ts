import { TargetSchema, type Assertion, type Json } from '../domain/definitions.js';
import type { Action, CaseContext, ExecutionMode } from '../domain/execution.js';
import type { OperationRecord, RecordedAction, RecordedOperation, ValueSource } from '../domain/recording.js';

export interface OperationRecorderOptions {
  runId: string;
  executionId: string;
  caseId: string;
  mode: ExecutionMode;
  now?: () => string;
  secrets?: readonly string[];
  secretRefs?: readonly string[];
  sourceForValue?: (value: string, context: CaseContext) => ValueSource | undefined;
}

function recordStatus(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const status = (value as Record<string, unknown>).status;
  return typeof status === 'string' ? status : undefined;
}

function isSecretKey(key: string): boolean { return /password|secret|token|credential/i.test(key); }

function safeOutcome(value: Json, secrets: readonly string[], redactAllStrings: boolean): Json {
  if (redactAllStrings) return { status: recordStatus(value) ?? 'passed' };
  if (Array.isArray(value)) return value.map((item) => safeOutcome(item, secrets, false));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    isSecretKey(key) ? '[REDACTED]' : safeOutcome(item, secrets, false)]));
  if (typeof value === 'string') return secrets.reduce((text, secret) => secret ? text.split(secret).join('[REDACTED]') : text, value);
  return value;
}

function matchingRef(value: string, context: CaseContext, secretRefs: readonly string[]): ValueSource | undefined {
  const matches: string[] = [];
  const visit = (entry: Json, prefix: string): void => {
    if (typeof entry === 'string' && entry === value) matches.push(prefix);
    else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const [key, child] of Object.entries(entry)) visit(child, `${prefix}.${key}`);
    }
  };
  for (const [key, entry] of Object.entries(context.vars)) visit(entry, key);
  if (matches.length !== 1) return undefined;
  const ref = matches[0]!;
  const secret = secretRefs.includes(ref) || isSecretKey(ref.split('.').at(-1) ?? '');
  return { ref, secret };
}

function secretValues(context: CaseContext, supplied: readonly string[]): string[] {
  const values = new Set(supplied.filter(Boolean));
  const visit = (value: Json, secretParent: boolean): void => {
    if (typeof value === 'string') { if (secretParent && value) values.add(value); return; }
    if (Array.isArray(value)) { for (const item of value) visit(item, secretParent); return; }
    if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) visit(item, secretParent || isSecretKey(key));
  };
  for (const [key, value] of Object.entries(context.vars)) visit(value, isSecretKey(key));
  return [...values];
}

export class OperationRecorder {
  private readonly operations: RecordedOperation[] = [];
  private readonly assertions: Assertion[] = [];
  private sequence = 0;

  constructor(private readonly options: OperationRecorderOptions) {}

  record(context: CaseContext, stepIndex: number, action: Action, outcome: Json): RecordedOperation | undefined {
    if (context.executionId !== this.options.executionId) throw new Error('Operation execution does not match recorder execution');
    const status = recordStatus(outcome);
    if (status !== 'passed') return undefined;
    if ('target' in action && outcome && typeof outcome === 'object' && !Array.isArray(outcome) && outcome.resolvedTarget) {
      const { resolvedTarget, ...result } = outcome;
      outcome = result;
      const candidate = TargetSchema.safeParse(resolvedTarget);
      const serialized = JSON.stringify(resolvedTarget);
      if (candidate.success && !serialized.includes('[REDACTED]')
        && !secretValues(context, this.options.secrets ?? []).some(secret => serialized.includes(secret))
        && JSON.stringify(context.redact?.(resolvedTarget) ?? resolvedTarget) === serialized) {
        action = { ...action, target: candidate.data };
      }
    }
    const { recordedAction, replayable, reason, redactOutcome } = this.toRecordedAction(action, context);
    const operation: RecordedOperation = {
      seq: ++this.sequence,
      executionId: context.executionId,
      stepIndex,
      pageId: context.pageId,
      action: recordedAction,
      outcome: safeOutcome(outcome, secretValues(context, this.options.secrets ?? []), redactOutcome),
      at: (this.options.now ?? (() => new Date().toISOString()))(),
      ...(replayable === undefined ? {} : { replayable }),
      ...(reason ? { reason } : {}),
    };
    this.operations.push(operation);
    if (recordedAction.op === 'assert') this.assertions.push(recordedAction.assertion);
    return operation;
  }

  wrapContext(context: CaseContext, stepIndex: number): CaseContext {
    if (context.executionId !== this.options.executionId) throw new Error('Operation execution does not match recorder execution');
    const tools = context.tools;
    return {
      ...context,
      tools: { execute: async (action, options) => {
        const outcome = await tools.execute(action, options);
        const detected = action.op === 'type' && outcome && typeof outcome === 'object' && !Array.isArray(outcome) && outcome.sensitiveInput === true;
        this.record(context, stepIndex, detected ? { ...action, secret: true } : action, outcome);
        return outcome;
      } },
      assert: async (assertion) => {
        const outcome = await context.assert(assertion);
        this.record(context, stepIndex, { op: 'assert', assertion }, outcome as unknown as Json);
        return outcome;
      },
    };
  }

  snapshot(sourceStatus?: string): OperationRecord {
    return { runId: this.options.runId, executionId: this.options.executionId, caseId: this.options.caseId,
      mode: this.options.mode, operations: structuredClone(this.operations), assertions: structuredClone(this.assertions),
      ...(sourceStatus ? { sourceStatus } : {}) };
  }

  private toRecordedAction(action: Action, context: CaseContext): { recordedAction: RecordedAction; replayable?: boolean; reason?: string; redactOutcome: boolean } {
    if (action.op !== 'type') {
      if (action.op === 'observe') return { recordedAction: { op: 'unsupported', actionName: 'observe', reason: 'Observation evidence is not stored in operation records' }, replayable: false, reason: 'Observation evidence is not stored in operation records', redactOutcome: true };
      const raw = JSON.stringify(action);
      const secrets = secretValues(context, this.options.secrets ?? []);
      if (secrets.some((secret) => raw.includes(secret)) || JSON.stringify(context.redact?.(action) ?? action) !== raw) return { recordedAction: { op: 'unsupported', actionName: action.op, reason: 'Action contains sensitive data without a safe reference' }, replayable: false, reason: 'Action contains sensitive data without a safe reference', redactOutcome: true };
      return { recordedAction: structuredClone(action), redactOutcome: action.op === 'assert' && action.assertion.kind === 'value' };
    }
    if (action.valueRef !== undefined) {
      const secret = action.secret === true || context.secretRefs?.includes(action.valueRef) || (this.options.secretRefs ?? []).includes(action.valueRef) || isSecretKey(action.valueRef.split('.').at(-1) ?? '');
      return { recordedAction: { op: 'type', target: structuredClone(action.target), ...(secret ? { secret: true } : {}), ...(action.clear === undefined ? {} : { clear: action.clear }), ...(action.blur === undefined ? {} : { blur: action.blur }), valueSource: { ref: action.valueRef, secret: !!secret } }, redactOutcome: true };
    }
    const value = action.value ?? '';
    const source = this.options.sourceForValue?.(value, context) ?? matchingRef(value, context, this.options.secretRefs ?? []);
    if (source && (!action.secret || ('ref' in source && source.secret))) {
      return { recordedAction: { op: 'type', target: structuredClone(action.target), ...(action.secret === undefined ? {} : { secret: action.secret }), ...(action.clear === undefined ? {} : { clear: action.clear }), ...(action.blur === undefined ? {} : { blur: action.blur }), valueSource: source }, redactOutcome: 'ref' in source || action.secret === true };
    }
    if (action.secret) return { recordedAction: { op: 'unsupported', actionName: 'type', target: structuredClone(action.target), reason: 'secret input has no safe variable reference', ...(action.clear === undefined ? {} : { clear: action.clear }), ...(action.blur === undefined ? {} : { blur: action.blur }) }, replayable: false, reason: 'secret input has no safe variable reference', redactOutcome: true };
    return { recordedAction: { op: 'type', target: structuredClone(action.target), ...(action.clear === undefined ? {} : { clear: action.clear }), ...(action.blur === undefined ? {} : { blur: action.blur }), valueSource: { literal: value } }, redactOutcome: false };
  }
}
