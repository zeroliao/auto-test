import type { Browser, BrowserContext, Page } from 'playwright';
import type { GroupDefinition } from '../domain/definitions.js';

export interface SessionHooks {
  videoDir?: string;
  onContextCreated?: (context: BrowserContext, ownerId?: string) => Promise<void>;
  onPageCreated?: (page: Page, executionId?: string) => Promise<void>;
  beforePageClose?: (page: Page, executionId?: string) => Promise<void>;
  beforeContextClose?: (context: BrowserContext, executionId?: string) => Promise<void>;
  afterContextClose?: (context: BrowserContext, executionId?: string) => Promise<void>;
}

export interface CaseSession {
  context: BrowserContext;
  page: Page;
  ownsContext: boolean;
  close(): Promise<void>;
}

export interface SessionSnapshot { baseURL?: string }

type StorageEntry = { origin: string; values: Record<string, string> };
type PopupTree = Map<Page, Set<Page>>;

function originOf(url: string): string | undefined {
  try { return new URL(url).origin; } catch { return undefined; }
}

function trackPopupTree(page: Page, tree: PopupTree): void {
  page.on('popup', (popup) => {
    const children = tree.get(page) ?? new Set<Page>();
    children.add(popup);
    tree.set(page, children);
    trackPopupTree(popup, tree);
  });
}

async function closePageTree(page: Page, tree: PopupTree, hooks: SessionHooks, executionId?: string): Promise<void> {
  for (const child of tree.get(page) ?? []) await closePageTree(child, tree, hooks, executionId);
  try { await hooks.beforePageClose?.(page, executionId); } catch { /* Cleanup must continue after artifact hook errors. */ }
  try { if (!page.isClosed()) await page.close(); } catch { /* The browser may already have closed the page. */ }
}

export class GroupSession {
  private readonly cases = new Set<CaseSession>();
  private readonly storage = new Map<string, Record<string, string>>();
  private readonly hooks: SessionHooks;
  private closed = false;
  private setupClosePromise?: Promise<void>;
  private readonly setupPopupTree: PopupTree = new Map();

  private constructor(private readonly browser: Browser, readonly group: GroupDefinition, readonly setupContext: BrowserContext, readonly setupPage: Page, hooks: SessionHooks = {}) {
    this.hooks = hooks;
    trackPopupTree(setupPage, this.setupPopupTree);
  }

  static async create(browser: Browser, group: GroupDefinition, snapshot: SessionSnapshot, hooks: SessionHooks = {}): Promise<GroupSession> {
    void snapshot;
    const context = await browser.newContext(group.video && hooks.videoDir ? { recordVideo: { dir: hooks.videoDir } } : {});
    try { await hooks.onContextCreated?.(context, group.id); } catch { /* Artifact collection must not prevent session startup. */ }
    const page = await context.newPage();
    try { await hooks.onPageCreated?.(page); } catch { /* Artifact collection must not prevent session startup. */ }
    return new GroupSession(browser, group, context, page, hooks);
  }

  async openCase(executionId: string): Promise<CaseSession> {
    if (this.closed) throw new Error(`Group session '${this.group.id}' is closed`);
    await this.captureSessionStorage();
    await this.closeSetupPage();
    const ownsContext = this.group.session === 'isolated';
    const context = ownsContext ? await this.browser.newContext(this.group.video && this.hooks.videoDir ? { recordVideo: { dir: this.hooks.videoDir } } : {}) : this.setupContext;
    if (ownsContext) try { await this.hooks.onContextCreated?.(context, executionId); } catch { /* Artifact collection must not prevent session startup. */ }
    const page = await context.newPage();
    try { await this.hooks.onPageCreated?.(page, executionId); } catch { /* Artifact collection must not prevent session startup. */ }
    if (this.storage.size) {
      const entries = [...this.storage].map(([origin, values]) => ({ origin, values: { ...values } }));
      await page.addInitScript((snapshotEntries: StorageEntry[]) => {
        for (const entry of snapshotEntries) {
          if (location.origin !== entry.origin) continue;
          for (const [key, value] of Object.entries(entry.values)) {
            if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
          }
        }
      }, entries);
    }
    const popupTree: PopupTree = new Map();
    trackPopupTree(page, popupTree);
    let caseClosed = false;
    const session: CaseSession = {
      context, page, ownsContext,
      async close() {
        if (caseClosed) return;
        caseClosed = true;
        await closePageTree(page, popupTree, thisHooks, executionId);
        if (ownsContext) {
          try { await thisHooks.beforeContextClose?.(context, executionId); } catch { /* Hook failures never block cleanup. */ }
          try { await context.close(); } catch { /* Already closed. */ }
          try { await thisHooks.afterContextClose?.(context, executionId); } catch { /* Hook failures never block cleanup. */ }
        }
        cases.delete(session);
      },
    };
    const cases = this.cases;
    const thisHooks = this.hooks;
    this.cases.add(session);
    return session;
  }

  private async captureSessionStorage(): Promise<void> {
    const configured = this.group.sessionStorage;
    if (!configured.length) return;
    const pages = new Set<Page>([this.setupPage]);
    if (this.group.session === 'shared') for (const session of this.cases) pages.add(session.page);
    for (const entry of configured) {
      const expectedOrigin = originOf(entry.origin);
      if (!expectedOrigin) continue;
      for (const page of pages) {
        for (const frame of page.frames()) {
          if (originOf(frame.url()) !== expectedOrigin) continue;
          try {
            const values = await frame.evaluate((keys) => Object.fromEntries(keys.flatMap((key) => {
              const value = sessionStorage.getItem(key);
              return value === null ? [] : [[key, value]];
            })), entry.keys);
            if (Object.keys(values).length) this.storage.set(expectedOrigin, { ...(this.storage.get(expectedOrigin) ?? {}), ...values });
          } catch { /* Cross-origin and transient frames are not readable; try again on a later case. */ }
        }
      }
    }
  }

  private closeSetupPage(): Promise<void> {
    this.setupClosePromise ??= Promise.resolve().then(async () => {
      await closePageTree(this.setupPage, this.setupPopupTree, this.hooks);
      if (this.group.session === 'isolated') {
        try { await this.hooks.beforeContextClose?.(this.setupContext); } catch { /* Cleanup must continue after artifact hook errors. */ }
        try { await this.setupContext.close(); } catch { /* Already closed. */ }
        try { await this.hooks.afterContextClose?.(this.setupContext); } catch { /* Cleanup must continue after artifact hook errors. */ }
      }
    });
    return this.setupClosePromise;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const session of [...this.cases]) await session.close();
    await this.closeSetupPage();
    if (this.group.session === 'shared') {
      try { await this.hooks.beforeContextClose?.(this.setupContext); } catch { /* Hook failures never block cleanup. */ }
      try { await this.setupContext.close(); } catch { /* Already closed. */ }
      try { await this.hooks.afterContextClose?.(this.setupContext); } catch { /* Hook failures never block cleanup. */ }
    }
    this.storage.clear();
  }
}
