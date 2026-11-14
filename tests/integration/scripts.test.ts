import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CaseContext } from '../../src/domain/execution.js';
import type { ProjectDefinition } from '../../src/domain/definitions.js';
import { runFixedScript } from '../../src/scripts/loader.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { temporaryProject } from '../support/project.js';

const projects: Array<Awaited<ReturnType<typeof temporaryProject>>> = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((project) => project.dispose()));
});

async function scriptProject(): Promise<{ root: string; project: ProjectDefinition }> {
  const temporary = await temporaryProject();
  projects.push(temporary);
  await mkdir(join(temporary.root, 'scripts', 'fixed'), { recursive: true });
  await writeFile(join(temporary.root, 'scripts', 'fixed', 'helper.ts'), "export const customerId = 'old-customer';\n");
  await writeFile(join(temporary.root, 'scripts', 'fixed', 'prepare.ts'), `
import type { CaseContext, Json } from 'autotest/runtime';
import { customerId } from './helper.js';
export default async function (_ctx: CaseContext, _args: Record<string, Json>): Promise<Json> {
  return { id: customerId };
}
`);
  const project = { root: temporary.root, baseURL: 'http://localhost:3000', cases: { c: { id: 'c', name: 'Case', enabled: true, mode: 'natural', description: 'run', beforeEach: [{ ref: 'scripts/fixed/prepare.ts' }], cleanup: [], allowReplaySideEffects: false } }, groups: {}, models: {}, maxGroups: 1, maxCases: 1, timeouts: {}, execution: { agent: { maxTurns: 60, maxOutputTokens: 2400 }, model: { assertionOutputTokens: 800, diagnosisOutputTokens: 1000, retryAttempts: 3, retryInitialDelayMs: 250 }, observation: { maxElements: 300, maxFrames: 50 } }, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } } as ProjectDefinition;
  return { root: temporary.root, project };
}

function context(signal = new AbortController().signal): CaseContext {
  return {
    context: {} as CaseContext['context'], page: {} as CaseContext['page'], runId: 'run-1', executionId: 'execution-1', pageId: 'page-1',
    vars: {}, groupVars: {}, signal,
    tools: { execute: async () => null }, assert: async () => ({ status: 'passed', evidence: null }),
    handoff: async () => undefined, emit: () => undefined,
  };
}

describe('fixed script snapshots', () => {
  it.each([
    ['component', 'component.tsx'],
    ['folder', 'folder/index.ts'],
    ['javascript.js', 'javascript.js'],
  ])('resolves %s to its existing local source', async (specifier, file) => {
    const { root, project } = await scriptProject();
    await mkdir(join(root, 'scripts', 'fixed', 'folder'), { recursive: true });
    await writeFile(join(root, 'scripts', 'fixed', file), "export const value = 'resolved';");
    await writeFile(join(root, 'scripts', 'fixed', 'prepare.ts'), `import { value } from './${specifier}'; export default () => value;`);
    const snapshot = await createSnapshot(project, 'run-resolve');
    await expect(runFixedScript(snapshot, 'scripts/fixed/prepare.ts', context())).resolves.toBe('resolved');
  });

  it('does not invoke the script when cancellation occurs during module loading', async () => {
    const { root, project } = await scriptProject();
    let loaded!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { loaded = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const globals = globalThis as typeof globalThis & { __autotestLoadGate?: () => Promise<void> };
    globals.__autotestLoadGate = async () => { loaded(); await gate; };
    await writeFile(join(root, 'scripts', 'fixed', 'prepare.ts'), `await (globalThis as any).__autotestLoadGate(); export default (ctx: any) => { ctx.vars.invoked = true; return null; };`);
    try {
      const snapshot = await createSnapshot(project, 'run-load-abort');
      const controller = new AbortController();
      const ctx = context(controller.signal);
      const execution = runFixedScript(snapshot, 'scripts/fixed/prepare.ts', ctx);
      await started;
      controller.abort();
      release();
      await expect(execution).rejects.toMatchObject({ name: 'AbortError' });
      expect(ctx.vars).not.toHaveProperty('invoked');
    } finally {
      release();
      delete globals.__autotestLoadGate;
    }
  });

  it('rejects a Page representative because class instances are not JSON data', async () => {
    const { root, project } = await scriptProject();
    await writeFile(join(root, 'scripts', 'fixed', 'prepare.ts'), 'export default (ctx: any) => ctx.page;');
    const snapshot = await createSnapshot(project, 'run-page');
    // A Page is a class instance; this representative isolates the prototype
    // rejection rule without requiring a browser process or relying on cycles.
    class PageRepresentative { url() { return 'about:blank'; } }
    const ctx = context();
    ctx.page = new PageRepresentative() as unknown as CaseContext['page'];
    await expect(runFixedScript(snapshot, 'scripts/fixed/prepare.ts', ctx)).rejects.toThrow(/not JSON serializable at \$/);
  });

  it('executes the snapshotted dependency bytes after the project helper changes', async () => {
    const { root, project } = await scriptProject();
    const first = await createSnapshot(project, 'run-1');
    const firstHash = first.hash;

    await writeFile(join(root, 'scripts', 'fixed', 'helper.ts'), "export const customerId = 'new-customer';\n");
    const oldValue = await runFixedScript(first, 'scripts/fixed/prepare.ts', context());
    const second = await createSnapshot(project, 'run-2');
    const newValue = await runFixedScript(second, 'scripts/fixed/prepare.ts', context());

    expect(oldValue).toEqual({ id: 'old-customer' });
    expect(newValue).toEqual({ id: 'new-customer' });
    expect(second.hash).not.toBe(firstHash);
    await expect(readFile(join(root, '.autotest', 'runs', 'run-1', 'snapshot', 'scripts', 'fixed', 'helper.ts'), 'utf8'))
      .resolves.toContain('old-customer');
  });

  it('rejects values that cannot be represented as JSON', async () => {
    const { project } = await scriptProject();
    await writeFile(join(project.root, 'scripts', 'fixed', 'prepare.ts'), 'export default () => { const cycle: any = {}; cycle.self = cycle; return cycle; };');
    const snapshot = await createSnapshot(project, 'run-json');
    await expect(runFixedScript(snapshot, 'scripts/fixed/prepare.ts', context())).rejects.toThrow(/JSON|serializ/i);
  });

  it('preserves the script reference and execution phase in errors', async () => {
    const { project } = await scriptProject();
    await writeFile(join(project.root, 'scripts', 'fixed', 'prepare.ts'), "export default () => { throw new Error('script failure'); };");
    const snapshot = await createSnapshot(project, 'run-error');
    await expect(runFixedScript(snapshot, 'scripts/fixed/prepare.ts', context())).rejects.toThrow(/execute phase failed for scripts\/fixed\/prepare\.ts/i);
  });

  it('passes arguments and saves a frozen JSON result into the case variables', async () => {
    const { project } = await scriptProject();
    await writeFile(join(project.root, 'scripts', 'fixed', 'prepare.ts'), 'export default (_ctx: unknown, args: Record<string, unknown>) => ({ id: args.id });');
    const snapshot = await createSnapshot(project, 'run-save-as');
    const ctx = context();

    const result = await runFixedScript(snapshot, { ref: 'scripts/fixed/prepare.ts', args: { id: 'customer-42' }, saveAs: 'customer' }, ctx);

    expect(result).toEqual({ id: 'customer-42' });
    expect(ctx.vars.customer).toEqual({ id: 'customer-42' });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects when the case signal aborts during script execution', async () => {
    const { project } = await scriptProject();
    await writeFile(join(project.root, 'scripts', 'fixed', 'prepare.ts'), `export default (ctx: { signal: AbortSignal }) => new Promise((resolve) => ctx.signal.addEventListener('abort', () => resolve(null)));`);
    const snapshot = await createSnapshot(project, 'run-abort');
    const controller = new AbortController();
    const execution = runFixedScript(snapshot, 'scripts/fixed/prepare.ts', context(controller.signal));
    setTimeout(() => controller.abort(), 20);

    await expect(execution).rejects.toMatchObject({ name: 'AbortError' });
  });
});
