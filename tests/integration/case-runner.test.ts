import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { CaseContext } from '../../src/domain/execution.js';
import type { CaseDefinition, Json, ProjectDefinition } from '../../src/domain/definitions.js';
import type { CaseRunnerDependencies } from '../../src/engine/case-runner.js';
import { createTools } from '../../src/browser/tools.js';
import { executeReplayProgram } from '../../src/scripts/replay.js';
import { runStep } from '../../src/engine/step-runner.js';
import { runCase } from '../../src/engine/case-runner.js';
import { summarizeRun } from '../../src/reports/result.js';
import { runFixedScript } from '../../src/scripts/loader.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { temporaryProject } from '../support/project.js';

let browser: Browser;
let page: Page;
const events: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage();
  await page.setContent('<main><h1>Welcome</h1><label>Code <input value="ready"></label><button>Save</button></main>');
});
afterAll(async () => { await browser?.close(); });

function context(signal = new AbortController().signal): CaseContext {
  return {
    context: page.context(), page, runId: 'run-1', executionId: 'exec-1', pageId: 'page-1',
    vars: {}, groupVars: {}, signal, tools: { execute: async () => null },
    assert: async () => ({ status: 'pending', evidence: null }), handoff: async () => undefined,
    emit: () => undefined,
  };
}

const definition = (overrides: Partial<CaseDefinition> = {}): CaseDefinition => ({
  id: 'case-1', name: 'Case', enabled: true, mode: 'steps', steps: [], beforeEach: [], cleanup: [],
  allowReplaySideEffects: false, ...overrides,
} as CaseDefinition);

function dependencies(ctx = context()): CaseRunnerDependencies {
  return {
    context: ctx,
    runFixedScript: async (_ref: string | { ref: string; args?: Record<string, Json>; saveAs?: string }, _ctx: CaseContext) => null as Json,
    runAgent: undefined,
    assertSemantic: undefined,
    cleanupTimeoutMs: 100,
    now: (() => { let t = 0; return () => ++t; })(),
    id: () => 'exec-1',
    groupId: 'group-1',
  };
}

describe('case runner', () => {
  it('does not count time spent in handoff toward the case timeout', async () => {
    const ctx = context();
    ctx.handoff = async () => new Promise((resolve) => setTimeout(resolve, 40));
    const result = await runCase(definition({
      mode: 'natural', description: 'complete the operation', timeoutMs: 20,
    }), { mode: 'model' }, {
      ...dependencies(ctx),
      runAgent: async (_instruction, target) => {
        await target.handoff('wait for external confirmation');
        return null;
      },
    });

    expect(result.status).toBe('passed');
    expect(result.reason).toBeUndefined();
  });

  it('redacts an unmarked password operation and preserves its input options', async () => {
    const testPage = await browser.newPage();
    const ctx = { ...context(), page: testPage, context: testPage.context() };
    await testPage.setContent('<input type="password" id="credential">');
    ctx.tools = createTools(ctx);
    const secret = 'fixture-literal-password';
    const result = await runCase(definition({ steps: [{ type: 'ai', instruction: 'fill fixture password' }] }), { mode: 'model' }, {
      ...dependencies(ctx),
      runAgent: async (_instruction, target) => target.tools.execute({ op: 'type', target: { element: { by: 'css', value: '#credential' } }, value: secret, clear: true, blur: true }),
    });
    expect(result.operationRecord?.operations[0]?.action).toMatchObject({
      op: 'unsupported', actionName: 'type', reason: 'secret input has no safe variable reference', clear: true, blur: true,
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    await testPage.close();
  });

  it('keeps each foreach outcome independent and stops the replay program after a failed row', async () => {
    const ctx = context();
    const failed = await runCase(definition({ steps: [{ type: 'foreach', items: ['failed', 'pending'], as: 'item',
      onError: 'continue', steps: [{ type: 'case', ref: 'child' }] }] }), { mode: 'model' }, {
      ...dependencies(ctx),
      runChild: async (_step, target) => ({ ...await runCase(definition({ id: 'child' }), { mode: 'model' }, dependencies(target)),
        status: target.vars.item === 'failed' ? 'failed' : 'pending' }),
    });
    expect(failed.status).toBe('failed');
    expect(failed.iterations?.map(row => row.status)).toEqual(['failed', 'failed', 'pending', 'pending']);
    let started = 0;
    const replay = await runCase(definition({ steps: [{ type: 'script', ref: 'generated' }] }), { mode: 'replay' }, {
      ...dependencies(ctx),
      runChild: async () => { started++; return { ...failed, iterations: undefined }; },
      runFixedScript: async (_ref, target) => {
        await executeReplayProgram(target, [
          { type: 'workflow', step: { type: 'foreach', items: [1, 2], as: 'item', steps: [{ type: 'case', ref: 'child' }] } },
          { type: 'ai', reason: 'test', instruction: 'must not run' },
        ]);
        return null;
      },
    });
    expect(started).toBe(1);
    expect(replay.status).toBe('failed');
  });

  it('passes deterministic assertions with observed values and expectations', async () => {
    const ctx = context();
    await expect(runStep({ type: 'assert', kind: 'text', text: 'Welcome', state: 'visible' }, ctx, dependencies(ctx))).resolves.toMatchObject({ status: 'passed', evidence: { expected: expect.anything(), observed: expect.anything() } });
    await expect(runStep({ type: 'assert', kind: 'url', matches: 'about:blank' }, ctx, dependencies(ctx))).resolves.toMatchObject({ status: 'passed' });
    await expect(runStep({ type: 'assert', kind: 'value', target: { element: { by: 'label', value: 'Code' } }, equals: 'ready' }, ctx, dependencies(ctx))).resolves.toMatchObject({ status: 'passed' });
    await expect(runStep({ type: 'assert', kind: 'count', target: { element: { by: 'role', role: 'button', name: 'Save' } }, equals: 1 }, ctx, dependencies(ctx))).resolves.toMatchObject({ status: 'passed' });
    await expect(runStep({ type: 'assert', kind: 'state', target: { element: { by: 'role', role: 'button', name: 'Save' } }, state: 'enabled' }, ctx, dependencies(ctx))).resolves.toMatchObject({ status: 'passed' });
  });

  it('records actual mismatch evidence while redacting password values', async () => {
    const ctx = context();
    await page.setContent('<label>Password <input type="password" value="actual-secret"></label>');
    const deps = dependencies(ctx);
    deps.timeoutMs = 30;
    const result = await runStep({ type: 'assert', kind: 'value', target: { element: { by: 'label', value: 'Password' } }, equals: 'expected-secret' }, ctx, deps) as { status: string; evidence: Json };
    expect(result.status).toBe('failed');
    expect(result.evidence).toEqual({ expected: '[REDACTED]', observed: '[REDACTED]' });
    expect(JSON.stringify(result)).not.toContain('actual-secret');
    expect(JSON.stringify(result)).not.toContain('expected-secret');
  });

  it('supports hidden state and text assertions against hidden elements', async () => {
    await page.setContent('<div id="message" hidden>Saved</div><button hidden>Continue</button>');
    const ctx = context();
    const state = await runStep({ type: 'assert', kind: 'state', target: { element: { by: 'css', value: '#message' } }, state: 'hidden' }, ctx, dependencies(ctx));
    const targetedText = await runStep({ type: 'assert', kind: 'text', target: { element: { by: 'css', value: '#message' } }, text: 'Saved', state: 'hidden' }, ctx, dependencies(ctx));
    const targetlessText = await runStep({ type: 'assert', kind: 'text', text: 'Continue', state: 'hidden' }, ctx, dependencies(ctx));
    expect(state).toMatchObject({ status: 'passed' });
    expect(targetedText).toMatchObject({ status: 'passed' });
    expect(targetlessText).toMatchObject({ status: 'passed' });
  });

  it('tries the first matching targetless text assertion', async () => {
    await page.setContent('<p>Ready</p><p>Ready</p>');
    const ctx = context();
    await expect(runStep({ type: 'assert', kind: 'text', text: 'Ready', state: 'visible' }, ctx, dependencies(ctx)))
      .resolves.toMatchObject({ status: 'passed' });
  });

  it('keeps a failed assertion in the result and runs cleanup', async () => {
    events.length = 0;
    const deps = dependencies();
    deps.assertSemantic = async () => ({ status: 'failed', evidence: { observed: 'wrong' } });
    deps.runAgent = async () => null;
    deps.runFixedScript = async (ref) => { events.push(typeof ref === 'string' ? ref : ref.ref); return null; };
    const result = await runCase(definition({
      mode: 'steps', steps: [{ type: 'assert', kind: 'semantic', expected: 'expected result' }],
      cleanup: [{ ref: 'cleanup.ts' }],
    }), { mode: 'model' }, deps);
    expect(result.status).toBe('failed');
    expect(result.assertions).toHaveLength(1);
    expect(events).toEqual(['cleanup.ts']);
  });

  it('summarizes completed browser actions in Chinese when screenshot verification is unsupported', async () => {
    const deps = dependencies();
    deps.context.tools.execute = async () => ({ status: 'passed' });
    deps.runAgent = async (_instruction, ctx) => {
      await ctx.tools.execute({ op: 'navigate', url: 'https://example.test/login' });
      await ctx.tools.execute({ op: 'type', target: { element: { by: 'css', value: 'input[type=email]' } }, value: 'private@example.test' });
      await ctx.tools.execute({ op: 'type', target: { element: { by: 'css', value: 'input[type=password]' } }, value: 'private-password', secret: true });
      await ctx.tools.execute({ op: 'click', target: { element: { by: 'role', role: 'button', name: '登录' } } });
      throw new Error('Model does not support vision screenshots');
    };
    const result = await runCase(definition({
      mode: 'natural', description: '登录', expected: '进入使用记录页面',
      logging: { success: false, failure: true },
    }), { mode: 'model' }, deps);

    expect(result.status).toBe('error');
    expect(result.reason).toContain('当前模型不支持截图视觉分析');
    expect(result.executionSummary?.map(({ purpose, result: status }) => [purpose, status])).toEqual([
      ['访问页面：https://example.test/login', '通过'],
      ['在邮箱输入框中输入（内容已隐藏）', '通过'],
      ['在密码输入框中输入（内容已隐藏；此步骤无法安全回放）', '已完成（不可安全回放）'],
      ['点击“登录”按钮', '通过'],
      ['模型请求截图观察', '错误'],
    ]);
    expect(JSON.stringify(result.executionSummary)).not.toContain('private');
    expect(JSON.stringify(result.executionSummary)).not.toContain('complete case');
  });

  it('runs group and case beforeEach before case steps; script args and saveAs reach later steps', async () => {
    events.length = 0;
    const deps = dependencies();
    deps.groupBeforeEach = [{ ref: 'group.ts' }];
    deps.runFixedScript = async (ref, ctx, args) => {
      const path = typeof ref === 'string' ? ref : ref.ref;
      events.push(path);
      if (typeof ref !== 'string' && ref.saveAs) ctx.vars[ref.saveAs] = args?.value ?? null;
      return args?.value ?? null;
    };
    deps.runAgent = async (_instruction, ctx) => { events.push(String(ctx.vars.input)); return null; };
    const result = await runCase(definition({
      beforeEach: [{ ref: 'case.ts' }],
      mode: 'steps', steps: [{ type: 'script', ref: 'prepare.ts', args: { value: 'stored' }, saveAs: 'input' }, { type: 'ai', instruction: 'continue' }],
    }), { mode: 'model' }, deps);
    expect(events).toEqual(['group.ts', 'case.ts', 'prepare.ts', 'stored']);
    expect(result.status).toBe('pending');
  });

  it('uses the real fixed-script loader to save a script result into case vars', async () => {
    const temporary = await temporaryProject();
    try {
      await mkdir(join(temporary.root, 'scripts', 'fixed'), { recursive: true });
      await writeFile(join(temporary.root, 'scripts', 'fixed', 'prepare.ts'), 'export default (_ctx: unknown, args: Record<string, Json>) => ({ customerId: args.customerId });');
      const project = {
        root: temporary.root, baseURL: 'http://localhost:3000', cases: { save: {
          id: 'save', name: 'Save script output', enabled: true, mode: 'steps',
          steps: [{ type: 'script', ref: 'scripts/fixed/prepare.ts', args: { customerId: 'customer-42' }, saveAs: 'customer' }],
          beforeEach: [], cleanup: [], allowReplaySideEffects: false,
        } }, groups: {}, models: {},
        maxGroups: 1, maxCases: 1, timeouts: {}, execution: { agent: { maxTurns: 60, maxOutputTokens: 2400 }, model: { assertionOutputTokens: 800, diagnosisOutputTokens: 1000, retryAttempts: 3, retryInitialDelayMs: 250 }, observation: { maxElements: 300, maxFrames: 50 } }, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false },
      } as ProjectDefinition;
      const snapshot = await createSnapshot(project, 'save-as-real-loader');
      const ctx = context();
      const saved = await runStep({ type: 'script', ref: 'scripts/fixed/prepare.ts', args: { customerId: 'customer-42' }, saveAs: 'customer' }, ctx, {
        snapshot,
        runFixedScript: (ref, scriptContext) => runFixedScript(snapshot, ref as string | { ref: string; args?: Record<string, Json>; saveAs?: string }, scriptContext),
      });
      expect(saved).toEqual({ customerId: 'customer-42' });
      expect(ctx.vars.customer).toEqual({ customerId: 'customer-42' });
    } finally { await temporary.dispose(); }
  });

  it('preserves a beforeEach failure, still cleans up, and records cleanup failure separately', async () => {
    events.length = 0;
    const deps = dependencies();
    deps.runFixedScript = async (ref) => {
      const path = typeof ref === 'string' ? ref : ref.ref;
      events.push(path);
      if (path === 'before.ts') throw new Error('setup failed');
      if (path === 'cleanup.ts') throw new Error('cleanup failed');
      return null;
    };
    const result = await runCase(definition({ beforeEach: [{ ref: 'before.ts' }], cleanup: [{ ref: 'cleanup.ts' }] }), { mode: 'replay' }, deps);
    expect(result.status).toBe('error');
    expect(result.reason).toMatch(/beforeEach phase failed.*setup failed/);
    expect(result.cleanup).toMatchObject({ status: 'error', errors: ['执行失败（cleanup failed）'] });
    expect(events).toEqual(['before.ts', 'cleanup.ts']);
  });

  it('uses a fresh cleanup signal after cancellation and reports pending cases as non-passing', async () => {
    const controller = new AbortController();
    const ctx = context(controller.signal);
    const deps = dependencies(ctx);
    deps.runFixedScript = async (ref, cleanupCtx) => {
      if ((typeof ref === 'string' ? ref : ref.ref) === 'cancel.ts') controller.abort();
      else expect(cleanupCtx.signal.aborted).toBe(false);
      return null;
    };
    const result = await runCase(definition({ cleanup: [{ ref: 'cleanup.ts' }], mode: 'steps', steps: [{ type: 'script', ref: 'cancel.ts' }] }), { mode: 'replay' }, deps);
    expect(result.status).toBe('cancelled');
    expect(result.cleanup.status).toBe('passed');
    expect(summarizeRun({ cases: [result] })).toMatchObject({ exitCode: 1, counts: { cancelled: 1 } });
  });

  it('bounds cleanup independently and reports deadline expiry', async () => {
    const deps = dependencies();
    deps.cleanupTimeoutMs = 20;
    let cleanupSignal!: AbortSignal;
    const cleanupEvents: string[] = [];
    deps.runFixedScript = async (ref, cleanupContext) => {
      const path = typeof ref === 'string' ? ref : ref.ref;
      cleanupEvents.push(path);
      if (path === 'cleanup.ts') {
        cleanupSignal = cleanupContext.signal;
        await new Promise(() => undefined);
      }
      return null;
    };
    const started = Date.now();
    const result = await runCase(definition({ cleanup: [{ ref: 'cleanup.ts' }, { ref: 'after-timeout.ts' }], mode: 'steps', steps: [{ type: 'assert', kind: 'url', matches: 'about:blank' }] }), { mode: 'replay' }, deps);
    expect(Date.now() - started).toBeLessThan(500);
    expect(cleanupSignal.aborted).toBe(true);
    expect(cleanupEvents).toEqual(['cleanup.ts']);
    expect(result.status).toBe('error');
    expect(result.cleanup).toMatchObject({ status: 'error', errors: ['清理步骤超时'] });
    expect(result.assertions).toMatchObject([{ status: 'passed' }]);
  });

  it('passes a natural case when its actions finish without generated assertions', async () => {
    const naturalDeps = dependencies();
    let expectedResult: string | undefined = 'not forwarded';
    naturalDeps.runAgent = async (_instruction, _ctx, expected) => { expectedResult = expected; return null; };
    const natural = await runCase(definition({ mode: 'natural', description: 'do something', expected: 'legacy expectation' }), { mode: 'model' }, naturalDeps);
    expect(expectedResult).toBeUndefined();
    expect(natural.status).toBe('passed');
    expect(natural.assertions).toEqual([]);
    const ai = await runCase(definition({ mode: 'steps', steps: [{ type: 'ai', instruction: 'do it' }] }), { mode: 'model' }, dependencies());
    expect(ai.status).toBe('error');
    expect(ai.reason).toContain('AI 执行器尚未配置');
  });
});
