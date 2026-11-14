export type { Action, AssertionResult, CaseContext, ExecutionMode, RuntimeEvent } from './domain/execution.js';
export type { Assertion, Json, ScriptRef, Step, Target } from './domain/definitions.js';
export { resolveVariables } from './project/variables.js';
export { executeReplayProgram, type ReplayProgramEntry } from './scripts/replay.js';
