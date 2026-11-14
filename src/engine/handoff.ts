import { randomUUID } from 'node:crypto';

export interface HandoffRequest {
  runId: string; executionId: string; pageId: string; reason: string; timeoutMs: number; signal?: AbortSignal;
}
export interface HandoffEntry extends Omit<HandoffRequest, 'signal'> { id: string; status: 'waiting' | 'resumed' | 'cancelled' | 'timedOut'; createdAt: string }
type Waiting = { entry: HandoffEntry; finish: (error?: Error) => void; timer: ReturnType<typeof setTimeout>; removeAbort?: () => void };

export class HandoffRegistry {
  private readonly entries = new Map<string, Waiting>();
  private readonly history = new Map<string, HandoffEntry>();
  async wait(request: HandoffRequest): Promise<void> {
    if (request.signal?.aborted) throw abortError(request.signal.reason);
    const id = randomUUID();
    const { signal: _signal, ...publicRequest } = request;
    const entry: HandoffEntry = { ...publicRequest, id, status: 'waiting', createdAt: new Date().toISOString() };
    return new Promise<void>((resolve, reject) => {
      const waiting: Waiting = {
        entry,
        timer: setTimeout(() => { entry.status = 'timedOut'; this.finish(id, new Error('Handoff timed out')); }, request.timeoutMs),
        finish: (error) => error ? reject(error) : resolve(),
      };
      if (request.signal) {
        const abort = () => { entry.status = 'cancelled'; this.finish(id, abortError(request.signal?.reason)); };
        request.signal.addEventListener('abort', abort, { once: true });
        waiting.removeAbort = () => request.signal?.removeEventListener('abort', abort);
      }
      this.entries.set(id, waiting);
      this.history.set(id, entry);
    });
  }
  resume(id: string): void {
    const item = this.entries.get(id);
    if (!item) throw new Error(`Handoff '${id}' was not found or has completed`);
    item.entry.status = 'resumed'; this.finish(id);
  }
  cancel(id: string): void {
    const item = this.entries.get(id);
    if (!item) throw new Error(`Handoff '${id}' was not found or has completed`);
    item.entry.status = 'cancelled'; this.finish(id, new Error('Handoff cancelled'));
  }
  list(): HandoffEntry[] { return [...this.history.values()].map((entry) => ({ ...entry })); }
  private finish(id: string, error?: Error): void {
    const item = this.entries.get(id);
    if (!item) return;
    clearTimeout(item.timer); item.removeAbort?.(); this.entries.delete(id); item.finish(error);
  }
}

function abortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  const error = new Error(reason === undefined ? 'Operation cancelled' : String(reason)); error.name = 'AbortError'; return error;
}
