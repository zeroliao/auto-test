import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { RuntimeEvent } from '../domain/execution.js';

// Runtime composition can share a run directory through multiple EventStore instances.
const pendingWrites = new Map<string, Promise<void>>();

export class EventStore {
  private readonly file: string;

  constructor(private readonly runDir: string, private readonly options: { secrets?: readonly string[] } = {}) { this.file = resolve(runDir, 'events.ndjson'); }

  async append(event: Omit<RuntimeEvent, 'seq'> | RuntimeEvent): Promise<RuntimeEvent> {
    const write = (pendingWrites.get(this.file) ?? Promise.resolve()).then(async () => {
      await mkdir(this.runDir, { recursive: true });
      const events = await this.read();
      const seq = Math.max(0, ...events.map((item) => item.seq)) + 1;
      const stored = redactKnownSecrets({ ...event, seq }, this.options.secrets) as RuntimeEvent;
      await appendFile(this.file, `${JSON.stringify(stored)}\n`, 'utf8');
      return stored;
    });
    const tail = write.then(() => undefined, () => undefined);
    pendingWrites.set(this.file, tail);
    void tail.then(() => { if (pendingWrites.get(this.file) === tail) pendingWrites.delete(this.file); });
    return write;
  }

  async readAfter(seq: number): Promise<RuntimeEvent[]> {
    await pendingWrites.get(this.file);
    return (await this.read()).filter((event) => event.seq > seq);
  }

  private async read(): Promise<RuntimeEvent[]> {
    try { return (await readFile(this.file, 'utf8')).split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as RuntimeEvent); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }

}

export function redactKnownSecrets<T>(value: T, secrets: readonly string[] = []): T {
  const keys = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length);
  const redact = (text: string): string => keys.reduce((result, secret) => result.split(secret).join('[REDACTED]'), text);
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return redact(item);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [redact(key), walk(entry)]));
    return item;
  };
  return walk(value) as T;
}
