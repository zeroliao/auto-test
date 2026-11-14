import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { createTools } from '../../src/browser/tools.js';
import { observePage } from '../../src/browser/observe.js';
import { OperationRecorder } from '../../src/reports/recording.js';
import { compileCandidate } from '../../src/scripts/compiler.js';
import { executeReplayProgram } from '../../src/scripts/replay.js';
import { startTestSite } from '../support/site.js';

let browser: Browser;
let site: Awaited<ReturnType<typeof startTestSite>>;
let page: Page;
let execute: ReturnType<typeof createTools>['execute'];

function jpegDimensions(data: string): { width: number; height: number } {
  const bytes = Buffer.from(data, 'base64');
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) { offset++; continue; }
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++]!;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
    }
    offset += length;
  }
  throw new Error('JPEG dimensions were not found');
}

beforeAll(async () => {
  site = await startTestSite();
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage();
  execute = createTools({ page, executionId: 'browser-tools-test', vars: {} }, { maxObservedElements: 300 }).execute;
});
afterAll(async () => { await browser?.close(); await site?.close(); });

it('uses real keyboard events to satisfy keyboard-only login, including prefilled values', async () => {
  await page.goto(`${site.baseURL}/keyboard-login?namespace=tools`);
  await page.getByLabel('Username').fill('prefilled');
  const result = await execute({ op: 'type', target: { element: { by: 'label', value: 'Username' } }, value: 'demo' });
  expect(result).toMatchObject({ status: 'passed' });
  await execute({ op: 'type', target: { element: { by: 'label', value: 'Password' } }, value: 'demo-password', secret: true, blur: true });
  await execute({ op: 'press', target: { element: { by: 'role', role: 'button', name: 'Sign in' } }, key: 'Enter' });
  await expect.poll(() => page.getByRole('status').textContent()).toBe('Welcome, demo');
});

it('tries the first enabled visible locator and excludes hidden duplicates', async () => {
  await page.setContent('<input type="text" value="hidden" style="display:none"><input type="text" value="visible">');
  const target = { element: { by: 'css' as const, value: 'input[type="text"]' } };
  const result = await execute({ op: 'type', target, value: 'typed' });
  expect(result).toMatchObject({ status: 'passed' });
  await page.locator('input').nth(1).evaluate((input: HTMLInputElement) => {
    input.disabled = true;
    input.insertAdjacentHTML('afterend', '<input type="text">');
  });
  await expect(execute({ op: 'type', target, value: 'x' })).resolves.toMatchObject({ status: 'passed' });
  expect(await page.locator('input').nth(1).inputValue()).toBe('typed');
  expect(await page.locator('input').nth(2).inputValue()).toBe('x');
});

it('replays a visibility wait when a hidden duplicate precedes the visible match', async () => {
  await page.setContent('<a hidden>API 密钥</a><a>API 密钥</a>');
  const tools = createTools({ page, executionId: 'replay-wait', vars: {} }, { timeoutMs: 1_000 });
  const context = {
    signal: new AbortController().signal, tools, vars: {}, groupVars: {},
    assert: async () => ({ status: 'passed' as const, evidence: null }),
  };
  await executeReplayProgram(context, [{
    type: 'action',
    action: { op: 'wait', target: { element: { by: 'text', value: 'API 密钥' } }, state: 'visible' },
  }]);
});

it('replays a recorded option by name after the options change order', async () => {
  const alpha = '<button role="option" onclick="document.body.dataset.selected=\'alpha\'">Alpha</button>';
  const beta = '<button role="option" onclick="document.body.dataset.selected=\'beta\'">Beta</button>';
  await page.setContent('<div role="listbox">' + alpha + beta + '</div>');
  const context = { page, executionId: 'stable-target', pageId: 'stable-target-page', runId: 'stable-target-run', vars: {}, groupVars: {}, signal: new AbortController().signal, tools: { execute }, assert: async () => ({ status: 'passed', evidence: null }), handoff: async () => {}, emit: () => {} } as unknown as import('../../src/domain/execution.js').CaseContext;
  const recorder = new OperationRecorder({ runId: context.runId, executionId: context.executionId, caseId: 'stable-target', mode: 'model' });
  const action = { op: 'click' as const, target: { element: { by: 'css' as const, value: '[role="option"]:visible >> nth=0' } } };
  const result = await execute(action);
  recorder.record(context, 0, action, result);
  const operations = recorder.snapshot().operations;
  const recorded = operations[0]?.action;
  expect(recorded).toMatchObject({ target: { element: { by: 'role', role: 'option', name: 'Alpha', exact: true } } });
  expect(compileCandidate({ caseId: 'stable-target', operations, steps: [] }).source).not.toContain('nth=0');
  if (recorded?.op !== 'click') throw new Error('Expected a recorded click');

  await page.setContent('<div role="listbox">' + beta + alpha + '</div>');
  await executeReplayProgram(context, [{ type: 'action', action: recorded }]);
  expect(await page.locator('body').getAttribute('data-selected')).toBe('alpha');
});

it('recreates nested cross-origin frame locators after iframe replacement', async () => {
  await page.goto(`${site.baseURL}/frame-host`);
  const target = { frames: [{ selector: '#outer' }, { selector: '#inner' }], element: { by: 'label' as const, value: 'Frame value' } };
  await execute({ op: 'type', target, value: 'first' });
  expect(await page.locator('#outer').contentFrame().locator('#inner').contentFrame().getByLabel('Frame value').inputValue()).toBe('first');
  await page.locator('#outer').evaluate((iframe) => iframe.replaceWith(iframe.cloneNode(true)));
  const second = await execute({ op: 'type', target, value: 'after replacement' });
  expect(second).toMatchObject({ status: 'passed' });
  expect(await page.locator('#outer').contentFrame().locator('#inner').contentFrame().getByLabel('Frame value').inputValue()).toBe('after replacement');
});

it('supports select, check, wait, controlled input and bounded observations', async () => {
  await page.goto(`${site.baseURL}/browser-input`);
  expect(await execute({ op: 'type', target: { element: { by: 'label', value: 'Controlled' } }, value: 'abc' })).toMatchObject({ status: 'passed' });
  expect(await page.getByLabel('Controlled').inputValue()).toBe('abc');
  await execute({ op: 'select', target: { element: { by: 'label', value: 'Choice' } }, values: ['b'] });
  await execute({ op: 'check', target: { element: { by: 'label', value: 'Enabled' } }, checked: true });
  await execute({ op: 'wait', target: { element: { by: 'css', value: '#late' } }, state: 'visible' });
  const observation = await execute({ op: 'observe' });
  expect(observation).toMatchObject({ pageId: expect.any(String), url: expect.any(String), frames: expect.any(Array), elements: expect.any(Array) });
  expect((observation as { elements: unknown[] }).elements.length).toBeLessThanOrEqual(300);
});

it('applies the configured observation element limit', async () => {
  await page.setContent('<button>One</button><button>Two</button><button>Three</button>');
  const observation = await observePage(page, { maxElements: 2 }) as { elements: unknown[] };
  expect(observation.elements).toHaveLength(2);
});

it('marks hidden duplicate text and disabled controls in DOM observations', async () => {
  await page.setContent('<a hidden>API 密钥</a><a>API 密钥</a><button disabled>Create</button>');
  const observation = await observePage(page) as { elements: { text: string; visible: boolean; disabled: boolean }[] };
  expect(observation.elements.filter((element) => element.text === 'API 密钥').map((element) => element.visible)).toEqual([false, true]);
  expect(observation.elements.find((element) => element.text === 'Create')?.disabled).toBe(true);
});

it('applies the configured observation frame limit', async () => {
  await page.setContent('<iframe srcdoc="<button>Inner</button>"></iframe>');
  const observation = await observePage(page, { maxFrames: 1 }) as { frames: unknown[] };
  expect(observation.frames).toHaveLength(1);
});

it('uses the configured timeout for browser navigation', async () => {
  const goto = vi.fn(async () => undefined);
  const fakePage = { goto, setDefaultTimeout: vi.fn(), url: () => 'https://example.test/' } as unknown as Page;
  await createTools({ page: fakePage, executionId: 'timeout-test', vars: {} }, { timeoutMs: 321 }).execute({ op: 'navigate', url: 'https://example.test/' });
  expect(goto).toHaveBeenCalledWith('https://example.test/', { timeout: 321 });
});

it('requires exact secret input matching without returning the secret', async () => {
  await page.setContent('<label>Password <input aria-label="Password" type="password"></label><script>const input=document.querySelector("input");input.addEventListener("input",()=>{if(input.value.length)input.value="wrong"})</script>');
  const result = await execute({ op: 'type', target: { element: { by: 'label', value: 'Password' } }, value: 'right', secret: true });
  expect(result).toMatchObject({ status: 'error' });
  expect(JSON.stringify(result)).not.toContain('right');
  expect(JSON.stringify(result)).not.toContain('wrong');
});

it('rejects upload paths that escape an allowed root through a symlink', async ({ skip }) => {
  const runDir = await mkdtemp(join(tmpdir(), 'autotest-upload-root-'));
  const outsideDir = await mkdtemp(join(tmpdir(), 'autotest-upload-outside-'));
  try {
    const link = join(runDir, 'linked');
    try { await symlink(outsideDir, link, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(code ?? '')) { skip(); return; }
      throw error;
    }
    const file = join(outsideDir, 'secret.txt');
    await writeFile(file, 'outside root');
    await page.goto(`${site.baseURL}/browser-input`);
    const upload = createTools({ page, executionId: 'browser-tools-test', vars: {}, runDir }).execute;
    const result = await upload({ op: 'upload', target: { element: { by: 'label', value: 'Attachment' } }, files: [join(link, 'secret.txt')] });
    expect(result).toMatchObject({ status: 'error' });
  } finally { await Promise.all([rm(runDir, { recursive: true, force: true }), rm(outsideDir, { recursive: true, force: true })]); }
});

it('bounds accessible labels and optional screenshot payloads', async () => {
  await page.setContent(`<label>${'L'.repeat(500)}<input aria-label="${'A'.repeat(600)}"></label>`);
  await page.setViewportSize({ width: 2400, height: 1600 });
  const observation = await execute({ op: 'observe', screenshot: true }) as { elements: { label: string }[]; screenshot: { omitted?: boolean; reason?: string; width: number; height: number; data?: string } };
  expect(observation.elements[0]?.label.length).toBeLessThanOrEqual(200);
  expect(observation.screenshot.width).toBeLessThanOrEqual(1600);
  expect(observation.screenshot.height).toBeLessThanOrEqual(1200);
  if (observation.screenshot.data) expect(Buffer.byteLength(observation.screenshot.data, 'base64')).toBeLessThanOrEqual(1_048_576);
  else expect(observation.screenshot).toMatchObject({ omitted: true, reason: expect.any(String) });
});

it('clips and reports real screenshot dimensions when the browser viewport is null', async () => {
  const context = await browser.newContext({ viewport: null });
  const unboundedPage = await context.newPage();
  const session = await context.newCDPSession(unboundedPage);
  try {
    await session.send('Browser.getWindowForTarget').then(({ windowId }) => session.send('Browser.setWindowBounds', { windowId, bounds: { width: 2400, height: 1600, windowState: 'normal' } }));
    await unboundedPage.setContent('<main>Unbounded screenshot test</main>');
    expect(unboundedPage.viewportSize()).toBeNull();
    const observe = createTools({ page: unboundedPage, executionId: 'null-viewport-test', vars: {} }).execute;
    const result = await observe({ op: 'observe', screenshot: true }) as { screenshot: { width: number; height: number; data?: string; omitted?: boolean } };
    expect(result.screenshot.data).toBeTruthy();
    const actual = jpegDimensions(result.screenshot.data!);
    expect(actual).toEqual({ width: result.screenshot.width, height: result.screenshot.height });
    expect(actual.width).toBeLessThanOrEqual(1600);
    expect(actual.height).toBeLessThanOrEqual(1200);
  } finally { await session.detach(); await context.close(); }
});

it('marks press exceptions as uncertain without retrying the key action', async () => {
  await page.setContent('<label>Submit <input aria-label="Submit"></label>');
  const result = await execute({ op: 'press', target: { element: { by: 'label', value: 'Submit' } }, key: 'UnknownKey' });
  expect(result).toMatchObject({ status: 'error', uncertain: true });
});

it('validates actions and confines upload paths to the project or run directory', async () => {
  const invalid = await execute({ op: 'press', target: { element: { by: 'role', role: 'made-up', name: 'x' } }, key: 'Enter' } as never);
  expect(invalid).toMatchObject({ status: 'error' });
  const escaped = await execute({ op: 'upload', target: { element: { by: 'css', value: 'input[type=file]' } }, files: ['C:/outside/secret.txt'] });
  expect(escaped).toMatchObject({ status: 'error' });
  const runDir = await mkdtemp(join(tmpdir(), 'autotest-upload-'));
  try {
    const file = join(runDir, 'sample.txt');
    await writeFile(file, 'sample');
    await page.goto(`${site.baseURL}/browser-input`);
    const upload = createTools({ page, executionId: 'browser-tools-test', vars: {}, runDir }).execute;
    expect(await upload({ op: 'upload', target: { element: { by: 'label', value: 'Attachment' } }, files: [file] })).toMatchObject({ status: 'passed' });
    expect(await page.getByLabel('Attachment').evaluate((input: HTMLInputElement) => input.files?.[0]?.name)).toBe('sample.txt');
  } finally { await rm(runDir, { recursive: true, force: true }); }
});
