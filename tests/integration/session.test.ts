import { afterAll, beforeAll, expect, it } from 'vitest';
import type { GroupDefinition } from '../../src/domain/definitions.js';
import { BrowserPool } from '../../src/browser/pool.js';
import { startTestSite } from '../support/site.js';

let site: Awaited<ReturnType<typeof startTestSite>>;
let pool: Awaited<ReturnType<typeof BrowserPool.launch>>;

function group(session: 'shared' | 'isolated'): GroupDefinition {
  return {
    id: `group-${session}`, name: session, enabled: true, session, execution: 'serial', concurrency: 1,
    setup: [], teardown: [], beforeEach: [], cases: [], failFast: false, video: false,
    repair: { enabled: false, maxAttempts: 0, allowSideEffects: false }, sessionStorage: [],
  };
}

beforeAll(async () => {
  site = await startTestSite();
  pool = await BrowserPool.launch({ headed: false });
});
afterAll(async () => { await pool?.close(); await site?.close(); });

it('shares one context across distinct case pages and closes popups with their owner', async () => {
  const session = await pool.openGroup(group('shared'), { baseURL: site.baseURL });
  await session.setupPage.goto(`${site.baseURL}/login?namespace=shared`);
  let logins = 0;
  session.setupPage.on('request', (request) => { if (request.url().includes('/api/login')) logins++; });
  await session.setupPage.getByLabel('Username').fill('demo');
  await session.setupPage.getByLabel('Password').fill('demo-password');
  await session.setupPage.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => session.setupPage.getByRole('status').textContent()).toBe('Welcome, demo');
  await session.setupPage.evaluate(() => { localStorage.setItem('authenticated', 'true'); document.cookie = 'autotest-session=shared; path=/'; });
  const managementPopupPromise = session.setupPage.waitForEvent('popup');
  await session.setupPage.evaluate(() => window.open('about:blank'));
  const managementPopup = await managementPopupPromise;
  const managementChildPromise = managementPopup.waitForEvent('popup');
  await managementPopup.evaluate(() => window.open('about:blank'));
  const managementChild = await managementChildPromise;
  const first = await session.openCase('first');
  expect(session.setupPage.isClosed()).toBe(true);
  expect(managementPopup.isClosed()).toBe(true);
  expect(managementChild.isClosed()).toBe(true);
  expect(first.context.pages()).toEqual([first.page]);
  const second = await session.openCase('second');
  expect(first.page).not.toBe(second.page);
  expect(first.context).toBe(second.context);
  await first.page.goto(`${site.baseURL}/login?namespace=shared`);
  expect(await first.page.evaluate(() => localStorage.getItem('authenticated'))).toBe('true');
  expect(await first.page.evaluate(() => document.cookie)).toContain('autotest-session=');
  expect(logins).toBe(1);
  const popupPromise = first.page.waitForEvent('popup');
  await first.page.evaluate(() => window.open('about:blank'));
  const popup = await popupPromise;
  const childPromise = popup.waitForEvent('popup');
  await popup.evaluate(() => window.open('about:blank'));
  const child = await childPromise;
  await first.close();
  expect(popup.isClosed()).toBe(true);
  expect(child.isClosed()).toBe(true);
  expect(second.page.isClosed()).toBe(false);
  await second.close();
  await session.close();
});

it('isolates each case context and preserves another case when one closes', async () => {
  const session = await pool.openGroup(group('isolated'), { baseURL: site.baseURL });
  const first = await session.openCase('first');
  const second = await session.openCase('second');
  expect(first.context).not.toBe(second.context);
  expect(first.ownsContext).toBe(true);
  let logins = 0;
  for (const page of [first.page, second.page]) page.on('request', (request) => { if (request.url().includes('/api/login')) logins++; });
  for (const page of [first.page, second.page]) {
    await page.goto(`${site.baseURL}/login?namespace=isolated`);
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password').fill('demo-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect.poll(() => page.getByRole('status').textContent()).toBe('Welcome, demo');
  }
  expect(logins).toBe(2);
  await first.page.evaluate(() => localStorage.setItem('case-state', 'first'));
  await first.close();
  expect(await second.page.evaluate(() => localStorage.getItem('case-state'))).toBeNull();
  await second.close();
  await session.close();
});

it('copies only whitelisted sessionStorage values by origin and does not overwrite refreshed values', async () => {
  const session = await pool.openGroup({ ...group('shared'), sessionStorage: [
    { origin: site.baseURL, keys: ['session-token'] },
    { origin: site.frameURL, keys: ['frame-token'] },
  ] }, { baseURL: site.baseURL });
  await session.setupPage.goto(site.baseURL);
  await session.setupPage.evaluate((frameOrigin) => {
    sessionStorage.setItem('session-token', 'initial');
    sessionStorage.setItem('unlisted', 'must-not-copy');
    const iframe = document.createElement('iframe');
    iframe.src = `${frameOrigin}/frame-input`;
    document.body.append(iframe);
  }, site.frameURL);
  await session.setupPage.locator('iframe').waitFor();
  await expect.poll(() => session.setupPage.frames().at(-1)?.url()).toContain('/frame-input');
  await session.setupPage.frames().at(-1)!.evaluate(() => sessionStorage.setItem('frame-token', 'frame-value'));
  const first = await session.openCase('one');
  await first.page.goto(site.baseURL);
  expect(await first.page.evaluate(() => [sessionStorage.getItem('session-token'), sessionStorage.getItem('unlisted')])).toEqual(['initial', null]);
  await first.page.evaluate((frameOrigin) => {
    setTimeout(() => {
      const iframe = document.createElement('iframe');
      iframe.src = `${frameOrigin}/frame-input`;
      document.body.append(iframe);
    }, 25);
  }, site.frameURL);
  await expect.poll(() => first.page.frames().at(-1)?.url()).toContain('/frame-input');
  expect(await first.page.frames().at(-1)!.evaluate(() => sessionStorage.getItem('frame-token'))).toBe('frame-value');
  await first.page.evaluate(() => sessionStorage.setItem('session-token', 'refreshed'));
  await first.page.reload();
  expect(await first.page.evaluate(() => sessionStorage.getItem('session-token'))).toBe('refreshed');
  const second = await session.openCase('two');
  await second.page.goto(site.baseURL);
  expect(await second.page.evaluate(() => sessionStorage.getItem('session-token'))).toBe('refreshed');
  await second.page.goto(site.frameURL);
  expect(await second.page.evaluate(() => sessionStorage.getItem('session-token'))).toBeNull();
  await first.close(); await second.close(); await session.close();
});

it('runs all cleanup hooks when a hook fails', async () => {
  const calls: string[] = [];
  const session = await pool.openGroup(group('isolated'), { baseURL: site.baseURL }, {
    async beforePageClose() { calls.push('page'); throw new Error('page hook failed'); },
    async beforeContextClose() { calls.push('before-context'); throw new Error('context hook failed'); },
    async afterContextClose() { calls.push('after-context'); },
  });
  const testCase = await session.openCase('hooked');
  expect(calls).toEqual(['page', 'before-context', 'after-context']);
  await testCase.close();
  expect(calls).toEqual(['page', 'before-context', 'after-context', 'page', 'before-context', 'after-context']);
  expect(testCase.context.pages()).toHaveLength(0);
  await session.close();
});

it('makes concurrent case creation await the same management-page cleanup', async () => {
  let managementPage: import('playwright').Page | undefined;
  let announceStarted!: () => void;
  let releaseCleanup!: () => void;
  const cleanupStarted = new Promise<void>((resolve) => { announceStarted = resolve; });
  const cleanupGate = new Promise<void>((resolve) => { releaseCleanup = resolve; });
  const session = await pool.openGroup(group('shared'), { baseURL: site.baseURL }, {
    async beforePageClose(page) {
      if (page === managementPage) {
        announceStarted();
        await cleanupGate;
      }
    },
  });
  managementPage = session.setupPage;
  const firstOpening = session.openCase('concurrent-one');
  await cleanupStarted;
  let secondReturned = false;
  const secondOpening = session.openCase('concurrent-two').then((result) => { secondReturned = true; return result; });
  await Promise.race([secondOpening.then(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, 100))]);
  expect(secondReturned).toBe(false);
  releaseCleanup();
  const [first, second] = await Promise.all([firstOpening, secondOpening]);
  expect(managementPage.isClosed()).toBe(true);
  expect(first.context.pages()).toHaveLength(2);
  expect(first.context.pages()).not.toContain(managementPage);
  await first.close(); await second.close(); await session.close();
});
