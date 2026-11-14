import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CaseContext } from '../../src/domain/execution.js';
import type { ProjectDefinition } from '../../src/domain/definitions.js';
import { createTools } from '../../src/browser/tools.js';
import { runFixedScript } from '../../src/scripts/loader.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { temporaryProject } from '../support/project.js';

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
afterAll(async () => { await browser?.close(); });

async function runLocaleSetup(html: string): Promise<{ language: string; menuText: string }> {
  const temporary = await temporaryProject();
  const page = await browser.newPage();
  page.setDefaultTimeout(500);
  try {
    const scriptPath = 'scripts/fixed/ensure-chinese.ts';
    await mkdir(join(temporary.root, dirname(scriptPath)), { recursive: true });
    await writeFile(join(temporary.root, scriptPath), await readFile(resolve(import.meta.dirname, '../../scripts/fixed/ensure-chinese.ts'), 'utf8'));
    const project = {
      root: temporary.root,
      cases: { localization: { id: 'localization', name: 'Localization', enabled: true, mode: 'steps', steps: [], beforeEach: [{ ref: scriptPath }], cleanup: [], allowReplaySideEffects: false } },
      groups: {}, models: {}, maxGroups: 1, maxCases: 1, timeouts: {},
      execution: { agent: { maxTurns: 1, maxOutputTokens: 256 }, model: { assertionOutputTokens: 256, diagnosisOutputTokens: 256, retryAttempts: 1, retryInitialDelayMs: 10 }, observation: { maxElements: 20, maxFrames: 5 } },
      repair: { enabled: false, maxAttempts: 0, allowSideEffects: false },
    } as unknown as ProjectDefinition;
    const snapshot = await createSnapshot(project, 'localization-test');
    const vars = {};
    const context = {
      context: page.context(), page, runId: 'localization-test', executionId: 'localization-test', pageId: 'localization-test',
      vars, groupVars: {}, signal: new AbortController().signal,
      tools: createTools({ page, executionId: 'localization-test', vars }, { timeoutMs: 500 }),
      assert: async () => ({ status: 'passed' as const, evidence: null }),
    } as unknown as CaseContext;
    await page.setContent(html);
    await page.evaluate(() => {
      const menu = document.querySelector<HTMLAnchorElement>('a[href="/keys"]');
      const toggle = document.querySelector<HTMLButtonElement>('button[title="English"]');
      if (menu && toggle) {
        menu.hidden = true;
        toggle.hidden = true;
        setTimeout(() => { menu.hidden = false; toggle.hidden = false; }, 100);
      }
      document.querySelector('button[title="English"]')?.addEventListener('click', () => {
        const option = document.createElement('button');
        option.textContent = '🇨🇳中文';
        option.addEventListener('click', () => {
          document.querySelector('a')!.textContent = 'API 密钥';
          document.documentElement.lang = 'zh-CN';
        });
        document.body.append(option);
      });
    });
    await runFixedScript(snapshot, 'scripts/fixed/ensure-chinese.ts', context);
    return { language: (await page.locator('html').getAttribute('lang')) ?? '', menuText: (await page.getByRole('link').textContent())?.trim() ?? '' };
  } finally {
    await page.close();
    await temporary.dispose();
  }
}

describe('Chinese localization setup script', () => {
  it('switches an English API menu to Chinese before replaying localized actions', async () => {
    await expect(runLocaleSetup('<html lang="en"><a href="/keys">API Keys</a><button title="English">🇺🇸EN</button></html>'))
      .resolves.toEqual({ language: 'zh-CN', menuText: 'API 密钥' });
  });

  it('leaves an already Chinese API menu unchanged', async () => {
    await expect(runLocaleSetup('<html lang="zh-CN"><a href="/keys">API 密钥</a></html>'))
      .resolves.toEqual({ language: 'zh-CN', menuText: 'API 密钥' });
  });
});
