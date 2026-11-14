import { chromium, type Browser } from 'playwright';
import type { GroupDefinition } from '../domain/definitions.js';
import { GroupSession, type SessionHooks, type SessionSnapshot } from './session.js';

export class BrowserPool {
  private readonly groups = new Set<GroupSession>();
  private closed = false;

  private constructor(private readonly browser: Browser) {}

  static async launch(options: { headed: boolean }): Promise<BrowserPool> {
    return new BrowserPool(await chromium.launch({ headless: !options.headed }));
  }

  async openGroup(group: GroupDefinition, snapshot: SessionSnapshot, hooks: SessionHooks = {}): Promise<GroupSession> {
    if (this.closed) throw new Error('Browser pool is closed');
    const session = await GroupSession.create(this.browser, group, snapshot, hooks);
    this.groups.add(session);
    return session;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const session of this.groups) await session.close();
    this.groups.clear();
    await this.browser.close();
  }
}
