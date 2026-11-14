import ts from 'typescript';
import { resolve } from 'node:path';
import { walkSteps, type Assertion, type Step } from '../domain/definitions.js';
import type { Action } from '../domain/execution.js';
import type { CandidateMode, RecordedAction, RecordedOperation } from '../domain/recording.js';
import type { ReplayProgramEntry } from './replay.js';
export { executeReplayProgram, type ReplayProgramEntry, type ReplayContext } from './replay.js';

export interface CompileCandidateOptions {
  caseId: string;
  operations: RecordedOperation[];
  steps: Step[];
  sourceStatus?: string;
}
export interface CompiledCandidate { source: string; mode: CandidateMode; operationCount: number; sourceStatus?: string; requiredSecrets: string[] }

function asAction(recorded: RecordedAction): { action?: Action; reason?: string; semantic?: boolean } {
  if (recorded.op === 'unsupported') return { reason: recorded.reason };
  if (recorded.op === 'observe' || recorded.op === 'handoff' || recorded.op === 'upload') {
    return { reason: `Recorded ${recorded.op} operation requires explicit AI execution` };
  }
  if (recorded.op === 'type') {
    const source = recorded.valueSource;
    if ('literal' in source) {
      if (typeof source.literal !== 'string') return { reason: 'Recorded input is not a string value' };
      const action: Action = { op: 'type', target: recorded.target, value: source.literal,
        ...(recorded.secret === undefined ? {} : { secret: recorded.secret }), ...(recorded.clear === undefined ? {} : { clear: recorded.clear }), ...(recorded.blur === undefined ? {} : { blur: recorded.blur }) };
      return { action };
    }
    const action: Action = { op: 'type', target: recorded.target, valueRef: source.ref,
      ...(source.secret ? { secret: true } : recorded.secret === undefined ? {} : { secret: recorded.secret }), ...(recorded.clear === undefined ? {} : { clear: recorded.clear }), ...(recorded.blur === undefined ? {} : { blur: recorded.blur }) };
    return { action };
  }
  if (recorded.op === 'assert' && recorded.assertion.kind === 'semantic') return { action: recorded as Action, semantic: true };
  return { action: recorded as Action };
}

function fallbackInstruction(operation: RecordedOperation, reason: string, sourceInstruction?: string): ReplayProgramEntry {
  if (operation.action.op === 'handoff' && operation.action.reason) reason = `${reason}: ${operation.action.reason}`;
  const operationName = operation.action.op === 'unsupported' ? operation.action.actionName : operation.action.op;
  const instruction = sourceInstruction ?? `Repeat the recorded ${operationName} operation for page ${operation.pageId}.`;
  return { type: 'ai', instruction: `${instruction}\nRecorded operation diagnostic: ${operationName} on page ${operation.pageId}: ${reason}`, reason };
}

function compileOperation(operation: RecordedOperation, requiredSecrets: Set<string>, sourceInstruction?: string): { entry?: ReplayProgramEntry; actionCount: number; hybrid: boolean } {
  const recorded = operation.action;
  const literalSecret = recorded.op === 'type' && recorded.secret && 'literal' in recorded.valueSource;
  const unmappedSecret = recorded.op === 'unsupported' && recorded.actionName === 'type'
    && recorded.reason === 'secret input has no safe variable reference';
  if ((literalSecret || unmappedSecret) && recorded.target
    && (operation.outcome as { status?: string } | null)?.status === 'passed') {
    const parameter = `recordedSecret${operation.seq}`;
    requiredSecrets.add(parameter);
    return { entry: { type: 'action', action: {
      op: 'type', target: recorded.target, valueRef: `inputs.${parameter}`, secret: true,
      ...(recorded.clear === undefined ? {} : { clear: recorded.clear }),
      ...(recorded.blur === undefined ? {} : { blur: recorded.blur }),
    } }, actionCount: 1, hybrid: false };
  }
  if (operation.replayable === false) return { entry: fallbackInstruction(operation, operation.reason ?? 'Operation is marked unreliable', sourceInstruction), actionCount: 0, hybrid: true };
  if (!operation.outcome || typeof operation.outcome !== 'object' || Array.isArray(operation.outcome) || operation.outcome.status !== 'passed') {
    return { actionCount: 0, hybrid: false };
  }
  const converted = asAction(operation.action);
  if (!converted.action) return { entry: fallbackInstruction(operation, converted.reason ?? 'Operation cannot be compiled reliably', sourceInstruction), actionCount: 0, hybrid: true };
  const knownOperations = new Set(['navigate', 'click', 'type', 'press', 'select', 'check', 'wait', 'assert']);
  if (!knownOperations.has(converted.action.op)) return { entry: fallbackInstruction(operation, `Unknown ${operation.action.op} operation cannot be replayed`, sourceInstruction), actionCount: 0, hybrid: true };
  return { entry: { type: 'action', action: converted.action }, actionCount: 1, hybrid: converted.semantic ?? false };
}

function assertJson(value: unknown): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) { value.forEach(assertJson); return; }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) { Object.values(value).forEach(assertJson); return; }
  throw new Error('Replay program must contain JSON data only');
}

export function typecheckGeneratedSource(source: string): void {
  const projectRoot = resolve(import.meta.dirname, '../..');
  const configPath = resolve(projectRoot, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(`Could not read TypeScript configuration: ${ts.flattenDiagnosticMessageText(config.error.messageText, '\n')}`);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, projectRoot, undefined, configPath);
  const virtualPath = resolve(projectRoot, '.autotest-candidate-typecheck.ts');
  const runtimePath = resolve(projectRoot, 'src/runtime.ts');
  const options: ts.CompilerOptions = {
    ...parsed.options,
    noEmit: true,
    baseUrl: projectRoot,
    paths: { ...parsed.options.paths, 'autotest/runtime': [runtimePath] },
  };
  const host = ts.createCompilerHost(options);
  const sourceFile = ts.createSourceFile(virtualPath, source, options.target ?? ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => resolve(fileName) === virtualPath
    ? sourceFile : originalGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
  host.fileExists = (fileName) => resolve(fileName) === virtualPath || originalFileExists(fileName);
  host.readFile = (fileName) => resolve(fileName) === virtualPath ? source : originalReadFile(fileName);
  const program = ts.createProgram([virtualPath], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) {
    const messages = diagnostics.map((diagnostic) => {
      const location = diagnostic.file && diagnostic.start !== undefined
        ? `${diagnostic.file.fileName}:${diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1}: ` : '';
      return `${location}${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;
    });
    throw new Error(`Generated candidate failed TypeScript typecheck:\n${messages.join('\n')}`);
  }
}

function stepAssertion(step: Step): Assertion | undefined {
  if (step.type !== 'assert') return undefined;
  const { type: _type, ...assertion } = step;
  return assertion as Assertion;
}

export function compileCandidate(input: CompileCandidateOptions): CompiledCandidate {
  const ordered = [...input.operations].sort((a, b) => a.seq - b.seq);
  const byStep = new Map<number, RecordedOperation[]>();
  for (const operation of ordered) byStep.set(operation.stepIndex, [...(byStep.get(operation.stepIndex) ?? []), operation]);
  const program: ReplayProgramEntry[] = [];
  let operationCount = 0;
  let hybrid = false;
  const requiredSecrets = new Set<string>();
  for (let index = 0; index < input.steps.length; index++) {
    const step = input.steps[index]!;
    const recorded = byStep.get(index) ?? [];
    if (step.type === 'foreach' || step.type === 'case') {
      program.push({ type: 'workflow', step });
      if (step.type === 'foreach') hybrid ||= [...walkSteps(step.steps)].some(item => item.type === 'ai' || (item.type === 'assert' && item.kind === 'semantic'));
      byStep.delete(index);
      continue;
    }
    if (step.type === 'script') program.push({ type: 'script', ref: { ref: step.ref, ...(step.args ? { args: step.args } : {}), ...(step.saveAs ? { saveAs: step.saveAs } : {}) } });
    else if (step.type === 'assert') {
      const assertion = stepAssertion(step)!;
      program.push({ type: 'action', action: { op: 'assert', assertion } });
      if (assertion.kind === 'semantic') hybrid = true;
    }
    let emittedRecorded = 0;
    for (const operation of recorded) {
      if (step.type === 'script' || (step.type === 'assert' && operation.action.op === 'assert')) continue;
      const compiled = compileOperation(operation, requiredSecrets, step.type === 'ai' ? step.instruction : undefined);
      if (compiled.entry) program.push(compiled.entry);
      operationCount += compiled.actionCount;
      emittedRecorded += Number(compiled.entry !== undefined);
      hybrid ||= compiled.hybrid;
    }
    if (step.type === 'ai' && (recorded.length === 0 || emittedRecorded === 0)) {
      program.push({ type: 'ai', instruction: step.instruction, reason: 'Original AI step has no successful recorded operations' });
      hybrid = true;
    }
    byStep.delete(index);
  }
  for (const remaining of byStep.values()) for (const operation of remaining) {
    const compiled = compileOperation(operation, requiredSecrets);
    if (compiled.entry) program.push(compiled.entry);
    operationCount += compiled.actionCount;
    hybrid ||= compiled.hybrid;
  }
  const data = JSON.stringify(program);
  const source = `import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';\nimport { executeReplayProgram } from 'autotest/runtime';\nconst program = ${data} as const satisfies readonly ReplayProgramEntry[];\nexport default async function replay(ctx: CaseContext) {\n  await executeReplayProgram(ctx, program);\n  return null;\n}\n`;
  assertJson(program);
  typecheckGeneratedSource(source);
  return { source, mode: hybrid ? 'hybrid' : 'script', operationCount, requiredSecrets: [...requiredSecrets], ...(input.sourceStatus ? { sourceStatus: input.sourceStatus } : {}) };
}
