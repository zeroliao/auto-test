import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page, Video } from 'playwright';
import type { CaseResult, GroupIssue, RuntimeEvent, Status } from '../domain/execution.js';
import type { SessionHooks } from '../browser/session.js';
import type { EventStore } from './events.js';
import { redactKnownSecrets } from './events.js';

export interface PageOwnership { ownerId: string; pageId: string; startedAt: string; endedAt?: string }
interface PageState { mapping: PageOwnership; video: Video | null }
interface ContextArtifacts {
  id: string; ownerId: string; tracePath: string; pages: Map<Page, PageState>;
  artifacts: Map<string, string[]>; groupFailed: boolean; traceStarted: boolean; traceStopped: boolean; closeCollected: boolean;
  sensitive?: boolean;
  stopTracePromise?: Promise<void>;
  finishPromise?: Promise<Map<string, string[]>>;
}
export interface ArtifactOptions { secrets?: readonly string[]; events?: EventStore; runId?: string }

export class ArtifactManager {
  private readonly contexts = new Map<BrowserContext, ContextArtifacts>();
  private readonly outcomes = new Map<string, Status>();
  readonly errors: Array<{ ownerId?: string; message: string }> = [];
  private readonly artifactsDir: string;
  constructor(private readonly runDir: string, private readonly options: ArtifactOptions = {}) { this.artifactsDir = join(runDir, 'artifacts'); }

  async start(context: BrowserContext, ownerId: string): Promise<void> {
    if (this.contexts.has(context)) return;
    const id = randomUUID();
    const state: ContextArtifacts = { id, ownerId, tracePath: join(this.artifactsDir, `${id}-trace.zip`), pages: new Map(), artifacts: new Map(), groupFailed: false, traceStarted: false, traceStopped: false, closeCollected: false };
    this.contexts.set(context, state);
    try { await mkdir(this.artifactsDir, { recursive: true }); await context.tracing.start({ screenshots: true, snapshots: true, sources: true }); state.traceStarted = true; }
    catch (error) { await this.recordError(ownerId, error); }
  }

  hooks(ownerId: string, options: { video?: boolean; sensitive?: boolean } = {}): SessionHooks {
    if (options.sensitive) return {};
    const videoDir = options.video ? join(this.artifactsDir, '.video-tmp', randomUUID()) : undefined;
    return {
      ...(videoDir ? { videoDir } : {}),
      onContextCreated: (context, id) => this.start(context, id || ownerId),
      onPageCreated: async (page, executionId) => { this.trackPage(page, executionId || ownerId); },
      beforePageClose: async (page, executionId) => {
        const state = this.contexts.get(page.context());
        const item = state && this.trackPage(page, executionId || ownerId);
        if (!state || !item) return;
        const key = item.mapping.ownerId;
        if (!state.sensitive && isFailure(this.outcomes.get(key)) && !page.isClosed()) {
          try { const screenshot = join(this.artifactsDir, `${item.mapping.pageId}-failure.png`); await page.screenshot({ path: screenshot, fullPage: true, timeout: 3000 }); this.addArtifact(state, key, screenshot); }
          catch (error) { await this.recordError(key, error); }
        }
        item.mapping.endedAt ??= new Date().toISOString();
      },
      beforeContextClose: async (context) => { await this.stopTrace(context); },
      afterContextClose: async (context) => { await this.collectVideos(context); },
    };
  }

  async suppress(context: BrowserContext): Promise<void> {
    const state = this.contexts.get(context);
    if (!state) return;
    state.sensitive = true;
    await this.stopTrace(context);
    await rm(state.tracePath, { force: true });
    for (const paths of state.artifacts.values()) for (const path of paths) await rm(join(this.runDir, path), { force: true });
    state.artifacts.clear();
  }

  recordResult(ownerId: string, status: Status): void { this.outcomes.set(ownerId, status); }
  recordGroupIssue(context: BrowserContext, issue: GroupIssue): void { const state = this.contexts.get(context); if (state) { state.groupFailed = true; state.ownerId = issue.groupId; } }
  ownership(context: BrowserContext): PageOwnership[] { return [...(this.contexts.get(context)?.pages.values() ?? [])].map(({ mapping }) => ({ ...mapping })); }

  async finish(context: BrowserContext, results: readonly CaseResult[] | Map<string, string[]>): Promise<Map<string, string[]>> {
    const state = this.contexts.get(context);
    if (!state || state.sensitive) return new Map();
    if (results instanceof Map) for (const [owner, paths] of results) for (const path of paths) this.addRelative(state, owner, path);
    else for (const result of results) { this.recordResult(result.executionId, result.status); for (const path of result.artifacts) this.addRelative(state, result.executionId, path); }
    state.finishPromise ??= (async () => {
      await this.stopTrace(context);
      const owners = new Set([...state.pages.values()].map((item) => item.mapping.ownerId));
      const failed = [...owners].filter((owner) => isFailure(this.outcomes.get(owner)));
      if (state.groupFailed || failed.length) {
        if (state.traceStarted && state.traceStopped) {
          for (const owner of failed) this.addArtifact(state, owner, state.tracePath);
          if (state.groupFailed) this.addArtifact(state, state.ownerId, state.tracePath);
          try {
            const metadata = join(this.artifactsDir, `${state.id}-ownership.json`);
            await writeFile(metadata, JSON.stringify(redactKnownSecrets(this.ownership(context), this.options.secrets), null, 2), 'utf8');
            for (const owner of [...failed, ...(state.groupFailed ? [state.ownerId] : [])]) this.addArtifact(state, owner, metadata);
          } catch (error) { await this.recordError(state.ownerId, error); }
        }
      } else await rm(state.tracePath, { force: true }).catch((error) => this.recordError(state.ownerId, error));
      for (const owner of owners) if (!state.artifacts.has(owner)) state.artifacts.set(owner, []);
      return new Map([...state.artifacts].map(([owner, paths]) => [owner, [...paths]]));
    })();
    return state.finishPromise;
  }

  private trackPage(page: Page, ownerId: string): PageState | undefined {
    const state = this.contexts.get(page.context());
    if (!state) return undefined;
    const existing = state.pages.get(page);
    if (existing) return existing;
    const item: PageState = { mapping: { ownerId, pageId: randomUUID(), startedAt: new Date().toISOString() }, video: page.video() };
    state.pages.set(page, item);
    page.on('popup', (popup) => { this.trackPage(popup, ownerId); });
    page.once('close', () => { item.mapping.endedAt ??= new Date().toISOString(); });
    return item;
  }

  private async stopTrace(context: BrowserContext): Promise<void> {
    const state = this.contexts.get(context);
    if (!state || !state.traceStarted) return;
    state.stopTracePromise ??= (async () => {
      try {
        await context.tracing.stop(state.sensitive ? undefined : { path: state.tracePath });
        state.traceStopped = true;
      } catch (error) { state.traceStarted = false; await this.recordError(state.ownerId, error); }
    })();
    await state.stopTracePromise;
  }

  private async collectVideos(context: BrowserContext): Promise<void> {
    const state = this.contexts.get(context);
    if (!state || state.closeCollected) return;
    state.closeCollected = true;
    for (const [page, item] of state.pages) {
      void page;
      if (!item.video) continue;
      try { if (state.sensitive) { await item.video.delete(); continue; } const source = await item.video.path(); const destination = join(this.artifactsDir, `${item.mapping.pageId}.webm`); await copyFile(source, destination); this.addArtifact(state, item.mapping.ownerId, destination); await item.video.delete(); }
      catch (error) { await this.recordError(item.mapping.ownerId, error); }
    }
  }

  private addArtifact(state: ContextArtifacts, ownerId: string, path: string): void { this.addRelative(state, ownerId, relative(this.runDir, path).replaceAll('\\', '/')); }
  private addRelative(state: ContextArtifacts, ownerId: string, path: string): void { const paths = state.artifacts.get(ownerId) ?? []; if (!paths.includes(path)) paths.push(path); state.artifacts.set(ownerId, paths); }
  private async recordError(ownerId: string | undefined, error: unknown): Promise<void> {
    const message = redactKnownSecrets(error instanceof Error ? error.message : String(error), this.options.secrets);
    this.errors.push({ ownerId, message });
    const event: Omit<RuntimeEvent, 'seq'> = { runId: this.options.runId ?? '', at: new Date().toISOString(), type: 'artifact.error', data: { ownerId: ownerId ?? '', message } };
    try { await this.options.events?.append(event); } catch { /* Collection diagnostics cannot interrupt cleanup. */ }
  }
}
function isFailure(status: Status | undefined): boolean { return status !== undefined && status !== 'passed' && status !== 'skipped'; }
