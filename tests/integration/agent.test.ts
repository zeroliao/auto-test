import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import type { ModelAdapter, ModelReply, ModelRequest } from '../../src/domain/model.js';
import type { CaseContext } from '../../src/domain/execution.js';
import { runAgent } from '../../src/models/agent.js';
import { runCase } from '../../src/engine/case-runner.js';
import { runAssertion } from '../../src/engine/step-runner.js';
import { createTools } from '../../src/browser/tools.js';
import { startTestSite } from '../support/site.js';

let browser: Browser;
let page: Page;
let site: Awaited<ReturnType<typeof startTestSite>>;
beforeAll(async () => { site = await startTestSite(); browser = await chromium.launch({ headless: true }); page = await browser.newPage(); });
afterAll(async () => { await browser?.close(); await site?.close(); });

function fakeModel(replies: ModelReply[]) {
  const requests: ModelRequest[] = [];
  const model: ModelAdapter = { capabilities: { tools: true, vision: true }, async complete(request) { requests.push(request); return replies.shift()!; } };
  return { model, requests };
}
function context(): CaseContext {
  const ctx = { context: page.context(), page, runId: 'run', executionId: 'agent-case', pageId: 'agent-owned-page', vars: { password: 'never-in-prompt' }, groupVars: {}, signal: new AbortController().signal, tools: undefined as never, assert: async () => ({ status: 'passed' as const, evidence: { seen: true } }), handoff: async () => {}, emit: () => {} } as CaseContext;
  ctx.assert = (assertion) => runAssertion(assertion, ctx);
  ctx.tools = createTools({ page, executionId: ctx.executionId, pageId: ctx.pageId, vars: ctx.vars });
  return ctx;
}
function response(toolCalls: ModelReply['toolCalls'] = [], text = '', finishReason = 'tool_calls'): ModelReply { return { text, toolCalls, finishReason, usage: { inputTokens: 3, outputTokens: 1 } }; }

it('executes valid allowlisted actions on the owned Page and resolves secret refs locally', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  await page.getByLabel('Controlled').fill('');
  const { model, requests } = fakeModel([
    response([{ id: '1', name: 'type', args: { target: { element: { by: 'label', value: 'Controlled' } }, valueRef: 'password', secret: true } },
      { id: '2', name: 'assert', args: { assertion: { kind: 'url', matches: 'browser-input' } } }]),
    response([], 'complete', 'stop'),
    response([], JSON.stringify({ verdict: 'passed', reason: 'Expected page is visible', evidence: ['Page URL matches the expected location'] }), 'stop'),
  ]);
  const ctx = context();
  const result = await runAgent('Type credentials and save', ctx, { model, expected: 'A success message is visible' });
  expect(await page.getByLabel('Controlled').inputValue()).toBe('never-in-prompt');
  expect(result.assertions).toHaveLength(2);
  expect(requests.map((request) => request.messages.map((message) => message.content).join('\n').includes('never-in-prompt'))).toEqual([false, false, false]);
});

it.each<{ location: string; args: ModelReply['toolCalls'][number]['args'] }>([
  { location: 'at the top level', args: { state: 'visible', target: { element: { by: 'label', value: 'Controlled' } } } },
  { location: 'in a flat target', args: { target: { by: 'label', value: 'Controlled', state: 'visible' } } },
  { location: 'alongside target.element', args: { target: { state: 'visible', element: { by: 'label', value: 'Controlled' } } } },
  { location: 'inside target.element', args: { target: { element: { by: 'label', value: 'Controlled', state: 'visible' } } } },
  { location: 'at the top level and inside target.element', args: { state: 'visible', target: { element: { by: 'label', value: 'Controlled', state: 'visible' } } } },
])('accepts wait state $location in model arguments', async ({ args }) => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([
    response([{ id: 'wait-1', name: 'wait', args }]),
    response([], 'complete', 'stop'),
  ]);

  const result = await runAgent('Wait for the input to be visible', context(), { model });

  expect(result.plan).toMatchObject({ operations: [{ action: 'wait', result: { status: 'passed' } }] });
});

it('rejects conflicting wait states in model arguments', async () => {
  const { model } = fakeModel([response([{ id: 'wait-1', name: 'wait', args: {
    state: 'visible', target: { element: { by: 'label', value: 'Controlled', state: 'hidden' } },
  } }])]);

  await expect(runAgent('Wait for the input', context(), { model })).rejects.toThrow(/Invalid tool arguments for wait/);
});

it('keeps the model focused on the intended candidate after a first-match attempt', async () => {
  await page.setContent('<button id="outside" onclick="document.body.dataset.clicked=\'outside\'">Submit</button><div role="dialog" aria-label="Create key"><button id="submit" onclick="document.body.dataset.clicked=\'submit\'">Submit</button><button id="cancel" onclick="document.body.dataset.clicked=\'cancel\'">Submit</button></div>');
  const { model, requests } = fakeModel([
    response([{ id: 'ambiguous-submit', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Submit', exact: true } } } }]),
    response([{ id: 'inspect-candidates', name: 'observe', args: {} }]),
    response([{ id: 'dialog-submit', name: 'click', args: { target: { element: { by: 'css', value: 'div[role=dialog] button:visible >> nth=0' } } } }]),
    response([], 'complete', 'stop'),
  ]);

  const result = await runAgent('Click Submit in the Create key dialog', context(), { model });

  const rules = requests[0]?.messages.find(message => message.role === 'system')?.content;
  expect(rules).toMatch(/only target elements marked visible and enabled.*scope it to the intended dialog.*prefer exact roles.*visibility wait.*never rely on the first DOM match/i);
  expect(result.plan).toMatchObject({ operations: [
    { action: 'click', result: { status: 'passed' } },
    { action: 'observe', result: { elements: expect.arrayContaining([expect.objectContaining({ role: 'dialog', label: 'Create key' })]) } },
    { action: 'click', result: { status: 'passed' } },
  ] });
  expect(await page.locator('body').getAttribute('data-clicked')).toBe('submit');
});

it('shows duplicate text matches to the model with their visibility state', async () => {
  await page.setContent('<a hidden>API 密钥</a><a>API 密钥</a>');
  const { model, requests } = fakeModel([response([], 'complete', 'stop')]);
  await runAgent('Wait until API 密钥 is visible', context(), { model });

  const userMessage = requests[0]?.messages.find(message => message.role === 'user')?.content;
  const observation = JSON.parse(userMessage ?? '{}') as { observation: { elements: { text: string; visible: boolean }[] } };
  expect(observation.observation.elements.filter((element) => element.text === 'API 密钥').map((element) => element.visible)).toEqual([false, true]);
});

it('rejects repeated side-effect calls when the model resubmits a completed action', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([response([
    { id: 'same', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Submit' } } } },
    { id: 'same', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Submit' } } } },
  ])]);
  await expect(runAgent('Submit once', context(), { model })).rejects.toThrow(/duplicate|repeat/i);
});

it('skips model-generated assertions in natural-language cases', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model, requests } = fakeModel([
    response([{ id: 'assert-1', name: 'assert', args: { assertion: { kind: 'url', matches: 'browser-input' } } }]),
    response([], 'complete', 'stop'),
  ]);
  const ctx = context();
  const result = await runCase({ id: 'natural-agent', name: 'Natural agent', enabled: true, mode: 'natural', description: 'Check the page', beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, { context: ctx, model });
  expect(result.status).toBe('passed');
  expect(requests[0]?.tools.map(tool => tool.name)).not.toContain('assert');
  expect(result.assertions).toEqual([]);
  expect(result.usage).toEqual({ inputTokens: 6, outputTokens: 2 });
});

it('does not generate a semantic assertion from a legacy expected-result field', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([
    response([{ id: 'unrelated', name: 'assert', args: { assertion: { kind: 'url', matches: 'browser-input' } } }]),
    response([], 'complete', 'stop'),
  ]);
  const result = await runCase({ id: 'expected-mismatch', name: 'Expectation mismatch', enabled: true, mode: 'natural', description: 'Check the page', expected: 'A payment confirmation is visible', beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, { context: context(), model });
  expect(result.status).toBe('passed');
  expect(result.assertions).toEqual([]);
});

it('executes a natural case when it has no expected result', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  let calls = 0;
  const { model } = fakeModel([
    response([{ id: 'submit', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Submit' } } } }]),
    response([], 'complete', 'stop'),
  ]);
  const base = model.complete.bind(model);
  model.complete = async (request) => { calls++; return base(request); };
  const frameObservation = vi.spyOn(page, 'frames');
  const result = await runCase({ id: 'missing-expectation', name: 'Missing expectation', enabled: true, mode: 'natural', description: 'Submit the form', beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, { context: context(), model });
  expect(result.status).toBe('passed');
  expect(calls).toBe(2);
  expect(frameObservation).toHaveBeenCalled();
  frameObservation.mockRestore();
});

it('persists the natural Agent plan and reports its logical model call count', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([
    response([{ id: 'observed', name: 'assert', args: { assertion: { kind: 'url', matches: 'browser-input' } } }]),
    response([], 'complete', 'stop'),
  ]);
  const result = await runCase({ id: 'plan-persistence', name: 'Plan persistence', enabled: true, mode: 'natural', description: 'Check the page', beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, { context: context(), model });
  const recorded = result as unknown as { plans?: unknown[]; modelCalls: number };
  expect(recorded.plans).toHaveLength(1);
  expect(recorded.plans?.[0]).toMatchObject({ instruction: 'Check the page', operations: expect.any(Array) });
  expect(recorded.modelCalls).toBe(2);
});

it('finishes a natural case as soon as its marked final action succeeds', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model, requests } = fakeModel([
    response([{ id: 'observe', name: 'observe', args: {} }]),
    response([{ id: 'fill', name: 'type', args: {
      target: { element: { by: 'label', value: 'Controlled' } }, value: 'finished', finalStep: true,
    } }]),
  ]);
  const result = await runCase({
    id: 'final-action', name: 'Final action', enabled: true, mode: 'natural', description: 'Fill the Controlled field with finished',
    beforeEach: [], cleanup: [], allowReplaySideEffects: false,
  }, { mode: 'model' }, { context: context(), model });

  expect(result, result.reason).toMatchObject({ status: 'passed', modelCalls: 2, operationRecord: { operations: [{ action: { op: 'type' } }] } });
  expect(await page.getByLabel('Controlled').inputValue()).toBe('finished');
  expect(requests).toHaveLength(2);
  expect(requests[1]?.tools.find(tool => tool.name === 'type')?.parameters).toMatchObject({
    properties: { finalStep: { type: 'boolean' } },
  });
});

it('reports an unfinished natural case when the model requests handoff', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model, requests } = fakeModel([
    response([{ id: 'manual', name: 'handoff', args: { reason: 'The required form is unavailable' } }]),
    response([], 'complete', 'stop'),
  ]);
  const ctx = context();
  const handoff = vi.fn(async () => {});
  ctx.handoff = handoff;
  ctx.tools = createTools(ctx);
  const result = await runCase({
    id: 'blocked-action', name: 'Blocked action', enabled: true, mode: 'natural', description: 'Submit the form',
    beforeEach: [], cleanup: [], allowReplaySideEffects: false,
  }, { mode: 'model' }, { context: ctx, model });

  expect(result).toMatchObject({ status: 'error', reason: expect.stringContaining('The required form is unavailable') });
  expect(handoff).not.toHaveBeenCalled();
  expect(requests[0]?.tools.map(tool => tool.name)).not.toContain('handoff');
});

it('does not complete a natural case when its marked final action fails', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([
    response([{ id: 'missing', name: 'click', args: {
      target: { element: { by: 'css', value: '#missing-submit' } }, finalStep: true,
    } }]),
    response([], 'complete', 'stop'),
  ]);
  const result = await runCase({
    id: 'failed-action', name: 'Failed action', enabled: true, mode: 'natural', description: 'Click the missing Submit button',
    beforeEach: [], cleanup: [], allowReplaySideEffects: false,
  }, { mode: 'model' }, { context: context(), model });

  expect(result).toMatchObject({ status: 'error', reason: expect.stringContaining('未找到目标控件') });
});

it('persists plans and counts model calls for structured AI steps', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([
    response([{ id: 'observe', name: 'observe', args: {} }]),
    response([], 'actions complete', 'stop'),
  ]);
  const result = await runCase({ id: 'structured-plan', name: 'Structured plan', enabled: true, mode: 'steps', steps: [{ type: 'ai', instruction: 'Inspect this page' }, { type: 'assert', kind: 'url', matches: 'browser-input' }], beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, { context: context(), model });
  const recorded = result as unknown as { plans?: unknown[]; modelCalls: number };
  expect(result.status).toBe('passed');
  expect(recorded.plans).toHaveLength(1);
  expect(recorded.modelCalls).toBe(2);
});

it('ignores the legacy expected-result field for an injected Agent implementation', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  let evaluated = '';
  const result = await runCase({ id: 'injected-agent', name: 'Injected Agent', enabled: true, mode: 'natural', description: 'Do something', expected: 'A payment was completed', beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, {
    context: context(),
    runAgent: async () => ({ assertions: [{ status: 'passed', evidence: { unrelated: true } }], plan: { operations: [] } }),
    assertSemantic: async (expected) => { evaluated = expected; return { status: 'failed', evidence: { reason: 'Expected result was not observed' } }; },
  });
  expect(evaluated).toBe('');
  expect(result.status).toBe('passed');
  expect(result.assertions).toEqual([]);
});

it('skips expected-result verification for natural-language cases', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const { model } = fakeModel([
    response([{ id: 'action', name: 'click', args: { target: { element: { by: 'role', role: 'button', name: 'Submit', exact: true } } } }]),
    response([], 'actions complete', 'stop'),
  ]);
  let verificationCalls = 0;
  const result = await runCase({ id: 'natural-with-expected', name: 'Natural with expected', enabled: true, mode: 'natural', description: 'Click Submit', expected: 'A success message appears', beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, {
    context: context(), model,
    assertSemantic: async () => { verificationCalls++; return { status: 'failed', evidence: { reason: 'unexpected verification' } }; },
  });
  expect(result.status).toBe('passed');
  expect(result.assertions).toEqual([]);
  expect(verificationCalls).toBe(0);
});

it('does not count a rejected model completion as a completed model call', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  const model: ModelAdapter = { capabilities: { tools: true, vision: true }, async complete() { throw new Error('provider unavailable'); } };
  const result = await runCase({ id: 'rejected-model', name: 'Rejected model call', enabled: true, mode: 'steps', steps: [{ type: 'ai', instruction: 'Inspect' }], beforeEach: [], cleanup: [], allowReplaySideEffects: false }, { mode: 'model' }, { context: context(), model });
  expect(result.status).toBe('error');
  expect(result.modelCalls).toBe(0);
});
