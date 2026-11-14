import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createApplication } from '../../src/app/composition.js';
import { DEFAULT_MODEL } from '../../src/app/service.js';
import type { CaseContext } from '../../src/domain/execution.js';
import { createTools } from '../../src/browser/tools.js';
import { runAssertion } from '../../src/engine/step-runner.js';
import { runAgent } from '../../src/models/agent.js';
import { createModel } from '../../src/models/registry.js';

const enabled = process.env.AUTOTEST_LIVE === '1';
describe('explicit live model verification', () => {
  for (const protocol of ['compatible', 'anthropic'] as const) {
    const configured = protocol === 'compatible' || Boolean(process.env.AUTOTEST_LIVE_ANTHROPIC_KEY && process.env.AUTOTEST_LIVE_ANTHROPIC_MODEL && process.env.AUTOTEST_LIVE_ANTHROPIC_BASE_URL);
    it.skipIf(!enabled || !configured)(`${protocol}: performs a browser action and verifies fresh semantic evidence`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'autotest-live-'));
      const application = await createApplication(process.cwd());
      const project = await application.loadProject();
      const id = project.defaultModel ?? Object.keys(project.models)[0]!;
      const config = protocol === 'compatible' ? project.models[id] ?? DEFAULT_MODEL : {
        adapter: 'anthropic', baseURL: process.env.AUTOTEST_LIVE_ANTHROPIC_BASE_URL!, model: process.env.AUTOTEST_LIVE_ANTHROPIC_MODEL!, vision: false, tools: true,
      };
      const key = protocol === 'compatible' ? await application.resolveModelKey(id, project) : process.env.AUTOTEST_LIVE_ANTHROPIC_KEY;
      if (!key) throw new Error('Explicit live run requires a configured provider credential');
      const model = createModel({ ...config, apiKeyEnv: 'LIVE_KEY' }, { LIVE_KEY: key });
      const server = createServer((_request, response) => response.end('<!doctype html><button onclick="document.querySelector(\'output\').textContent=\'已完成\'">完成任务</button><output>等待操作</output>'));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Live fixture did not start');
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${address.port}`);
        const ctx: CaseContext = {
          context, page, runId: 'live', executionId: 'live', pageId: 'live', vars: {}, groupVars: {}, signal: AbortSignal.timeout(120_000),
          tools: { execute: async () => null }, assert: async () => ({ status: 'pending', evidence: null }), handoff: async () => { throw new Error('Live test cannot request human input'); }, emit: () => {},
        };
        ctx.tools = createTools({ ...ctx, projectRoot: directory, runDir: directory });
        ctx.assert = (assertion) => runAssertion(assertion, ctx, { model });
        const result = await runAgent('点击“完成任务”按钮，然后确认页面显示已完成。', ctx, { model, expected: '页面输出显示“已完成”' });
        expect(await page.locator('output').textContent()).toBe('已完成');
        expect(result.assertions.length).toBeGreaterThan(0);
        expect(result.assertions.every((item) => item.status === 'passed')).toBe(true);
        expect(result.modelCalls).toBeGreaterThan(0);
      } finally {
        await browser.close();
        server.close(); server.closeAllConnections(); await once(server, 'close');
        await application.close(); await rm(directory, { recursive: true, force: true });
      }
    }, 150_000);
  }
});
