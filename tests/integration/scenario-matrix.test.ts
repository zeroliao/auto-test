import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { expect as pwExpect } from '@playwright/test';
import { parse } from 'yaml';
import { ProjectRepository } from '../../src/project/repository.js';
import { createTools } from '../../src/browser/tools.js';
import { runAssertion } from '../../src/engine/step-runner.js';
import { runCase } from '../../src/engine/case-runner.js';
import { CaseSchema } from '../../src/domain/definitions.js';
import type { CaseContext } from '../../src/domain/execution.js';
import { generateFixtures } from '../../src/fixtures/generate.js';
import { startFixtureSite } from '../../src/fixtures/server.js';
import { BrowserPool } from '../../src/browser/pool.js';
import type { GroupDefinition } from '../../src/domain/definitions.js';
import { HandoffRegistry } from '../../src/engine/handoff.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { runFixedScript } from '../../src/scripts/loader.js';
import { executeReplayProgram } from '../../src/scripts/compiler.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function site() {
  const root = await mkdtemp(join(tmpdir(), 'autotest-scenario-matrix-'));
  roots.push(root);
  const manifest = await generateFixtures(root, { includeMatrix: true });
  const server = await startFixtureSite(manifest, { port: 0, framePort: 0 });
  return { root, manifest, ...server };
}

const keyCombinations = [
  { id: 'keyboard-login-iframe', tags: ['keyboard', 'login-iframe'] },
  { id: 'nested-cross-origin-content', tags: ['nested-frame', 'cross-origin', 'content'] },
  { id: 'session-storage-parallel', tags: ['session-storage', 'parallel', 'shared'] },
  { id: 'replaced-frame-replay', tags: ['frame-replacement', 'replay'] },
  { id: 'expired-login-handoff', tags: ['expired-session', 'handoff'] },
];

describe('local scenario matrix', () => {
  it('runs generated normal matrix cases with fixed scripts and no model configured', async () => {
    const { root, baseURL, close } = await site();
    const browser = await chromium.launch({ headless: true });
    try {
      const project = await new ProjectRepository(root).load();
      const selected = Object.values(project.cases).filter((definition) => definition.mode === 'steps' && !definition.id.startsWith('failure-'));
      for (const definition of selected) {
        if (definition.mode === 'steps') for (const step of definition.steps) if (step.type === 'script') step.args = { ...step.args, baseURL };
        for (const cleanup of definition.cleanup) cleanup.args = { ...cleanup.args, baseURL };
      }
      const snapshot = await createSnapshot(project, 'matrix-deterministic');
      for (const definition of selected) {
        const page = await browser.newPage();
        const ctx = { context: page.context(), page, runId: 'matrix-deterministic', executionId: definition.id, pageId: definition.id, vars: {}, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => null }, assert: async () => ({ status: 'pending', evidence: null }), handoff: async () => undefined, emit: () => undefined } as CaseContext;
        ctx.assert = (assertion) => runAssertion(assertion, ctx, { timeoutMs: 1000 });
        ctx.tools = createTools(ctx);
        const result = await runCase(definition, { mode: 'model' }, { context: ctx, runFixedScript: (ref, target) => runFixedScript(snapshot, ref, target) });
        expect({ id: definition.id, status: result.status, reason: result.reason }).toEqual({ id: definition.id, status: 'passed', reason: undefined });
        expect(result.modelCalls).toBe(0);
        expect(result.cleanup.status).toBe('passed');
        await page.context().close();
      }
    } finally { await browser.close(); await close(); }
  });

  it('creates then deletes customers with the generated example scripts on repeatable namespaces', async () => {
    const { root, baseURL, close } = await site(); const browser = await chromium.launch();
    try {
      const project = await new ProjectRepository(root).load();
      const definition = CaseSchema.parse({ id: 'crud-example', name: 'crud-example', mode: 'steps', steps: [{ type: 'script', ref: 'scripts/fixed/prepare-customer.ts', args: { baseURL, namespace: 'repeatable' }, saveAs: 'customer' }], cleanup: [{ ref: 'scripts/fixed/delete-customer.ts' }] });
      project.cases = { [definition.id]: definition }; project.groups = {};
      const snapshot = await createSnapshot(project, 'matrix-example-crud');
      for (let attempt = 0; attempt < 2; attempt++) {
        const page = await browser.newPage();
        const ctx = { context: page.context(), page, runId: snapshot.id, executionId: String(attempt), pageId: 'p', vars: {}, groupVars: {}, signal: new AbortController().signal, tools: { execute: async () => null }, assert: async () => ({ status: 'pending', evidence: null }), handoff: async () => undefined, emit: () => undefined } as CaseContext;
        ctx.assert = (assertion) => runAssertion(assertion, ctx, { timeoutMs: 1000 }); ctx.tools = createTools(ctx);
        const result = await runCase(definition, { mode: 'model' }, { context: ctx, runFixedScript: (ref, target) => runFixedScript(snapshot, ref, target) });
        expect(result.status).toBe('passed'); expect(result.cleanup.status).toBe('passed');
        expect(await (await fetch(`${baseURL}/api/customers?namespace=repeatable`)).json()).toEqual([]);
        await page.context().close();
      }
    } finally { await browser.close(); await close(); }
  });

  it('generates every declared scenario with stable metadata and a parseable case', async () => {
    const { root, manifest, close } = await site();
    try {
      const matrix = JSON.parse(await readFile('fixtures/matrix.json', 'utf8')) as Array<Record<string, unknown>>;
      expect(manifest.scenarios.map(({ id }) => id)).toEqual(expect.arrayContaining(matrix.map((scenario) => scenario.id)));
      const project = await new ProjectRepository(root).load();
      for (const scenario of matrix) {
        const id = String(scenario.id);
        expect(scenario).toMatchObject({ testFile: 'tests/integration/scenario-matrix.test.ts', resetNamespace: expect.any(String), tags: expect.any(Array), expected: expect.any(String), parallelSafe: expect.any(Boolean) });
        expect(project.cases[id]).toBeDefined();
        expect(await readFile(join(manifest.htmlDir, `${id}.html`), 'utf8')).toContain(`data-scenario="${id}"`);
      }
      const cases = await Promise.all(matrix.map(async ({ id }) => parse(await readFile(join(root, 'cases', `${id}.yaml`), 'utf8'))));
      expect(cases.every((item) => item.id && (item.mode === 'steps' || item.mode === 'natural'))).toBe(true);
    } finally { await close(); }
  });

  it.each(keyCombinations)('exercises key combination $id as one integrated behavior', async ({ id, tags }) => {
    const { baseURL, frameURL, close } = await site();
    const browser = await chromium.launch({ headless: true });
    try {
      if (id === 'keyboard-login-iframe') {
        const context = await browser.newContext(); const page = await context.newPage();
        let loginCalls = 0;
        page.on('request', (request) => { if (request.url().includes('/api/login')) loginCalls++; });
        await page.goto(`${baseURL}/${id}?namespace=${id}`);
        const login = page.frameLocator('iframe[title="Keyboard login"]');
        await login.getByLabel('Username').pressSequentially('demo');
        await login.getByLabel('Password').pressSequentially('demo-password');
        await login.getByLabel('Password').press('Enter');
        await expect.poll(() => login.getByRole('status').textContent()).toBe('Welcome, demo');
        const second = await page.context().newPage(); await second.goto(`${frameURL}/session-storage-parallel?namespace=${id}`);
        await pwExpect(second.getByRole('status')).toHaveText('Shared session ready');
        expect(loginCalls).toBe(1);
        expect(await (await fetch(`${baseURL}/api/test/stats?namespace=${id}`)).json()).toMatchObject({ loginCount: 1 });
      } else if (id === 'nested-cross-origin-content') {
        const context = await browser.newContext(); const page = await context.newPage();
        await page.goto(`${baseURL}/login?namespace=${id}`); await page.getByLabel('Username').fill('demo'); await page.getByLabel('Password').fill('demo-password'); await page.getByRole('button', { name: 'Sign in' }).click(); await pwExpect(page.getByRole('status')).toHaveText('Welcome, demo');
        await page.goto(`${baseURL}/${id}?namespace=${id}`);
        const content = page.frameLocator('iframe[title="Outer frame"]').frameLocator('iframe[title="Content frame"]');
        await pwExpect(content.getByRole('heading', { name: 'Cross-origin content' })).toBeVisible();
        await pwExpect(content.getByRole('status')).toHaveText('Nested content loaded');
        await pwExpect(content.getByRole('button', { name: 'Protected content action' })).toBeVisible();
        await content.getByRole('button', { name: 'Protected content action' }).click(); await pwExpect(content.getByRole('status')).toHaveText('Authenticated content saved');
        expect(await (await fetch(`${baseURL}/api/test/stats?namespace=${id}`)).json()).toMatchObject({ loginCount: 1 });
        expect(new URL(frameURL).origin).not.toBe(new URL(baseURL).origin);
      } else if (id === 'session-storage-parallel') {
        const pool = await BrowserPool.launch({ headed: false });
        const group: GroupDefinition = { id, name: id, enabled: true, session: 'shared', execution: 'parallel', concurrency: 2, setup: [], teardown: [], beforeEach: [], cases: [], failFast: false, video: false, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false }, sessionStorage: [{ origin: baseURL, keys: ['auth-token'] }] };
        try {
          const session = await pool.openGroup(group, { baseURL });
          let loginCalls = 0;
          session.setupPage.on('request', (request) => { if (request.url().includes('/api/login')) loginCalls++; });
          await session.setupPage.goto(`${baseURL}/${id}`);
          await session.setupPage.getByLabel('Username').fill('demo');
          await session.setupPage.getByLabel('Password').fill('demo-password');
          await session.setupPage.getByRole('button', { name: 'Sign in' }).click();
          await expect.poll(() => session.setupPage.getByRole('status').textContent()).toBe('Welcome, demo');
          const [first, second] = await Promise.all([session.openCase('one'), session.openCase('two')]);
          await Promise.all([first.page.goto(`${baseURL}/${id}`), second.page.goto(`${baseURL}/${id}`)]);
          await pwExpect(first.page.getByRole('status')).toHaveText('Shared session ready');
          await pwExpect(second.page.getByRole('status')).toHaveText('Shared session ready');
          expect(await first.page.evaluate(() => sessionStorage.getItem('auth-token'))).toBe('fixture-session');
          expect(await second.page.evaluate(() => sessionStorage.getItem('auth-token'))).toBe('fixture-session');
          expect(loginCalls).toBe(1);
          expect(await (await fetch(`${baseURL}/api/test/stats`)).json()).toMatchObject({ loginCount: 1 });
          await first.close(); await second.close(); await session.close();
        } finally { await pool.close(); }
      } else if (id === 'replaced-frame-replay') {
        const page = await browser.newPage();
        await page.goto(`${baseURL}/login?namespace=${id}`); await page.getByLabel('Username').fill('demo'); await page.getByLabel('Password').fill('demo-password'); await page.getByRole('button', { name: 'Sign in' }).click(); await pwExpect(page.getByRole('status')).toHaveText('Welcome, demo');
        await page.goto(`${baseURL}/${id}?namespace=${id}`);
        const frame = page.frameLocator('iframe[title="Replaceable frame"]');
        await pwExpect(frame.getByRole('button', { name: 'Frame action' })).toBeVisible();
        const ctx = { page, executionId: id, vars: {}, groupVars: {}, signal: new AbortController().signal } as CaseContext;
        ctx.tools = createTools(ctx); ctx.assert = (assertion) => runAssertion(assertion, ctx, { timeoutMs: 1000 });
        const frameTarget = { frames: [{ selector: 'iframe[title="Replaceable frame"]' }], element: { by: 'role' as const, role: 'button', name: 'Frame action' } };
        const program = [{ type: 'action' as const, action: { op: 'wait' as const, target: frameTarget, state: 'visible' as const } }, { type: 'action' as const, action: { op: 'click' as const, target: frameTarget } }];
        await executeReplayProgram(ctx, program);
        await pwExpect(frame.getByRole('status')).toHaveText('Frame action complete');
        await expect.poll(() => page.locator('iframe').getAttribute('data-generation')).not.toBeNull();
        await executeReplayProgram(ctx, program);
        await pwExpect(frame.getByRole('status')).toHaveText('Frame action complete');
        expect(await (await fetch(`${baseURL}/api/test/stats?namespace=${id}`)).json()).toMatchObject({ loginCount: 1 });
      } else if (id === 'expired-login-handoff') {
        const page = await browser.newPage();
        await page.goto(`${baseURL}/${id}?namespace=${id}`);
        await page.getByLabel('Username').fill('demo');
        await page.getByLabel('Password').fill('demo-password');
        await page.getByRole('button', { name: 'Sign in' }).click();
        await pwExpect(page.getByRole('status')).toHaveText('Welcome, demo');
        await page.getByRole('button', { name: 'Expire session' }).click();
        await pwExpect(page.getByRole('alert')).toHaveText('Session expired');
        const registry = new HandoffRegistry();
        const waiting = registry.wait({ runId: id, executionId: 'expired', pageId: 'page', reason: 'Please sign in again', timeoutMs: 1000 });
        expect(registry.list()[0]).toMatchObject({ status: 'waiting', reason: 'Please sign in again' });
        await page.getByLabel('Password').fill('demo-password');
        await page.getByRole('button', { name: 'Sign in' }).click();
        await pwExpect(page.getByRole('status')).toHaveText('Welcome, demo');
        expect(await (await fetch(`${baseURL}/api/test/stats?namespace=${id}`)).json()).toMatchObject({ loginCount: 2 });
        registry.resume(registry.list()[0]!.id);
        await waiting;
        expect(registry.list()[0]!.status).toBe('resumed');
        await page.getByRole('button', { name: 'Log out' }).click();
        await pwExpect(page.getByRole('alert')).toHaveText('Logged out');
        expect(await (await fetch(`${baseURL}/api/test/stats?namespace=${id}`)).json()).toMatchObject({ authenticated: false, loginCount: 2 });
      }
      expect(keyCombinations.find((item) => item.id === id)?.tags).toEqual(tags);
    } finally { await browser.close(); await close(); }
  });

  it('keeps cancellation and cleanup failure as engine results after real fixture operations', async () => {
    const { baseURL, close } = await site(); const browser = await chromium.launch();
    try {
      for (const cancelled of [false, true]) {
        const page = await browser.newPage(); const controller = new AbortController();
        const ctx = { context: page.context(), page, runId: 'negative', executionId: String(cancelled), pageId: 'p', vars: {}, groupVars: {}, signal: controller.signal, tools: { execute: async () => null }, assert: async () => ({ status: 'pending', evidence: null }), handoff: async () => undefined, emit: () => undefined } as CaseContext;
        ctx.assert = (assertion) => runAssertion(assertion, ctx, { timeoutMs: 100 }); ctx.tools = createTools(ctx);
        const definition = CaseSchema.parse({ id: 'negative', name: 'negative', mode: 'steps', steps: [{ type: 'script', ref: 'main' }], cleanup: [{ ref: 'cleanup' }] });
        const result = await runCase(definition, { mode: 'model' }, { context: ctx, runFixedScript: async (ref, current) => {
          const name = typeof ref === 'string' ? ref : ref.ref;
          if (name === 'cleanup') { const response = await fetch(`${baseURL}/api/test/cleanup-failure`); if (!response.ok) throw new Error('Cleanup unavailable'); return null; }
          await current.tools.execute({ op: 'navigate', url: `${baseURL}/failure-cancel` });
          await current.assert({ kind: 'text', text: 'Scenario failure-cancel', state: 'visible' });
          if (cancelled) controller.abort();
          return null;
        } });
        expect(result.status).toBe(cancelled ? 'cancelled' : 'error');
        expect(result.cleanup).toEqual({ status: 'error', errors: ['执行失败（Cleanup unavailable）'] });
        await page.context().close();
      }
    } finally { await browser.close(); await close(); }
  });

  it('reports generated failure cases as failed, cancelled, or cleanup errors without a model', async () => {
    const { root, baseURL, close } = await site(); const browser = await chromium.launch();
    try {
      const project = await new ProjectRepository(root).load();
      const ids = ['failure-missing-locator', 'failure-assertion', 'failure-timeout', 'failure-service', 'failure-cancel', 'failure-cleanup'];
      for (const id of ids) {
        const definition = project.cases[id]!;
        if (definition.mode === 'steps') for (const step of definition.steps) if (step.type === 'script') step.args = { ...step.args, baseURL };
        for (const cleanup of definition.cleanup) cleanup.args = { ...cleanup.args, baseURL };
      }
      const snapshot = await createSnapshot(project, 'matrix-intentional-failures');
      for (const id of ids) {
        const definition = project.cases[id]!;
        const page = await browser.newPage(); const controller = new AbortController();
        const ctx = { context: page.context(), page, runId: snapshot.id, executionId: id, pageId: id, vars: {}, groupVars: {}, signal: controller.signal, tools: { execute: async () => null }, assert: async () => ({ status: 'pending', evidence: null }), handoff: async () => undefined, emit: () => undefined } as CaseContext;
        ctx.assert = (assertion) => runAssertion(assertion, ctx, { timeoutMs: 20 }); ctx.tools = createTools(ctx);
        if (id === 'failure-cancel') setTimeout(() => controller.abort(), 100);
        const result = await runCase(definition, { mode: 'model' }, { context: ctx, runFixedScript: (ref, target) => runFixedScript(snapshot, ref, target) });
        if (id === 'failure-timeout' || id === 'failure-cancel') expect(result.status).toBe('cancelled');
        else expect(['failed', 'error']).toContain(result.status);
        if (id === 'failure-cleanup') expect(result.cleanup).toMatchObject({ status: 'error', errors: [expect.stringContaining('Cleanup unavailable')] });
        else expect(result.cleanup.status).toBe('passed');
        expect(result.modelCalls).toBe(0);
        await page.context().close();
      }
    } finally { await browser.close(); await close(); }
  });

  it('does not share browser authentication with an isolated context and resets only its namespace', async () => {
    const { baseURL, close } = await site(); const browser = await chromium.launch();
    try {
      const first = await browser.newPage(); await first.goto(`${baseURL}/session-storage-parallel?namespace=auth-isolation`);
      await first.getByLabel('Username').fill('demo'); await first.getByLabel('Password').fill('demo-password'); await first.getByRole('button', { name: 'Sign in' }).click(); await pwExpect(first.getByRole('status')).toHaveText('Welcome, demo');
      const isolated = await browser.newPage(); await isolated.goto(`${baseURL}/session-storage-parallel?namespace=auth-isolation`); await pwExpect(isolated.getByRole('status')).toBeEmpty();
      await first.reload(); await pwExpect(first.getByRole('status')).toHaveText('Shared session ready');
      await fetch(`${baseURL}/api/test/reset`, { method: 'POST', body: JSON.stringify({ namespace: 'auth-isolation' }) }); await first.reload(); await pwExpect(first.getByRole('status')).toBeEmpty();
      expect(await (await fetch(`${baseURL}/api/test/stats?namespace=auth-isolation`)).json()).toMatchObject({ loginCount: 0 });
    } finally { await browser.close(); await close(); }
  });

  it.each([
    ['multi-step-login', 'Welcome, demo'], ['popup-login', 'Welcome, demo'], ['input-behaviors', 'Blur saved'],
    ['shadow-dom-open', 'Shadow saved'], ['shadow-dom-closed-adapter', 'Closed adapter saved'],
    ['auth-methods', 'Authentication complete'], ['customer-operations', 'Customer created'],
    ['failure-login', 'Invalid credentials'], ['failure-missing-locator', 'Missing target'],
    ['failure-assertion', 'Expected state missing'], ['failure-timeout', 'Timed operation finished'],
    ['failure-service', 'Service unavailable'], ['failure-cancel', 'Operation cancelled'], ['failure-cleanup', 'Cleanup unavailable'],
  ])('covers %s with an observable behavior', async (id, expected) => {
    const { baseURL, close } = await site();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(`${baseURL}/${id}`);
      if (id === 'multi-step-login') {
        await page.getByLabel('Username').fill('demo'); await page.getByRole('button', { name: 'Continue' }).click();
        await page.getByLabel('Password').fill('demo-password'); await page.getByRole('button', { name: 'Sign in' }).click();
        await pwExpect(page.getByRole('status')).toHaveText(expected);
      } else if (id === 'popup-login') {
        const popupReady = page.waitForEvent('popup'); await page.getByRole('button', { name: 'Open sign in' }).click(); const popup = await popupReady;
        await popup.getByLabel('Username').fill('demo'); await popup.getByRole('button', { name: 'Continue' }).click(); await popup.getByLabel('Password').fill('demo-password'); await popup.getByRole('button', { name: 'Sign in' }).click();
        await pwExpect(popup.getByRole('status')).toHaveText(expected);
      } else if (id === 'input-behaviors') {
        const input = page.getByLabel('Blur save'); await input.fill('Blur saved'); await input.press('Tab'); await pwExpect(page.locator('#status')).toHaveText(expected);
        await page.getByLabel('Controlled', { exact: true }).pressSequentially('Controlled value'); await pwExpect(page.locator('#controlled-value')).toHaveText('Controlled value');
        await page.getByLabel('Debounced').pressSequentially('Debounced value'); await pwExpect(page.locator('#debounce-value')).toHaveText('Debounced value');
        await page.getByLabel('No paste').dispatchEvent('paste'); await pwExpect(page.getByRole('alert')).toHaveText('Paste blocked');
        await page.getByLabel('Prefilled').fill('New value'); await pwExpect(page.getByLabel('Prefilled')).toHaveValue('New value');
        const tools = createTools({ page, executionId: id, vars: {} });
        expect(await tools.execute({ op: 'type', target: { element: { by: 'label', value: 'Duplicate', exact: true } }, value: 'Unique visible' })).toMatchObject({ status: 'passed' });
        await page.getByLabel('Secret').fill('secret'); await page.getByRole('button', { name: 'Show password' }).click(); await pwExpect(page.getByLabel('Secret')).toHaveAttribute('type', 'text');
        await page.getByRole('button', { name: 'Rerender field' }).click(); await pwExpect(page.locator('#status')).toHaveText('Field rerendered');
        expect(await tools.execute({ op: 'type', target: { element: { by: 'label', value: 'Controlled', exact: true } }, value: 'After rerender' })).toMatchObject({ status: 'passed' });
      } else if (id === 'shadow-dom-open') {
        await page.getByRole('button', { name: 'Save open shadow' }).click(); await pwExpect(page.getByRole('status')).toHaveText(expected);
      } else if (id === 'shadow-dom-closed-adapter') {
        await pwExpect(page.getByLabel('Closed value')).toHaveCount(0);
        const host = page.locator('closed-field'); await host.evaluate((element) => (element as HTMLElement & { setValue(value: string): void }).setValue('Closed adapter saved'));
        await page.getByRole('button', { name: 'Save closed field' }).click(); await pwExpect(page.getByRole('status')).toHaveText(expected);
      } else if (id === 'auth-methods') {
        await page.getByLabel('SMS code').fill('wrong'); await page.getByRole('button', { name: 'Verify code' }).click(); await pwExpect(page.getByRole('alert')).toHaveText('Invalid verification code');
        await page.getByLabel('SMS code').fill('123456'); await page.getByRole('button', { name: 'Verify code' }).click(); await pwExpect(page.getByRole('status')).toHaveText(expected);
        await page.getByLabel('Captcha').fill('123456'); await page.getByRole('button', { name: 'Verify captcha' }).click(); await pwExpect(page.getByRole('status')).toHaveText(expected);
        await page.getByRole('button', { name: 'Approve QR' }).click(); await pwExpect(page.getByRole('status')).toHaveText(expected);
        await page.getByRole('button', { name: 'SSO redirect' }).click(); await expect.poll(() => new URL(page.url()).searchParams.get('sso')).toBe('complete');
      } else if (id === 'customer-operations') {
        await page.getByLabel('Name').fill('Matrix customer'); await page.getByLabel('Email').fill('matrix@example.test');
        await page.getByLabel('Category').selectOption({ label: 'Priority' }); await pwExpect(page.getByLabel('Category')).toHaveValue('Priority');
        await page.getByLabel('Active').check(); await pwExpect(page.getByLabel('Active')).toBeChecked();
        await page.getByLabel('Attachment').setInputFiles({ name: 'matrix.txt', mimeType: 'text/plain', buffer: Buffer.from('matrix upload') }); await pwExpect(page.locator('#upload')).toHaveText('matrix.txt');
        page.once('dialog', async (dialog) => { expect(dialog.message()).toBe('Confirm customer operation'); await dialog.accept(); }); await page.getByRole('button', { name: 'Show dialog' }).click();
        await page.getByRole('button', { name: 'Create customer' }).click(); await pwExpect(page.locator('#status')).toHaveText(expected);
        await pwExpect(page.getByRole('row', { name: /Matrix customer/ })).toBeVisible();
        await page.getByRole('button', { name: 'Next page' }).click(); await pwExpect(page.locator('#page')).toHaveText('Page 2');
      } else if (id === 'failure-login') {
        await page.getByLabel('Username').fill('demo'); await page.getByLabel('Password').fill('wrong'); await page.getByRole('button', { name: 'Sign in' }).click();
        await pwExpect(page.getByRole('alert')).toHaveText(expected);
      } else if (id === 'failure-missing-locator') {
        await pwExpect(page.getByRole('button', { name: 'Missing target' })).toHaveCount(0);
        const ctx = { page, signal: new AbortController().signal } as CaseContext;
        await expect(runAssertion({ kind: 'state', target: { element: { by: 'role', role: 'button', name: 'Missing target' } }, state: 'visible' }, ctx, { timeoutMs: 20 })).rejects.toThrow(/no visible match/);
      } else if (id === 'failure-assertion') {
        const ctx = { page, signal: new AbortController().signal } as CaseContext;
        expect((await runAssertion({ kind: 'text', text: expected, state: 'visible', target: { element: { by: 'css', value: '#status' } } }, ctx, { timeoutMs: 20 })).status).toBe('failed');
        await page.getByRole('button', { name: 'Run assertion' }).click(); await pwExpect(page.getByRole('alert')).toHaveText(expected);
      } else if (id === 'failure-timeout') {
        await page.getByRole('button', { name: 'Delayed operation' }).click();
        const ctx = { page, signal: new AbortController().signal } as CaseContext;
        expect((await runAssertion({ kind: 'text', text: expected, state: 'visible' }, ctx, { timeoutMs: 10 })).status).toBe('failed');
        await pwExpect(page.getByRole('status')).toHaveText(expected);
      } else if (id === 'failure-service') {
        await page.getByRole('button', { name: 'Call unavailable service' }).click(); await pwExpect(page.getByRole('alert')).toHaveText(expected);
      } else if (id === 'failure-cancel') {
        await page.getByRole('button', { name: 'Delayed operation' }).click(); await page.getByRole('button', { name: 'Cancel operation' }).click();
        await pwExpect(page.getByRole('status')).toHaveText(expected); await page.waitForTimeout(200); await pwExpect(page.getByRole('status')).toHaveText(expected);
      } else if (id === 'failure-cleanup') {
        await page.getByRole('button', { name: 'Run cleanup' }).click(); await pwExpect(page.getByRole('alert')).toHaveText(expected);
      }
    } finally { await browser.close(); await close(); }
  });
});
