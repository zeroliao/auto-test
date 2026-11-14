import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateFixtures } from '../../src/fixtures/generate.js';
import { startFixtureSite } from '../../src/fixtures/server.js';

let root: string;
let site: Awaited<ReturnType<typeof startFixtureSite>>;
test.beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'autotest-matrix-e2e-')); site = await startFixtureSite(await generateFixtures(root, { includeMatrix: true })); });
test.afterAll(async () => { await site?.close(); if (root) await rm(root, { recursive: true, force: true }); });

test('keyboard iframe login persists one server login across a second page', async ({ page, context }) => {
  const namespace = `e2e-${test.info().testId.replace(/[^\w.-]/g, '').slice(0, 60)}`;
  await page.goto(`${site.baseURL}/keyboard-login-iframe?namespace=${namespace}`);
  const login = page.frameLocator('iframe[title="Keyboard login"]');
  await login.getByLabel('Username').pressSequentially('demo');
  await login.getByLabel('Password').pressSequentially('demo-password'); await login.getByLabel('Password').press('Enter');
  await expect(login.getByRole('status')).toHaveText('Welcome, demo');
  const next = await context.newPage(); await next.goto(`${site.frameURL}/session-storage-parallel?namespace=${namespace}`);
  await expect(next.getByRole('status')).toHaveText('Shared session ready');
  expect(await (await fetch(`${site.baseURL}/api/test/stats?namespace=${namespace}`)).json()).toMatchObject({ loginCount: 1 });
});

test('nested cross-origin content and replaced frame remain interactive', async ({ page }) => {
  await page.goto(`${site.baseURL}/nested-cross-origin-content`);
  await expect(page.frameLocator('iframe[title="Outer frame"]').frameLocator('iframe[title="Content frame"]').getByRole('status')).toHaveText('Nested content loaded');
  await page.goto(`${site.baseURL}/replaced-frame-replay`);
  const frame = page.frameLocator('iframe[title="Replaceable frame"]');
  await frame.getByRole('button', { name: 'Frame action' }).click(); await expect(frame.getByRole('status')).toHaveText('Frame action complete');
  await expect(page.locator('iframe')).toHaveAttribute('data-generation', '1');
  await frame.getByRole('button', { name: 'Frame action' }).click(); await expect(frame.getByRole('status')).toHaveText('Frame action complete');
});

test('business form produces persisted customer data and an uploaded filename', async ({ page }) => {
  const namespace = `business-${test.info().workerIndex}`;
  await fetch(`${site.baseURL}/api/test/reset`, { method: 'POST', body: JSON.stringify({ namespace }) });
  await page.goto(`${site.baseURL}/customer-operations?namespace=${namespace}`);
  await page.getByLabel('Name').fill('E2E customer'); await page.getByLabel('Email').fill('e2e@example.test');
  await page.getByLabel('Category').selectOption({ label: 'Priority' }); await page.getByLabel('Active').check();
  await page.getByLabel('Attachment').setInputFiles({ name: 'e2e.txt', mimeType: 'text/plain', buffer: Buffer.from('example') });
  await page.getByRole('button', { name: 'Create customer' }).click(); await expect(page.locator('#status')).toHaveText('Customer created');
  await expect(page.getByRole('row', { name: /E2E customer/ })).toBeVisible(); await expect(page.locator('#upload')).toHaveText('e2e.txt');
  expect(await (await fetch(`${site.baseURL}/api/customers?namespace=${namespace}`)).json()).toMatchObject([{ name: 'E2E customer' }]);
});
