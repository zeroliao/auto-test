import type { Assertion, Json } from './definitions.js';
import type { Action, ExecutionMode } from './execution.js';

export type CandidateMode = 'script' | 'hybrid';
export type ValueSource = { literal: Json } | { ref: string; secret: boolean };
export type RecordedAction = Exclude<Action, { op: 'type' }> |
  (Omit<Extract<Action, { op: 'type' }>, 'value' | 'valueRef'> & { valueSource: ValueSource }) |
  { op: 'unsupported'; actionName: string; reason: string; target?: Extract<Action, { op: 'type' }>['target']; clear?: boolean; blur?: boolean };
export interface RecordedOperation {
  seq: number;
  executionId: string;
  stepIndex: number;
  pageId: string;
  action: RecordedAction;
  outcome: Json;
  at: string;
  replayable?: boolean;
  reason?: string;
}
export interface OperationRecord {
  runId: string;
  executionId: string;
  caseId: string;
  mode: ExecutionMode;
  operations: RecordedOperation[];
  assertions: Assertion[];
  sourceStatus?: string;
}
export interface CandidateVersion {
  caseId: string;
  version: string;
  fingerprint: string;
  sourceRunId: string;
  mode: CandidateMode;
  sourcePath: string;
  dependencies: string[];
  createdAt: string;
  validationRunId?: string;
  requiredSecrets?: string[];
  sourceExecutionId?: string;
  repairExecutionId?: string;
}
