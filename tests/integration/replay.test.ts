import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CaseContext } from '../../src/domain/execution.js';
import type { CaseDefinition, Json, ProjectDefinition } from '../../src/domain/definitions.js';
import type { ModelAdapter, ModelReply } from '../../src/domain/model.js';
import { createTools } from '../../src/browser/tools.js';
import { runCase } from '../../src/engine/case-runner.js';
import { runAssertion } from '../../src/engine/step-runner.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { runFixedScript } from '../../src/scripts/loader.js';
import { compileCandidate } from '../../src/scripts/compiler.js';
import { executeReplayProgram } from '../../src/scripts/replay.js';
import { startTestSite } from '../support/site.js';
import { temporaryProject } from '../support/project.js';

let browser: Browser;
let page: Page;
let site: Awaited<ReturnType<typeof startTestSite>>;
beforeAll(async () => { site = await startTestSite(); browser = await chromium.launch({ headless: true }); page = await browser.newPage(); });
afterAll(async () => { await browser?.close(); await site?.close(); });

it('waits for a delayed menu when replaying a click after sign-in', async () => {
  await page.setContent(`
    <button onclick="setTimeout(() => {
      document.querySelector('a').hidden = false;
    }, 750)">Sign in</button>
    <a hidden href="#keys">API keys</a>
  `);
  const ctx = {
    vars: {}, groupVars: {}, signal: new AbortController().signal,
    tools: createTools({ page, executionId: 'delayed-menu', vars: {} }, { timeoutMs: 3000 }),
    assert: async () => ({ status: 'passed' as const, evidence: null }),
  };

  await executeReplayProgram(ctx, [
    { type: 'action', action: { op: 'click', target: { element: { by: 'role', role: 'button', name: 'Sign in' } } } },
    { type: 'action', action: { op: 'wait', target: { element: { by: 'css', value: 'body' } }, state: 'visible' } },
    { type: 'action', action: { op: 'click', target: { element: { by: 'role', role: 'link', name: 'API keys', exact: true } } } },
  ]);

  expect(new URL(page.url()).hash).toBe('#keys');
});

it('tries the first enabled replay match when a target is ambiguous', async () => {
  await page.setContent('<button onclick="this.remove()">Open</button><button onclick="this.remove()">Open</button>');
  const ctx = {
    vars: {}, groupVars: {}, signal: new AbortController().signal,
    tools: createTools({ page, executionId: 'ambiguous-menu', vars: {} }, { timeoutMs: 3000 }),
    assert: async () => ({ status: 'passed' as const, evidence: null }),
  };
  const target = { element: { by: 'role' as const, role: 'button', name: 'Open', exact: true } };

  await expect(executeReplayProgram(ctx, [
    { type: 'action', action: { op: 'click', target } },
  ])).resolves.toBeUndefined();
  expect(await page.getByRole('button', { name: 'Open' }).count()).toBe(1);
});

it('replays recorded frame actions, dynamic and secret refs, fixed scripts, and assertions without a model', async () => {
  const temp = await temporaryProject();
  try {
    const root = temp.root;
    await mkdir(join(root, 'scripts', 'fixed'), { recursive: true });
    await mkdir(join(root, 'scripts', 'generated', 'booking'), { recursive: true });
    await writeFile(join(root, 'scripts', 'fixed', 'login.ts'), "export default async (ctx: any, args: Record<string, unknown>) => { ctx.vars.loginRuns = (ctx.vars.loginRuns ?? 0) + 1; return { session: args.user }; };\n");
    await writeFile(join(root, 'scripts', 'fixed', 'replace-frame.ts'), "export default async (ctx: any) => { await ctx.page.locator('#outer').evaluate((iframe: HTMLIFrameElement) => iframe.replaceWith(iframe.cloneNode(true))); return null; };\n");
    await fetch(`${site.baseURL}/api/test/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ namespace: 'default' }) });
    await page.goto(`${site.baseURL}/frame-host`);
    const vars: Record<string, Json> = { customerName: 'Ada "Lovelace"; globalThis.pwned = true;', password: 'secret-value', customerEmail: 'ada@example.com', customer: { user: 'fresh-customer', name: 'Ada "Lovelace"; globalThis.pwned = true;' } };
    const base = {
      context: page.context(), page, runId: 'replay-run', executionId: 'replay-case', pageId: 'replay-page', vars, groupVars: {}, signal: new AbortController().signal,
      tools: createTools({ page, executionId: 'replay-case', pageId: 'replay-page', vars }),
      assert: async (assertion: import('../../src/domain/definitions.js').Assertion) => runAssertion(assertion, base as CaseContext),
      handoff: async () => { throw new Error('Unexpected handoff'); }, emit: () => {},
    } as unknown as CaseContext;
    const frameTarget = { frames: [{ selector: '#outer' }, { selector: '#inner' }], element: { by: 'label' as const, value: 'Frame value' } };
    const inputTarget = { element: { by: 'label' as const, value: 'Controlled' } };
    const frameActions: ModelReply['toolCalls'] = [
      { id: 'frame-type', name: 'type', args: { target: frameTarget, valueRef: 'customerName' } },
      { id: 'frame-assert-before-replace', name: 'assert', args: { assertion: { kind: 'value', target: frameTarget, equals: vars.customerName } } },
    ];
    const businessActions: ModelReply['toolCalls'] = [
      { id: 'frame-type-after-replace', name: 'type', args: { target: frameTarget, valueRef: 'customerName' } },
      { id: 'frame-wait', name: 'wait', args: { target: frameTarget, state: 'visible' } },
      { id: 'frame-assert', name: 'assert', args: { assertion: { kind: 'value', target: frameTarget, equals: vars.customerName } } },
      { id: 'input-page', name: 'navigate', args: { url: `${site.baseURL}/browser-input` } },
      { id: 'secret-type', name: 'type', args: { target: inputTarget, valueRef: 'password', secret: true } },
      { id: 'customers-link', name: 'click', args: { target: { element: { by: 'role', role: 'link', name: 'Customers' } } } },
      { id: 'customer-name', name: 'type', args: { target: { element: { by: 'label', value: 'Name' } }, valueRef: 'customer.name' } },
      { id: 'customer-email', name: 'type', args: { target: { element: { by: 'label', value: 'Email' } }, valueRef: 'customerEmail' } },
      { id: 'customer-save', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Create customer' } } } },
      { id: 'customer-check', name: 'assert', args: { assertion: { kind: 'url', matches: '/customers' } } },
    ];
    const replies: ModelReply[] = [
      { text: '', toolCalls: frameActions, usage: { inputTokens: 4, outputTokens: 1 }, finishReason: 'tool_calls' },
      { text: 'done', toolCalls: [], usage: { inputTokens: 2, outputTokens: 1 }, finishReason: 'stop' },
      { text: '', toolCalls: businessActions, usage: { inputTokens: 8, outputTokens: 2 }, finishReason: 'tool_calls' },
      { text: 'done', toolCalls: [], usage: { inputTokens: 2, outputTokens: 1 }, finishReason: 'stop' },
    ];
    let modelCalls = 0;
    const model: ModelAdapter = { capabilities: { tools: true, vision: true }, async complete() { modelCalls++; return replies.shift()!; } };
    const caseDefinition: CaseDefinition = { id: 'booking', name: 'Booking replay', enabled: true, mode: 'steps', steps: [
      { type: 'script', ref: 'scripts/fixed/login.ts', args: { user: '${customer.user}' }, saveAs: 'login' },
      { type: 'ai', instruction: 'Fill the iframe' },
      { type: 'script', ref: 'scripts/fixed/replace-frame.ts' },
      { type: 'ai', instruction: 'Create the current customer' },
    ], beforeEach: [], cleanup: [], allowReplaySideEffects: false };
    const sourceProject = { root, baseURL: site.baseURL, cases: { booking: caseDefinition }, groups: {}, models: {}, maxGroups: 1, maxCases: 1, timeouts: {}, execution: { agent: { maxTurns: 60, maxOutputTokens: 2400 }, model: { assertionOutputTokens: 800, diagnosisOutputTokens: 1000, retryAttempts: 3, retryInitialDelayMs: 250 }, observation: { maxElements: 300, maxFrames: 50 } }, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } } as ProjectDefinition;
    const sourceSnapshot = await createSnapshot(sourceProject, 'record-source');
    const recordedRun = await runCase(caseDefinition, { mode: 'model' }, {
      context: base, executionId: 'replay-case', model,
      runFixedScript: (ref, scriptCtx) => runFixedScript(sourceSnapshot, ref, scriptCtx),
    });
    expect(recordedRun.status, JSON.stringify({ reason: recordedRun.reason, assertions: recordedRun.assertions })).toBe('passed');
    const ops = recordedRun.operationRecord!.operations;
    expect(JSON.stringify(ops)).not.toContain(vars.password);
    expect(ops.map((op) => op.action.op)).toContain('click');
    expect(ops.map((op) => op.action.op)).toContain('wait');
    expect(ops.map((op) => op.action.op)).toContain('assert');
    expect(ops.every((op) => op.outcome && typeof op.outcome === 'object' && !Array.isArray(op.outcome) && op.outcome.status === 'passed')).toBe(true);
    const compiled = compileCandidate({ caseId: 'booking', operations: ops, steps: caseDefinition.steps, sourceStatus: recordedRun.operationRecord!.sourceStatus });
    expect(compiled.mode).toBe('script');
    expect(compiled.source).toContain('"valueRef":"password"');
    await writeFile(join(root, 'scripts', 'generated', 'booking', 'replay.ts'), compiled.source);
    const definition = { root, baseURL: site.baseURL, cases: { candidate: { id: 'candidate', name: 'Candidate', enabled: true, mode: 'steps', steps: [{ type: 'script', ref: 'scripts/fixed/login.ts' }, { type: 'script', ref: 'scripts/fixed/replace-frame.ts' }, { type: 'script', ref: 'scripts/generated/booking/replay.ts' }], beforeEach: [], cleanup: [], allowReplaySideEffects: false } }, groups: {}, models: {}, maxGroups: 1, maxCases: 1, timeouts: {}, execution: { agent: { maxTurns: 60, maxOutputTokens: 2400 }, model: { assertionOutputTokens: 800, diagnosisOutputTokens: 1000, retryAttempts: 3, retryInitialDelayMs: 250 }, observation: { maxElements: 300, maxFrames: 50 } }, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } } as ProjectDefinition;
    const snapshot = await createSnapshot(definition, 'replay-integration');
    const ctx = { ...base } as CaseContext;
    await fetch(`${site.baseURL}/api/test/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ namespace: 'default' }) });
    await page.goto(`${site.baseURL}/frame-host`);
    await runFixedScript(snapshot, 'scripts/generated/booking/replay.ts', ctx);
    await expect.poll(() => page.locator('tbody tr').count(), { timeout: 5_000 }).toBe(1);
    expect(ctx.vars.login).toEqual({ session: 'fresh-customer' });
    expect(ctx.vars.loginRuns).toBe(2);
    expect(modelCalls).toBe(4);
    expect((globalThis as typeof globalThis & { pwned?: boolean }).pwned).toBeUndefined();
  } finally { await temp.dispose(); }
});

it('excludes failed Agent tool attempts from the replay record', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const vars: Record<string, Json> = {};
  const ctx = {
    context: page.context(), page, runId: 'failed-record-run', executionId: 'failed-record-case', pageId: 'failed-record-page', vars, groupVars: {}, signal: new AbortController().signal,
    tools: createTools({ page, executionId: 'failed-record-case', pageId: 'failed-record-page', vars }),
    assert: async (assertion: import('../../src/domain/definitions.js').Assertion) => runAssertion(assertion, ctx as CaseContext),
    handoff: async () => {}, emit: () => {},
  } as unknown as CaseContext;
  const replies: ModelReply[] = [
    { text: '', toolCalls: [{ id: 'missing-ref', name: 'type', args: { target: { element: { by: 'label', value: 'Controlled' } }, valueRef: 'missing' } }], usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'tool_calls' },
    { text: 'stopped', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' },
  ];
  const model: ModelAdapter = { capabilities: { tools: true, vision: false }, async complete() { return replies.shift()!; } };
  const definition: CaseDefinition = { id: 'failed-record', name: 'Failed record', enabled: true, mode: 'steps', steps: [{ type: 'ai', instruction: 'Type an unavailable variable' }], beforeEach: [], cleanup: [], allowReplaySideEffects: false };
  const result = await runCase(definition, { mode: 'model' }, { context: ctx, model, executionId: 'failed-record-case' });
  expect(result.operationRecord?.operations).toEqual([]);
  expect(result.operationRecord?.sourceStatus).toBe('pending');
});
