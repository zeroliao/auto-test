import { describe, expect, it } from 'vitest';
import type { ModelConfig } from '../../src/domain/definitions.js';
import type { ModelAdapter, ModelReply, ModelRequest } from '../../src/domain/model.js';
import { ModelRequestError } from '../../src/models/shared.js';
import { createModelRouter } from '../../src/models/router.js';

const profiles: Record<string, ModelConfig> = {
  fast: { adapter: 'compatible', baseURL: 'http://localhost', model: 'fast', vision: false, tools: true },
  vision: { adapter: 'compatible', baseURL: 'http://localhost', model: 'vision', vision: true, tools: false },
};

const reply: ModelReply = { text: 'ok', toolCalls: [], usage: { inputTokens: null, outputTokens: null }, finishReason: 'stop' };
const request = (messages: ModelRequest['messages'] = [{ role: 'user', content: 'hello' }], tools: ModelRequest['tools'] = []): ModelRequest => ({
  messages, tools, signal: new AbortController().signal, maxOutputTokens: 128,
});

function adapter(): ModelAdapter & { calls: ModelRequest[] } {
  const calls: ModelRequest[] = [];
  return { capabilities: { tools: true, vision: true }, calls, async complete(value) { calls.push(value); return reply; } };
}

describe('model request router', () => {
  it('routes text and image requests to their profiles and reuses loaded adapters', async () => {
    const fast = adapter();
    const vision = adapter();
    const loaded: { id: string; config: ModelConfig }[] = [];
    const router = createModelRouter({
      profiles, textModelId: 'fast', visionModelId: 'vision',
      async loadModel(id, config) { loaded.push({ id, config }); return id === 'fast' ? fast : vision; },
    });
    const imageRequest = request([{ role: 'user', content: 'Describe this image', images: [{ mimeType: 'image/png', base64: 'aW1n' }] }]);

    await router.complete(request());
    await router.complete(request());
    await router.complete(imageRequest);
    await router.complete(imageRequest);

    expect(loaded).toEqual([{ id: 'fast', config: profiles.fast }, { id: 'vision', config: profiles.vision }]);
    expect(fast.calls).toHaveLength(2);
    expect(vision.calls).toHaveLength(2);
  });

  it('shares one lazy adapter construction between concurrent requests', async () => {
    const fast = adapter();
    const loaded: string[] = [];
    const router = createModelRouter({
      profiles, textModelId: 'fast', visionModelId: 'vision',
      async loadModel(id) { loaded.push(id); await Promise.resolve(); return fast; },
    });

    await Promise.all([router.complete(request()), router.complete(request())]);

    expect(loaded).toEqual(['fast']);
    expect(fast.calls).toHaveLength(2);
  });

  it('rejects images before loading a profile without vision capability', async () => {
    const loaded: string[] = [];
    const router = createModelRouter({
      profiles: { ...profiles, vision: { ...profiles.vision, vision: false } },
      textModelId: 'fast', visionModelId: 'vision',
      async loadModel(id) { loaded.push(id); return adapter(); },
    });
    const imageRequest = request([{ role: 'user', content: 'Describe this image', images: [{ mimeType: 'image/png', base64: 'aW1n' }] }]);

    await expect(router.complete(imageRequest)).rejects.toBeInstanceOf(ModelRequestError);
    expect(loaded).toEqual([]);
  });

  it('rejects tools before loading a profile without tool capability', async () => {
    const loaded: string[] = [];
    const router = createModelRouter({
      profiles: { ...profiles, fast: { ...profiles.fast, tools: false } },
      textModelId: 'fast', visionModelId: 'vision',
      async loadModel(id) { loaded.push(id); return adapter(); },
    });
    const toolRequest = request(undefined, [{ name: 'click', description: 'click', parameters: { type: 'object' } }]);

    await expect(router.complete(toolRequest)).rejects.toBeInstanceOf(ModelRequestError);
    expect(loaded).toEqual([]);
  });

  it('reports selected profile capabilities on the returned adapter', () => {
    const router = createModelRouter({ profiles, textModelId: 'fast', visionModelId: 'vision', async loadModel() { return adapter(); } });

    expect(router.capabilities).toEqual({ vision: true, tools: true });
  });
});
