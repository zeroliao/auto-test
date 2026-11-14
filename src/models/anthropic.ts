import type { ModelAdapter, ModelMessage, ModelRequest } from '../domain/model.js';
import { jsonValue, postJson, type AdapterConfig, type Env, usage, ModelRequestError } from './shared.js';

export function createAnthropicAdapter(config: AdapterConfig, env: Env): ModelAdapter {
  return {
    capabilities: { tools: true, vision: true },
    async complete(request) {
      const system = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
      const messages = request.messages.filter(message => message.role !== 'system').map(anthropicMessage);
      const raw = await postJson(config, env, request, 'messages', { 'anthropic-version': '2023-06-01' }, {
        model: config.model, max_tokens: request.maxOutputTokens, ...(system ? { system } : {}), messages,
        ...(request.tools.length ? { tools: request.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}),
      }, 'x-api-key');
      if (!isRecord(raw) || !Array.isArray(raw.content) || typeof raw.stop_reason !== 'string') throw new ModelRequestError('Invalid response: expected Anthropic Messages content and stop_reason');
      const texts: string[] = [];
      const toolCalls = [];
      for (let i = 0; i < raw.content.length; i++) {
        const block = raw.content[i];
        if (!isRecord(block) || typeof block.type !== 'string') throw new ModelRequestError(`Invalid response: content[${i}] is malformed`);
        if (block.type === 'text') {
          if (typeof block.text !== 'string') throw new ModelRequestError(`Invalid response: content[${i}].text must be text`);
          texts.push(block.text);
        } else if (block.type === 'tool_use') {
          if (typeof block.id !== 'string' || typeof block.name !== 'string') throw new ModelRequestError(`Invalid response: content[${i}] tool_use is malformed`);
          toolCalls.push({ id: block.id, name: block.name, args: jsonValue(block.input, `tool ${block.name} input`) });
        }
      }
      const rawUsage = isRecord(raw.usage) ? raw.usage : {};
      return { text: texts.join(''), toolCalls, usage: usage(rawUsage.input_tokens, rawUsage.output_tokens), finishReason: raw.stop_reason };
    },
  };
}

function anthropicMessage(message: ModelMessage) {
  if (message.role === 'tool') {
    if (!message.toolCallId) throw new ModelRequestError('Invalid request: tool message requires toolCallId');
    return { role: 'user', content: [{ type: 'tool_result', tool_use_id: message.toolCallId, content: message.content }] };
  }
  if (message.role === 'assistant') return { role: 'assistant', content: [...(message.content ? [{ type: 'text', text: message.content }] : []), ...(message.toolCalls ?? []).map(call => ({ type: 'tool_use', id: call.id, name: call.name, input: call.args }))] };
  return { role: 'user', content: [...(message.content ? [{ type: 'text', text: message.content }] : []), ...(message.images ?? []).map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.base64 } }))] };
}

function isRecord(value: unknown): value is Record<string, any> { return !!value && typeof value === 'object' && !Array.isArray(value); }
