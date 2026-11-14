import type { Json } from './definitions.js';
import type { Usage } from './execution.js';

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolCalls?: { id: string; name: string; args: Json }[];
  images?: { mimeType: 'image/png' | 'image/jpeg'; base64: string }[];
}
export interface ToolDefinition { name: string; description: string; parameters: Json }
export interface ModelRequest { messages: ModelMessage[]; tools: ToolDefinition[]; signal: AbortSignal; maxOutputTokens: number }
export interface ModelReply { text: string; toolCalls: { id: string; name: string; args: Json }[]; usage: Usage; finishReason: string }
export interface ModelAdapter {
  capabilities: { tools: boolean; vision: boolean };
  complete(request: ModelRequest): Promise<ModelReply>;
}
