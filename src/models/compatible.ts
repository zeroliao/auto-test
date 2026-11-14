import type { ModelAdapter, ModelMessage, ModelReply, ModelRequest } from '../domain/model.js';
import { jsonValue, postJson, type AdapterConfig, type Env, usage, ModelRequestError } from './shared.js';

export function createCompatibleAdapter(config: AdapterConfig, env: Env): ModelAdapter {
  return {
    capabilities: { tools: true, vision: true },
    async complete(request) {
      const body = {
        model: config.model,
        messages: request.messages.map(compatibleMessage),
        ...(request.tools.length ? { tools: request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) } : {}),
        max_tokens: request.maxOutputTokens,
      };
      const raw = await postJson(config, env, request, 'chat/completions', {}, body);
      if (!isRecord(raw) || !Array.isArray(raw.choices) || !isRecord(raw.choices[0]) || !isRecord(raw.choices[0].message)) throw new ModelRequestError('Invalid response: expected chat completion choice and message');
      const choice = raw.choices[0];
      const message = choice.message;
      if (message.content !== null && message.content !== undefined && typeof message.content !== 'string') throw new ModelRequestError('Invalid response: message content must be text or null');
      const toolCalls = parseCompatibleTools(message.tool_calls);
      return { text: message.content ?? '', toolCalls, usage: usage(isRecord(raw.usage) ? raw.usage.prompt_tokens : undefined, isRecord(raw.usage) ? raw.usage.completion_tokens : undefined), finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : 'unknown' };
    },
  };
}

function compatibleMessage(message: ModelMessage) {
  if (message.role === 'tool') {
    if (!message.toolCallId) throw new ModelRequestError('Invalid request: tool message requires toolCallId');
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  }
  if (message.role === 'assistant') return { role: 'assistant', content: message.content || null, ...(message.toolCalls ? { tool_calls: message.toolCalls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) } : {}) };
  if (message.images?.length) return { role: message.role, content: [{ type: 'text', text: message.content }, ...message.images.map(image => ({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.base64}` } }))] };
  return { role: message.role, content: message.content };
}

function parseCompatibleTools(raw: unknown): ModelReply['toolCalls'] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new ModelRequestError('Invalid response: tool_calls must be an array');
  return raw.map((item, index) => {
    if (!isRecord(item) || typeof item.id !== 'string' || !isRecord(item.function) || typeof item.function.name !== 'string' || typeof item.function.arguments !== 'string') throw new ModelRequestError(`Invalid response: tool_calls[${index}] is malformed`);
    let args: unknown;
    try { args = JSON.parse(item.function.arguments); } catch { throw new ModelRequestError(`Invalid tool arguments for ${item.function.name}: expected JSON`); }
    return { id: item.id, name: item.function.name, args: jsonValue(args, `tool ${item.function.name} arguments`) };
  });
}

function isRecord(value: unknown): value is Record<string, any> { return !!value && typeof value === 'object' && !Array.isArray(value); }
