import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { chromium } from 'playwright';
import { CaseSchema, GroupSchema } from '../../src/domain/definitions.js';
import { generateFixtures } from '../../src/fixtures/generate.js';
import { startTestSite } from '../support/site.js';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function temporary() { const path = await mkdtemp(join(tmpdir(), 'autotest-fixtures-')); directories.push(path); return path; }

it('generates independent runnable fixtures and valid individual case and group documents without changing templates', async () => {
  const template = await readFile('fixtures/templates/login.html', 'utf8');
  const first = await generateFixtures(await temporary());
  const second = await generateFixtures(await temporary());
  expect(first.outDir).not.toBe(second.outDir);
  expect(parse(await readFile(join(first.outDir, 'autotest.yaml'), 'utf8')).baseURL).toBe('http://127.0.0.1:4174');
  expect(first.scenarios.map((scenario) => scenario.id)).toEqual(['login', 'keyboard-login', 'customers', 'browser-input', 'frame-host', 'frame-inner', 'frame-input']);
  expect(JSON.parse(await readFile(join(first.outDir, 'manifest.json'), 'utf8'))).toEqual(first);
  expect(await readFile(join(second.outDir, 'html/login.html'), 'utf8')).toContain('<form');
  expect(await readFile('fixtures/templates/login.html', 'utf8')).toBe(template);
  for (const file of await readdir(join(first.outDir, 'cases'))) CaseSchema.parse(parse(await readFile(join(first.outDir, 'cases', file), 'utf8')));
  const group = GroupSchema.parse(parse(await readFile(join(first.outDir, 'groups/baseline.yaml'), 'utf8')));
  expect(group.cases).toEqual(['login', 'keyboard-login', 'customers', 'browser-input', 'frame-host', 'frame-inner', 'frame-input']);
  await expect(generateFixtures(join(process.cwd(), 'fixtures/templates'))).rejects.toThrow(/template/i);
});

it('serves actual app pages on two assigned loopback ports and supports login with deterministic failures', async () => {
  const site = await startTestSite();
  try {
    expect(site.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(site.frameURL).not.toBe(site.baseURL);
    expect((await fetch(`${site.baseURL}/health`)).status).toBe(200);
    expect((await fetch(`${site.frameURL}/health`)).status).toBe(200);
    expect(await (await fetch(`${site.baseURL}/login`)).text()).toContain('Username');
    expect(await (await fetch(`${site.baseURL}/keyboard-login`)).text()).toContain('Password');
    const request = (password: string) => fetch(`${site.baseURL}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ namespace: 'a', username: 'demo', password }) });
    expect((await request('wrong')).status).toBe(401);
    const success = await request('demo-password');
    expect(success.status).toBe(200);
    expect(await success.json()).toMatchObject({ authenticated: true });
    expect((await fetch(`${site.baseURL}/does-not-exist`)).status).toBe(404);
  } finally { await site.close(); }
  await expect(fetch(`${site.baseURL}/health`)).rejects.toThrow();
});

it('persists customer CRUD by namespace and resets only the requested namespace in this process', async () => {
  const site = await startTestSite();
  const other = await startTestSite();
  const request = (path: string, method = 'GET', body?: unknown, base = site.baseURL) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  try {
    expect(await (await request('/api/customers?namespace=a')).json()).toEqual([]);
    const created = await request('/api/customers?namespace=a', 'POST', { name: '<script>alert(1)</script>', email: 'a@example.test' });
    expect(created.status).toBe(201);
    const customer = await created.json() as { id: string };
    expect(await (await request('/api/customers?namespace=b')).json()).toEqual([]);
    expect(await (await request('/api/customers?namespace=a', 'GET', undefined, other.baseURL)).json()).toEqual([]);
    expect(await (await request(`/api/customers/${customer.id}?namespace=a`, 'PUT', { name: 'Updated', email: 'new@example.test' })).json()).toMatchObject({ name: 'Updated' });
    await request('/api/customers?namespace=b', 'POST', { name: 'Preserved', email: 'b@example.test' });
    expect((await request(`/api/customers/${customer.id}?namespace=a`, 'DELETE')).status).toBe(204);
    expect(await (await request('/api/customers?namespace=a')).json()).toEqual([]);
    await request('/api/customers?namespace=a', 'POST', { name: 'Reset me', email: 'a@example.test' });
    expect((await request('/api/test/reset', 'POST', { namespace: 'a' })).status).toBe(200);
    expect(await (await request('/api/customers?namespace=a')).json()).toEqual([]);
    expect(await (await request('/api/customers?namespace=b')).json()).toMatchObject([{ name: 'Preserved' }]);
    expect((await request('/api/test/reset', 'POST', {})).status).toBe(400);
    expect((await request('/api/customers?namespace=a', 'POST', { name: '' })).status).toBe(400);
  } finally { await Promise.all([site.close(), other.close()]); }
});

it('executes ordinary login, keyboard-event login, and escaped customer CRUD in a real browser', async () => {
  const site = await startTestSite();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${site.baseURL}/login?namespace=browser`);
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password').fill('demo-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect.poll(() => page.getByRole('status').textContent()).toBe('Welcome, demo');
    await page.goto(`${site.baseURL}/keyboard-login?namespace=keyboard`);
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password').fill('demo-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toBe('Use the keyboard to enter both fields');
    await page.getByLabel('Username').fill('');
    await page.getByLabel('Username').pressSequentially('demo');
    await page.keyboard.press('Tab');
    await page.getByLabel('Password').fill('');
    await page.getByLabel('Password').pressSequentially('demo-password');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.getByRole('status').textContent()).toBe('Welcome, demo');
    await page.goto(`${site.baseURL}/customers?namespace=browser`);
    await page.getByLabel('Name', { exact: true }).fill('<img src=x onerror=alert(1)>');
    await page.getByLabel('Email').fill('example@example.test');
    await page.getByRole('button', { name: 'Create customer' }).click();
    await expect.poll(() => page.locator('tbody tr').count()).toBe(1);
    expect(await page.locator('tbody td').first().textContent()).toBe('<img src=x onerror=alert(1)>');
    expect(await page.locator('tbody img').count()).toBe(0);
    await page.getByRole('button', { name: 'Edit <img src=x onerror=alert(1)>', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Updated customer');
    await page.getByRole('button', { name: 'Save customer' }).click();
    await expect.poll(() => page.locator('tbody td').first().textContent()).toBe('Updated customer');
    await page.getByRole('button', { name: 'Delete Updated customer', exact: true }).click();
    await expect.poll(() => page.locator('tbody tr').count()).toBe(0);
    const session = await fetch(`${site.baseURL}/api/session?namespace=keyboard`);
    expect(await session.json()).toEqual({ authenticated: true });
    await fetch(`${site.baseURL}/api/test/reset`, { method: 'POST', body: JSON.stringify({ namespace: 'keyboard' }) });
    expect(await (await fetch(`${site.baseURL}/api/session?namespace=keyboard`)).json()).toEqual({ authenticated: false });
  } finally { await browser.close(); await site.close(); }
});

it('preserves namespace isolation while navigating between fixture pages', async () => {
  const site = await startTestSite();
  const browser = await chromium.launch({ headless: true });
  try {
    await fetch(`${site.baseURL}/api/customers?namespace=a`, { method: 'POST', body: JSON.stringify({ name: 'Namespace A', email: 'a@example.test' }) });
    await fetch(`${site.baseURL}/api/customers?namespace=b`, { method: 'POST', body: JSON.stringify({ name: 'Namespace B', email: 'b@example.test' }) });
    const page = await browser.newPage();
    for (const [namespace, name] of [['a', 'Namespace A'], ['b', 'Namespace B']]) {
      await page.goto(`${site.baseURL}/login?namespace=${namespace}`);
      await page.getByRole('link', { name: 'Keyboard login', exact: true }).click();
      expect(new URL(page.url()).searchParams.get('namespace')).toBe(namespace);
      await page.getByRole('link', { name: 'Customers', exact: true }).click();
      expect(new URL(page.url()).searchParams.get('namespace')).toBe(namespace);
      await expect.poll(() => page.locator('tbody td').first().textContent()).toBe(name);
      expect(await page.locator('tbody tr').count()).toBe(1);
      await page.getByRole('link', { name: 'Login', exact: true }).click();
      expect(new URL(page.url()).searchParams.get('namespace')).toBe(namespace);
    }
    expect(await (await fetch(`${site.baseURL}/api/customers`)).json()).toEqual([]);
  } finally { await browser.close(); await site.close(); }
});

it('clears the edited customer form after deleting its record and permits a fresh create', async () => {
  const site = await startTestSite();
  const browser = await chromium.launch({ headless: true });
  try {
    await fetch(`${site.baseURL}/api/customers?namespace=editing`, { method: 'POST', body: JSON.stringify({ name: 'Old', email: 'old@example.test' }) });
    const page = await browser.newPage();
    await page.goto(`${site.baseURL}/customers?namespace=editing`);
    await page.getByRole('button', { name: 'Edit Old', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Old', exact: true }).click();
    await expect.poll(() => page.locator('tbody tr').count()).toBe(0);
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('');
    expect(await page.getByLabel('Email').inputValue()).toBe('');
    expect(await page.getByRole('button', { name: 'Create customer', exact: true }).count()).toBe(1);
    await page.getByLabel('Name', { exact: true }).fill('Fresh');
    await page.getByLabel('Email').fill('fresh@example.test');
    await page.getByRole('button', { name: 'Create customer', exact: true }).click();
    await expect.poll(() => page.locator('tbody td').first().textContent()).toBe('Fresh');
  } finally { await browser.close(); await site.close(); }
});

it('reports a stale DELETE failure without claiming that a customer was deleted', async () => {
  const site = await startTestSite();
  const browser = await chromium.launch({ headless: true });
  try {
    await fetch(`${site.baseURL}/api/customers?namespace=stale`, { method: 'POST', body: JSON.stringify({ name: 'Stale', email: 'stale@example.test' }) });
    const page = await browser.newPage();
    await page.goto(`${site.baseURL}/customers?namespace=stale`);
    await expect.poll(() => page.locator('tbody tr').count()).toBe(1);
    await fetch(`${site.baseURL}/api/test/reset`, { method: 'POST', body: JSON.stringify({ namespace: 'stale' }) });
    const response = page.waitForResponse((response) => response.request().method() === 'DELETE');
    await page.getByRole('button', { name: 'Delete Stale', exact: true }).click();
    expect((await response).status()).toBe(404);
    await expect.poll(() => page.getByRole('alert').textContent()).toBe('Could not delete customer');
    expect(await page.getByRole('status').textContent()).toBe('');
  } finally { await browser.close(); await site.close(); }
});
