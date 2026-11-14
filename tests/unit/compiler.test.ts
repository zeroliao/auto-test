import { describe, expect, it } from 'vitest';
import type { RecordedOperation } from '../../src/domain/recording.js';
import { compileCandidate, typecheckGeneratedSource } from '../../src/scripts/compiler.js';
import { OperationRecorder } from '../../src/reports/recording.js';
import { executeReplayProgram, type ReplayContext } from '../../src/scripts/compiler.js';
import type { CaseContext } from '../../src/domain/execution.js';

const target = { element: { by: 'label' as const, value: 'Controlled' } };
function operation(action: RecordedOperation['action'], stepIndex = 0, seq = 1): RecordedOperation {
  return { seq, executionId: 'execution-1', stepIndex, pageId: 'page-1', action, outcome: { status: 'passed' }, at: '2026-11-13T00:00:00.000Z' };
}

describe('candidate compiler', () => {
  it('emits adversarial input only as JSON data, never executable source', () => {
    const value = `quote' slash\\ newline\n; globalThis.pwned = true;`;
    const compiled = compileCandidate({ caseId: 'c', operations: [operation({ op: 'type', target, valueSource: { literal: value } })], steps: [] });
    expect(compiled.mode).toBe('script');
    expect(compiled.operationCount).toBe(1);
    expect(compiled.source).toContain(JSON.stringify(value));
    expect(compiled.source).not.toContain(`value: '${value}'`);
    expect(compiled.source).toContain('executeReplayProgram');
  });

  it('keeps secret input as a variable reference in replay data', () => {
    const compiled = compileCandidate({ caseId: 'c', operations: [operation({ op: 'type', target, secret: true, valueSource: { ref: 'password', secret: true } })], steps: [] });
    expect(compiled.source).toContain('"valueRef":"password"');
    expect(compiled.source).toContain('"secret":true');
    expect(compiled.source).not.toContain('"literal"');
  });

  it('compiles recorded secret input without a value into a required binding', () => {
    const compiled = compileCandidate({ caseId: 'c', steps: [], operations: [{
      ...operation({ op: 'unsupported', actionName: 'type', target, reason: 'secret input has no safe variable reference' }),
      replayable: false, reason: 'secret input has no safe variable reference',
    }] });
    expect(compiled.mode).toBe('script');
    expect(compiled.requiredSecrets).toEqual(['recordedSecret1']);
    expect(compiled.source).toContain('"valueRef":"inputs.recordedSecret1"');
    expect(compiled.source).not.toContain('"type":"ai"');
  });

  it('preserves fixed script refs and explicit fallback steps as hybrid replay data', () => {
    const compiled = compileCandidate({ caseId: 'c', operations: [operation({ op: 'handoff', reason: 'needs a person' }, 1)], steps: [
      { type: 'script', ref: 'scripts/fixed/login.ts', args: { user: '${customer.user}' }, saveAs: 'session' },
      { type: 'ai', instruction: 'Choose a date from the live business calendar' },
      { type: 'assert', kind: 'semantic', expected: 'The booking is confirmed' },
    ] });
    expect(compiled.mode).toBe('hybrid');
    expect(compiled.source).toContain('scripts/fixed/login.ts');
    expect(compiled.source).toContain('"saveAs":"session"');
    expect(compiled.source).toContain('"kind":"semantic"');
    expect(compiled.source).toContain('needs a person');
    expect(compiled.source).toContain('Choose a date from the live business calendar');
  });

  it('does not replay failed attempts and keeps unsupported or unreliable operations explicit', () => {
    const failed = { ...operation({ op: 'click', target }), outcome: { status: 'error', uncertain: true } };
    const unreliable = { ...operation({ op: 'click', target }, 1, 2), replayable: false, reason: 'temporary element ID has no mapping' };
    const unknown = operation({ op: 'future-operation', payload: 'external business data' } as never, 2, 3);
    const compiled = compileCandidate({ caseId: 'c', operations: [failed, unreliable, unknown], steps: [], sourceStatus: 'failed' });
    expect(compiled.operationCount).toBe(0);
    expect(compiled.mode).toBe('hybrid');
    expect(compiled.sourceStatus).toBe('failed');
    expect(compiled.source).toContain('temporary element ID has no mapping');
    expect(compiled.source).toContain('future-operation');
    expect(compiled.source).not.toContain('"type":"action"');
  });

  it('marks semantic assertion replay as hybrid and delegates to the assertion boundary', async () => {
    const compiled = compileCandidate({ caseId: 'c', operations: [operation({ op: 'assert', assertion: { kind: 'semantic', expected: 'Saved' } })], steps: [] });
    expect(compiled.mode).toBe('hybrid');
    const ctx = { signal: new AbortController().signal, assert: async () => ({ status: 'pending', evidence: { reason: 'No provider' } }) } as unknown as CaseContext;
    await expect(executeReplayProgram(ctx, [{ type: 'action', action: { op: 'assert', assertion: { kind: 'semantic', expected: 'Saved' } } }])).rejects.toThrow(/pending/);
  });

  it('fails closed without an explicit AI runner and stops after the first failed action', async () => {
    const ctx = { signal: new AbortController().signal, tools: { execute: async () => ({ status: 'error', error: 'uncertain click' }) } } as unknown as ReplayContext;
    await expect(executeReplayProgram(ctx, [{ type: 'ai', instruction: 'Needs a model', reason: 'No mapping' }])).rejects.toThrow(/AI.*not configured/);
    await expect(executeReplayProgram(ctx, [{ type: 'action', action: { op: 'click', target } }, { type: 'ai', instruction: 'must not run', reason: 'test' }])).rejects.toThrow(/uncertain click/);
  });

  it('emits each explicit recorded assertion only once, including semantic assertions', () => {
    const assertions = [
      { kind: 'text' as const, text: 'Saved', state: 'visible' as const },
      { kind: 'semantic' as const, expected: 'The booking is complete' },
    ];
    const steps = assertions.map((assertion) => ({ type: 'assert' as const, ...assertion }));
    const operations = assertions.map((assertion, index) => operation({ op: 'assert', assertion }, index, index + 1));
    const compiled = compileCandidate({ caseId: 'c', operations, steps });
    expect(compiled.source.match(/"text":"Saved"/g)).toHaveLength(1);
    expect(compiled.source.match(/"expected":"The booking is complete"/g)).toHaveLength(1);
  });

  it('semantically typechecks generated source against the runtime exports', () => {
    const compiled = compileCandidate({ caseId: 'c', operations: [operation({ op: 'click', target })], steps: [] });
    expect(() => typecheckGeneratedSource(compiled.source)).not.toThrow();
    expect(() => typecheckGeneratedSource(compiled.source.replace('readonly ReplayProgramEntry[]', 'readonly { type: "impossible" }[]'))).toThrow(/type|impossible/);
  });
});

describe('operation recording', () => {
  it('records only successful owned actions and removes resolved secret and dynamic results', async () => {
    const recorder = new OperationRecorder({ runId: 'r', executionId: 'e', caseId: 'c', mode: 'model', secrets: ['private-value'], secretRefs: ['password'] });
    const ctx = { executionId: 'e', pageId: 'p', vars: { password: 'private-value' }, tools: { execute: async () => ({ status: 'passed', value: 'private-value' }) }, assert: async () => ({ status: 'passed', evidence: { expected: 'private-value' } }) } as unknown as CaseContext;
    const recorded = recorder.wrapContext(ctx, 2);
    await recorded.tools.execute({ op: 'type', target, valueRef: 'password', secret: true });
    await recorded.tools.execute({ op: 'type', target, value: 'private-value', secret: true });
    recorder.record(ctx, 2, { op: 'click', target }, { status: 'error', uncertain: true });
    const data = recorder.snapshot('passed');
    expect(data.operations).toHaveLength(2);
    expect(data.operations[0]).toMatchObject({ seq: 1, executionId: 'e', stepIndex: 2, pageId: 'p', action: { valueSource: { ref: 'password', secret: true } } });
    expect(data.operations[1].action).toMatchObject({ valueSource: { ref: 'password', secret: true } });
    expect(JSON.stringify(data)).not.toContain('private-value');
    expect(data.operations[0].outcome).not.toHaveProperty('value');
  });

  it('turns unmapped secrets into a required parameter and rejects mismatched execution ownership', () => {
    const recorder = new OperationRecorder({ runId: 'r', executionId: 'e', caseId: 'c', mode: 'model' });
    const ctx = { executionId: 'e', pageId: 'p', vars: {} } as CaseContext;
    recorder.record(ctx, 0, { op: 'type', target, value: 'unmapped-private', secret: true }, { status: 'passed', value: 'unmapped-private' });
    const data = recorder.snapshot('passed');
    expect(data.operations[0].action.op).toBe('unsupported');
    expect(JSON.stringify(data)).not.toContain('unmapped-private');
    expect(compileCandidate({ caseId: 'c', operations: data.operations, steps: [] }).mode).toBe('script');
    expect(() => recorder.record({ ...ctx, executionId: 'other' }, 0, { op: 'click', target }, { status: 'passed' })).toThrow(/execution/);
  });

  it('omits resolved input from outcomes when a non-secret nested ref is inferred', () => {
    const recorder = new OperationRecorder({ runId: 'r', executionId: 'e', caseId: 'c', mode: 'model' });
    const ctx = { executionId: 'e', pageId: 'p', vars: { customer: { email: 'first-run@example.com' } } } as unknown as CaseContext;
    recorder.record(ctx, 0, { op: 'type', target, value: 'first-run@example.com' }, { status: 'passed', value: 'first-run@example.com' });
    const data = recorder.snapshot('passed');
    expect(data.operations[0].action).toMatchObject({ valueSource: { ref: 'customer.email', secret: false } });
    expect(data.operations[0].outcome).toEqual({ status: 'passed' });
    expect(JSON.stringify(data)).not.toContain('first-run@example.com');
  });
});
