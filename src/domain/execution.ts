import type { BrowserContext, Page } from 'playwright';
import type { Assertion, Json, ProjectDefinition, RunBindings, ScriptRef, Step, Target, WorkflowStep } from './definitions.js';
import type { OperationRecord } from './recording.js';
import type { CandidateVersion } from './recording.js';

export type Status = 'passed' | 'failed' | 'error' | 'blocked' | 'skipped' | 'pending' | 'cancelled';
export type ExecutionMode = 'model' | 'replay' | 'validate';

export interface CaseContext {
  context: BrowserContext;
  page: Page;
  runId: string;
  executionId: string;
  pageId: string;
  vars: Record<string, Json>;
  groupVars: Readonly<Record<string, Json>>;
  secretRefs?: readonly string[];
  sensitiveSession?: boolean;
  isSensitive?(): boolean;
  redact?<T>(value: T): T;
  scopedTools?(target: CaseContext): CaseContext['tools'];
  resolveSecret?(ref: string): string | undefined;
  signal: AbortSignal;
  tools: { execute(action: Action, options?: { waitForTarget?: boolean }): Promise<Json> };
  assert(assertion: Assertion): Promise<AssertionResult>;
  handoff(reason: string): Promise<void>;
  emit(event: RuntimeEvent): void;
  replay?: {
    skipAssertions?: boolean;
    runScript?(ref: ScriptRef, ctx: CaseContext): Promise<Json>;
    runAI?(instruction: string, ctx: CaseContext): Promise<Json>;
    runWorkflow?(step: WorkflowStep, ctx: CaseContext): Promise<boolean>;
  };
}

export type InputValue = { value: string; valueRef?: never } | { valueRef: string; value?: never };
export type Action =
  | { op: 'navigate'; url: string }
  | { op: 'click'; target: Target }
  | ({ op: 'type'; target: Target; secret?: boolean; clear?: boolean; blur?: boolean } & InputValue)
  | { op: 'press'; target: Target; key: string }
  | { op: 'select'; target: Target; values: string[] }
  | { op: 'check'; target: Target; checked: boolean }
  | { op: 'upload'; target: Target; files: string[] }
  | { op: 'wait'; target: Target; state: 'visible' | 'hidden' | 'attached' | 'detached' }
  | { op: 'assert'; assertion: Assertion }
  | { op: 'observe'; screenshot?: boolean }
  | { op: 'handoff'; reason: string };

export interface Usage { inputTokens: number | null; outputTokens: number | null }
export interface AssertionResult { status: 'passed' | 'failed' | 'pending'; evidence: Json }
export interface CleanupResult { status: 'passed' | 'error'; errors: string[] }
export interface ExecutionSummaryStep { seq: number; purpose: string; result: string; reason?: string; fixSuggestion?: string }
export interface CaseResult {
  executionId: string; groupId: string; caseId: string; mode: ExecutionMode;
  status: Status; reason?: string; cleanup: CleanupResult;
  assertions: AssertionResult[]; plans?: Json[]; artifacts: string[]; usage: Usage;
  operationRecord?: OperationRecord;
  executionSummary?: ExecutionSummaryStep[];
  modelCalls: number; startedAt: string; endedAt: string;
  activeMs: number; handoffMs: number;
  sourceVersion?: string; parentExecutionId?: string;
  iterations?: WorkflowResult[];
  rowIndex?: number;
}
export interface WorkflowResult {
  step: string;
  index?: number;
  label?: string;
  caseId?: string;
  status: Status;
  reason?: string;
  activeMs?: number;
  assertions?: AssertionResult[];
}
export interface GroupIssue { groupId: string; phase: 'setup' | 'teardown'; message: string }
export interface RepairRecord {
  originalExecutionId: string;
  groupId: string;
  caseId: string;
  diagnosis: Json;
  reason?: string;
  attempt?: CaseResult;
  candidate?: CandidateVersion;
}
export interface RunResult { runId: string; validation?: { caseId: string; version: string; groupId?: string; profile?: string }; cases: CaseResult[]; repairs?: RepairRecord[]; errors: string[]; groupIssues: GroupIssue[] }
export interface RunRequest extends RunBindings {
  rows?: Record<string, Record<string, Json>[]>;
  rowVariables?: Record<string, Record<string, string>[]>;
  groupIds?: string[]; caseIds?: string[]; standalone?: boolean;
  mode?: 'auto' | 'model' | 'replay'; headed?: boolean;
}
export interface RuntimeEvent { seq: number; runId: string; executionId?: string; at: string; type: string; data: Json }
export type ScriptStep = Extract<Step, { type: 'script' }> & ScriptRef;
