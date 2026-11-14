import { expect, it } from 'vitest';
import type { ModelAdapter, ModelReply, ModelRequest } from '../../src/domain/model.js';
import type { CaseContext } from '../../src/domain/execution.js';
import { runAgent } from '../../src/models/agent.js';
import { assertSemantic } from '../../src/models/semantic.js';

function adapter(replies: ModelReply[], capabilities = { tools: true, vision: true }) {
  const requests: ModelRequest[] = [];
  const model: ModelAdapter = { capabilities, async complete(request) { requests.push(request); return replies.shift()!; } };
  return { model, requests };
}
function reply(toolCalls: ModelReply['toolCalls'] = [], text = '', finishReason = 'tool_calls'): ModelReply {
  return { text, toolCalls, usage: { inputTokens: 2, outputTokens: 1 }, finishReason };
}
function context(overrides: Partial<CaseContext> = {}): CaseContext {
  return { context: {} as never, page: { frames: () => [], url: () => 'https://example.test/', title: async () => 'Test page' } as never, runId: 'run', executionId: 'case', pageId: 'owned-page', vars: { password: 's3cr3t' }, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => ({ status: 'passed' }) }, assert: async () => ({ status: 'passed', evidence: { observed: true } }), handoff: async () => {}, emit: () => {}, ...overrides };
}
const target = { element: { by: 'role' as const, role: 'button', name: 'Save' } };

it('does not execute a natural-language case without a declared expectation', async () => {
  const { model } = adapter([reply([], 'I am done', 'stop')]);
  const ctx = context();
  let actions = 0;
  ctx.tools.execute = async () => { actions++; return { status: 'passed' }; };
  const result = await runAgent('Save the form', ctx, { model, expected: '' });
  expect(result.assertions).toMatchObject([{ status: 'pending' }]);
  expect(actions).toBe(0);
});

it('does not accept a self-declared completion without assertion evidence', async () => {
  const { model } = adapter([
    reply([], 'The task is complete', 'stop'),
    { ...reply(), text: JSON.stringify({ verdict: 'pending', reason: 'There is no evidence of the expected outcome', evidence: [] }) },
    reply([], 'I cannot verify completion', 'stop'),
    { ...reply(), text: JSON.stringify({ verdict: 'pending', reason: 'There is no evidence of the expected outcome', evidence: [] }) },
    reply([], 'The requested outcome is still not visible', 'stop'),
    { ...reply(), text: JSON.stringify({ verdict: 'pending', reason: 'There is no evidence of the expected outcome', evidence: [] }) },
  ]);
  const result = await runAgent('Save the record', context(), { model, expected: 'A saved confirmation is visible' });
  expect(result.assertions).toMatchObject([{ status: 'pending', evidence: { reason: 'There is no evidence of the expected outcome' } }]);
});

it('continues the requested actions when the expected result is still pending', async () => {
  const { model } = adapter([
    reply([], 'I am done', 'stop'),
    { ...reply(), text: JSON.stringify({ verdict: 'pending', reason: 'The expected result is not visible yet', evidence: [] }) },
    reply([{ id: 'click-save', name: 'click', args: { target } }]),
    reply([], 'The save action is complete', 'stop'),
    { ...reply(), text: JSON.stringify({ verdict: 'passed', reason: 'The saved confirmation is visible', evidence: ['Saved confirmation'] }) },
  ]);
  let clicks = 0;
  const ctx = context({ tools: { execute: async () => { clicks++; return { status: 'passed' }; } } });

  const result = await runAgent('Open settings and save the change', ctx, { model, expected: 'A saved confirmation is visible' });

  expect(clicks).toBe(1);
  expect(result.assertions).toMatchObject([{ status: 'passed', evidence: { reason: 'The saved confirmation is visible' } }]);
});

it('rejects calls addressed to a page other than the context-owned page', async () => {
  const { model } = adapter([reply([{ id: '1', name: 'observe', args: { pageId: 'foreign-page' } }])]);
  await expect(runAgent('Check the page', context(), { model })).rejects.toThrow(/page/i);
});

it('rejects unknown tools and malformed action arguments', async () => {
  const unknown = adapter([reply([{ id: '1', name: 'delete_everything', args: {} }])]);
  await expect(runAgent('Save', context(), { model: unknown.model })).rejects.toThrow(/unknown tool/i);
  const malformed = adapter([reply([{ id: '1', name: 'click', args: { target: { element: { by: 'css', value: '#save' } }, extra: true } }])]);
  await expect(runAgent('Save', context(), { model: malformed.model })).rejects.toThrow(/invalid|argument/i);
});

it('normalizes a shorthand locator returned as the click target', async () => {
  let received: unknown;
  const ctx = context({ tools: { execute: async (action) => { received = action; return { status: 'passed' }; } } });
  const { model } = adapter([
    reply([{ id: '1', name: 'click', args: { target: { by: 'text', value: 'Create' } } }]),
    reply([], 'done', 'stop'),
  ]);

  await expect(runAgent('Click Create', ctx, { model })).resolves.toMatchObject({ plan: { operations: [{ action: 'click' }] } });
  expect(received).toEqual({ op: 'click', target: { element: { by: 'text', value: 'Create' } } });
});

it('advertises that type requires exactly one of value or valueRef', async () => {
  const { model, requests } = adapter([reply([], 'Done', 'stop')]);
  await runAgent('Type a value', context(), { model });

  const parameters = requests[0]?.tools.find((tool) => tool.name === 'type')?.parameters as { oneOf?: { required?: string[] }[] };
  expect(parameters.oneOf).toEqual([{ required: ['value'] }, { required: ['valueRef'] }]);
});

it('does not request screenshots from a model without vision capability', async () => {
  const { model } = adapter([reply([{ id: '1', name: 'observe', args: { screenshot: true } }])], { tools: true, vision: false });
  await expect(runAgent('Inspect visually', context(), { model })).rejects.toThrow(/vision/i);
});

it('returns a pending semantic verdict when the model gives no evidence', async () => {
  const { model } = adapter([{ ...reply(), text: JSON.stringify({ verdict: 'passed', reason: 'looks good', evidence: [] }) }], { tools: false, vision: false });
  await expect(assertSemantic('A success message is visible', context(), { model })).resolves.toMatchObject({ status: 'pending' });
});

it('uses configured output and observation limits for semantic assertions', async () => {
  const { model, requests } = adapter([{ ...reply(), text: JSON.stringify({ verdict: 'passed', reason: 'The page matches', evidence: ['Observed result'] }) }], { tools: false, vision: false });
  await assertSemantic('The result is visible', context(), { model, maxOutputTokens: 900, maxElements: 12 });
  expect(requests[0]?.maxOutputTokens).toBe(900);
});

it('keeps semantic screenshots gated by model vision capability', async () => {
  const { model } = adapter([], { tools: false, vision: false });
  await expect(assertSemantic('The image is correct', context(), { model, screenshot: true })).rejects.toThrow(/vision/i);
});

it('allows repeating a read-only assertion with a fresh tool call id', async () => {
  const repeated = { name: 'assert', args: { assertion: { kind: 'url', matches: 'example' } } };
  const { model } = adapter([
    reply([{ id: 'assert-1', ...repeated }]),
    reply([{ id: 'assert-2', ...repeated }]),
    reply([], 'done', 'stop'),
    { ...reply(), text: JSON.stringify({ verdict: 'passed', reason: 'Expected result is shown', evidence: ['Page matches expected'] }) },
  ]);
  const ctx = context({ assert: async () => ({ status: 'passed', evidence: { observed: true } }) });
  await expect(runAgent('Check it twice', ctx, { model, expected: 'The expected page is shown' })).resolves.toMatchObject({ assertions: [{ status: 'passed' }, { status: 'passed' }, { status: 'passed' }], modelCalls: 4 });
});

it('allows repeating a read-only wait with a fresh tool call id', async () => {
  const action = { name: 'wait', args: { target: { element: { by: 'css', value: '#ready' } }, state: 'visible' } };
  let executed = 0;
  const ctx = context({ tools: { execute: async () => { executed++; return { status: 'passed' }; } } });
  const { model } = adapter([reply([{ id: 'wait-1', ...action }]), reply([{ id: 'wait-2', ...action }]), reply([], 'done', 'stop')]);
  await runAgent('Wait for ready', ctx, { model });
  expect(executed).toBe(2);
});

it('checks the declared expected result after reaching the tool turn limit', async () => {
  const replies = Array.from({ length: 12 }, (_, index) => reply([{ id: `assert-${index}`, name: 'assert', args: { assertion: { kind: 'url', matches: 'example' } } }]));
  replies.push({ ...reply(), text: JSON.stringify({ verdict: 'failed', reason: 'Expected confirmation is absent', evidence: ['No confirmation was observed'] }) });
  const { model } = adapter(replies);
  const ctx = context({ assert: async () => ({ status: 'passed', evidence: { observed: true } }) });
  const result = await runAgent('Keep checking', ctx, { model, expected: 'A confirmation is visible', maxTurns: 12 });
  expect(result.assertions.at(-1)).toMatchObject({ status: 'failed', evidence: { reason: 'Expected confirmation is absent' } });
  expect(result.modelCalls).toBe(13);
});

it('uses configured Agent turns, response length, and observation size', async () => {
  const { model, requests } = adapter([
    reply([{ id: 'observe', name: 'observe', args: {} }]),
    reply([], 'done', 'stop'),
  ]);
  const result = await runAgent('Inspect the page', context(), { model, maxTurns: 2, maxOutputTokens: 2048, maxObservedElements: 4 });
  expect(result.plan).not.toMatchObject({ stopped: 'tool-call limit' });
  expect(requests.map((request) => request.maxOutputTokens)).toEqual([2048, 2048]);
});

it('continues to the next page action after eight tool turns', async () => {
  const replies = Array.from({ length: 8 }, (_, index) => reply([{ id: `observe-${index}`, name: 'assert', args: { assertion: { kind: 'url', matches: 'example' } } }]));
  replies.push(reply([{ id: 'usage-menu', name: 'click', args: { target: { element: { by: 'text', value: 'Usage' } } } }]));
  replies.push(reply([], 'The Usage page is open', 'stop'));
  let clicks = 0;
  const { model } = adapter(replies);
  const ctx = context({ tools: { execute: async () => { clicks++; return { status: 'passed' }; } } });

  const result = await runAgent('Open Usage', ctx, { model, maxTurns: 10 });

  expect(clicks).toBe(1);
  expect(result.plan).not.toMatchObject({ stopped: 'tool-call limit' });
});
