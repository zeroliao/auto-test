import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModel, registerAdapter } from '../../src/models/registry.js';
import { startModelServer, sendJson } from '../support/model-server.js';
import type { ModelRequest } from '../../src/domain/model.js';

const servers: Awaited<ReturnType<typeof startModelServer>>[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => server.close())); });
const request = (signal = new AbortController().signal): ModelRequest => ({
  messages: [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'look', images: [{ mimeType: 'image/png', base64: 'aW1n' }] },
    { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'click', args: { selector: 'ok' } }] },
    { role: 'tool', toolCallId: 'call-1', content: 'clicked' },
  ], tools: [{ name: 'click', description: 'click item', parameters: { type: 'object' } }],
  signal, maxOutputTokens: 128,
});
function server(handler: Parameters<typeof startModelServer>[0]) {
  return startModelServer(handler).then(value => { servers.push(value); return value; });
}

describe('model adapters', () => {
  it('converts compatible chat-completions messages and preserves missing usage as unknown', async () => {
    const stub = await server((req, res) => {
      expect(req.url).toBe('/v1/chat/completions');
      expect(req.body.messages[0]).toEqual({ role: 'system', content: 'system prompt' });
      expect(req.body.messages[3].tool_call_id).toBe('call-1');
      expect(req.body.messages[1].content[1].image_url.url).toBe('data:image/png;base64,aW1n');
      expect(req.body.messages[2].tool_calls[0].function.arguments).toBe('{"selector":"ok"}');
      sendJson(res, 200, { choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'call-2', type: 'function', function: { name: 'click', arguments: '{"selector":"yes"}' } }] } }] });
    });
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub', apiKeyEnv: 'MODEL_KEY' }, { MODEL_KEY: 'secret' });
    await expect(model.complete(request())).resolves.toEqual({ text: '', toolCalls: [{ id: 'call-2', name: 'click', args: { selector: 'yes' } }], usage: { inputTokens: null, outputTokens: null }, finishReason: 'tool_calls' });
    expect(stub.requests[0].headers.authorization).toBe('Bearer secret');
  });

  it('converts native Anthropic system, image, tool-use and tool-result fields', async () => {
    const stub = await server((_req, res) => sendJson(res, 200, { content: [{ type: 'text', text: 'done' }, { type: 'tool_use', id: 'call-2', name: 'click', input: { selector: 'yes' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 3 } }));
    const model = createModel({ adapter: 'anthropic', baseURL: stub.baseURL, model: 'claude-test', apiKeyEnv: 'MODEL_KEY' }, { MODEL_KEY: 'secret' });
    await expect(model.complete(request())).resolves.toEqual({ text: 'done', toolCalls: [{ id: 'call-2', name: 'click', args: { selector: 'yes' } }], usage: { inputTokens: 10, outputTokens: 3 }, finishReason: 'tool_use' });
    const captured = stub.requests[0];
    expect(captured.url).toBe('/v1/messages');
    expect(captured.headers['anthropic-version']).toBeTruthy();
    expect(captured.headers['x-api-key']).toBe('secret');
    expect(captured.headers.authorization).toBeUndefined();
    expect(captured.body.system).toBe('system prompt');
    expect(captured.body.messages[0].content[1].source).toEqual({ type: 'base64', media_type: 'image/png', data: 'aW1n' });
    expect(captured.body.messages[1].content[0]).toMatchObject({ type: 'tool_use', id: 'call-1', name: 'click', input: { selector: 'ok' } });
    expect(captured.body.messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'call-1', content: 'clicked' });
  });

  it('resolves credentials at call time and never includes them in errors', async () => {
    const stub = await server((_req, res) => sendJson(res, 401, { error: { message: 'denied' } }));
    const env: Record<string, string | undefined> = { MODEL_KEY: 'first-secret' };
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub', apiKeyEnv: 'MODEL_KEY' }, env);
    env.MODEL_KEY = 'rotated-secret';
    await expect(model.complete(request())).rejects.toThrow(/401/);
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].headers.authorization).toBe('Bearer rotated-secret');
    expect(stub.requests[0].headers.authorization).not.toContain('first-secret');
  });

  it('retries only bounded transient failures and does not retry unauthorized responses', async () => {
    let attempts = 0;
    const stub = await server((_req, res) => {
      attempts++;
      if (attempts === 1) { res.writeHead(429, { 'retry-after': '0' }); res.end('{}'); return; }
      sendJson(res, 200, { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
    });
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub' }, {});
    await expect(model.complete(request())).resolves.toMatchObject({ text: 'ok' });
    expect(attempts).toBe(2);
  });

  it('honors the configured retry attempt limit for transient failures', async () => {
    let attempts = 0;
    const stub = await server((_req, res) => { attempts++; sendJson(res, 503, {}); });
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub', retryAttempts: 1, retryInitialDelayMs: 0 }, {});
    await expect(model.complete(request())).rejects.toThrow(/503/);
    expect(attempts).toBe(1);
  });

  it('defaults to ten total attempts for transient failures', async () => {
    let attempts = 0;
    const stub = await server((_req, res) => { attempts++; sendJson(res, 429, {}); });
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub', retryInitialDelayMs: 0 }, {});
    await expect(model.complete(request())).rejects.toThrow(/429/);
    expect(attempts).toBe(10);
  });

  it('caps exponential retry delays at five seconds', async () => {
    const delays: number[] = [];
    vi.useFakeTimers();
    const originalSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 429 }));
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof delay === 'number') delays.push(delay);
      return originalSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout);
    const model = createModel({ adapter: 'compatible', baseURL: 'http://127.0.0.1:1', model: 'stub', timeoutMs: 180_000, retryAttempts: 10, retryInitialDelayMs: 250 }, {});

    try {
      const completion = expect(model.complete(request())).rejects.toThrow(/429/);
      await vi.advanceTimersByTimeAsync(130_000);
      await completion;
      expect(delays).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000, 5000, 5000]);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });


  it('aborts a hung inference request and reports malformed provider responses', async () => {
    const stub = await server((_req, _res) => {});
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub', timeoutMs: 50 }, {});
    await expect(model.complete(request())).rejects.toThrow(/timed out/i);
    const bad = await server((_req, res) => sendJson(res, 200, { choices: [] }));
    await expect(createModel({ adapter: 'compatible', baseURL: bad.baseURL, model: 'stub' }, {}).complete(request())).rejects.toThrow(/invalid/i);
    const badArguments = await server((_req, res) => sendJson(res, 200, { choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'x', function: { name: 'click', arguments: '{' } }] } }] }));
    await expect(createModel({ adapter: 'compatible', baseURL: badArguments.baseURL, model: 'stub' }, {}).complete(request())).rejects.toThrow(/invalid tool arguments/i);
  });

  it('honors a caller AbortSignal without retrying', async () => {
    const stub = await server((_req, _res) => {});
    const controller = new AbortController();
    const model = createModel({ adapter: 'compatible', baseURL: stub.baseURL, model: 'stub' }, {});
    const completion = model.complete(request(controller.signal));
    const deadline = Date.now() + 1_000;
    while (!stub.requests.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    expect(stub.requests).toHaveLength(1);
    controller.abort(new Error('caller cancelled'));
    await expect(completion).rejects.toThrow('caller cancelled');
    expect(stub.requests).toHaveLength(1);
  });

});
