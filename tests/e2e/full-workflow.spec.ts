import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { temporaryProject } from '../support/project.js';
import { startModelServer, sendJson } from '../support/model-server.js';
import { generateFixtures } from '../../src/fixtures/generate.js';
import { startFixtureSite } from '../../src/fixtures/server.js';
import { createApplication } from '../../src/app/composition.js';
import { createServer } from '../../src/server/app.js';
import type { RunResult } from '../../src/domain/execution.js';

async function cli(root: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, FIXTURE_PASSWORD: 'demo-password' }; delete env.FORCE_COLOR;
    const child = spawn(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), resolve('src/cli/main.ts'), ...args, '--root', root], { windowsHide: true, env });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once('error', reject); child.once('close', (code) => done({ code, stdout, stderr }));
  });
}
function parseRun(output: string): RunResult { return JSON.parse(output.trim().split(/\r?\n/).at(-1)!) as RunResult; }

test('generated site, CLI model run, Web activation, pure replay, independent repair preserve the original failure', async ({ page }) => {
  test.setTimeout(120_000);
  const temp = await temporaryProject();
  const previousFixturePassword = process.env.FIXTURE_PASSWORD;
  process.env.FIXTURE_PASSWORD = 'demo-password';
  const manifest = await generateFixtures(temp.root);
  const site = await startFixtureSite(manifest);
  let changed = false;
  const model = await startModelServer((request, response) => {
    const messages = request.body.messages as Array<{ role: string }>;
    const calls = messages.some((item) => item.role === 'tool') ? [] : [
      { id: 'navigate', function: { name: 'navigate', arguments: JSON.stringify({ url: `${site.baseURL}/login?namespace=workflow` }) } },
      { id: 'username', function: { name: 'type', arguments: JSON.stringify({ target: { element: { by: 'label', value: changed ? 'Account' : 'Username', exact: true } }, value: 'demo' }) } },
      { id: 'password', function: { name: 'type', arguments: JSON.stringify({ target: { element: { by: 'label', value: 'Password', exact: true } }, valueRef: 'password', secret: true }) } },
      { id: 'submit', function: { name: 'click', arguments: JSON.stringify({ target: { element: { by: 'role', role: 'button', name: 'Sign in', exact: true } } }) } },
      { id: 'welcome', function: { name: 'wait', arguments: JSON.stringify({ target: { element: { by: 'text', value: 'Welcome, demo', exact: true } }, state: 'visible' }) } },
      { id: 'verify', function: { name: 'assert', arguments: JSON.stringify({ assertion: { kind: 'text', text: 'Welcome, demo', state: 'visible' } }) } },
    ];
    sendJson(response, 200, { choices: [{ message: { content: calls.length ? '' : 'Completed', ...(calls.length ? { tool_calls: calls.map((item) => ({ ...item, type: 'function' })) } : {}) }, finish_reason: calls.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } });
  });
  await mkdir(join(temp.root, 'scripts/fixed'), { recursive: true });
  await writeFile(join(temp.root, 'scripts/fixed/prepare.ts'), "export default async function(ctx) { ctx.vars.password = process.env.FIXTURE_PASSWORD; return null; }");
  await writeFile(join(temp.root, 'cases/login.yaml'), stringify({
    id: 'login', name: '工作流登录', mode: 'steps', allowReplaySideEffects: true,
    beforeEach: [{ ref: 'scripts/fixed/prepare.ts' }],
    steps: [{ type: 'ai', instruction: 'Sign in using demo and password reference, then assert Welcome, demo.' }, { type: 'assert', kind: 'text', text: 'Welcome, demo', state: 'visible' }],
  }));
  await writeFile(join(temp.root, 'groups/workflow.yaml'), stringify({ id: 'workflow', name: '工作流', cases: ['login'], repair: { enabled: true, maxAttempts: 1, allowSideEffects: true } }));
  await writeFile(join(temp.root, 'autotest.yaml'), stringify({
    baseURL: site.baseURL, timeouts: { assertion: 2000, cleanup: 5000 },
    execution: { agent: { maxTurns: 60, maxOutputTokens: 2222 } },
    cases: ['cases/*.yaml'], groups: ['groups/*.yaml'],
    models: { stub: { adapter: 'compatible', baseURL: model.baseURL, model: 'protocol-stub' } }, defaultModel: 'stub',
    repair: { enabled: true, maxAttempts: 1, allowSideEffects: true },
  }));
  const application = await createApplication(temp.root);
  const server = await createServer(application, { port: 0 });
  try {
    await page.goto(server.url);
    await page.getByRole('link', { name: '用例', exact: true }).click();
    await page.getByRole('button', { name: '工作流登录', exact: false }).click();
    await page.getByLabel('用例名称').fill('工作流登录：Web 编辑');
    await page.getByRole('button', { name: '保存用例', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('用例已保存');
    const first = await cli(temp.root, ['run', '--group', 'workflow', '--mode', 'model']);
    expect(first.stderr, first.stdout).toBe('');
    expect(first.code, first.stdout).toBe(0);
    expect(parseRun(first.stdout).cases[0]?.modelCalls).toBeGreaterThan(0);
    expect(model.requests[0]?.body.max_tokens).toBe(2222);
    const versions = await application.versions.list('login');
    expect(versions).toHaveLength(1);
    const selection = [{ caseId: 'login', groupId: 'workflow', version: versions[0]!.version }];

    await page.getByRole('link', { name: '脚本与版本', exact: true }).click();
    await page.getByRole('button', { name: /工作流登录.*login.*1 个版本/ }).click();
    await page.getByRole('button', { name: `查看版本 ${versions[0]!.version}`, exact: true }).click();
    await page.getByRole('combobox', { name: '执行范围', exact: true }).selectOption('workflow');
    await page.getByRole('button', { name: '验证成功后启用', exact: true }).click();
    await page.getByRole('button', { name: '确认验证并启用', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('1 项已启用');
    const callsBeforeReplay = model.requests.length;
    const replay = await cli(temp.root, ['run', '--group', 'workflow', '--mode', 'replay']);
    expect(replay.code, replay.stdout + replay.stderr).toBe(0);
    expect(model.requests).toHaveLength(callsBeforeReplay);

    const loginPath = join(manifest.htmlDir, 'login.html');
    await writeFile(loginPath, (await readFile(loginPath, 'utf8')).replace('Username <input', 'Account <input'));
    changed = true;
    const failure = await cli(temp.root, ['run', '--group', 'workflow', '--mode', 'replay']);
    expect(failure.code, failure.stdout + failure.stderr).toBe(1);
    const result = parseRun(failure.stdout);
    expect(result.cases[0]?.status).not.toBe('passed');
    expect(result.repairs?.[0]?.attempt?.status).toBe('passed');
    expect(result.repairs?.[0]?.attempt?.parentExecutionId).toBe(result.cases[0]?.executionId);
    expect(result.repairs?.[0]?.candidate?.version).not.toBe(versions[0]!.version);
    const pointer = JSON.parse(await readFile(join(temp.root, 'scripts/generated/login/active.json'), 'utf8')) as { selection: { version: string } };
    expect(pointer.selection.version).toBe(versions[0]!.version);
  } finally {
    await server.close(); await application.close(); await model.close(); await site.close(); await temp.dispose();
    if (previousFixturePassword === undefined) delete process.env.FIXTURE_PASSWORD; else process.env.FIXTURE_PASSWORD = previousFixturePassword;
  }
});

test('CLI exits failed when an unattended handoff times out', async () => {
  const temp = await temporaryProject();
  const manifest = await generateFixtures(temp.root);
  const site = await startFixtureSite(manifest);
  await mkdir(join(temp.root, 'scripts/fixed'), { recursive: true });
  await writeFile(join(temp.root, 'scripts/fixed/handoff.ts'), "export default async function(ctx) { await ctx.handoff('operator input required'); return null; }");
  await writeFile(join(temp.root, 'autotest.yaml'), stringify({
    baseURL: site.baseURL,
    timeouts: { handoff: 250, cleanup: 1000 },
    cases: { handoff: { id: 'handoff', name: '无人接管超时', mode: 'steps', steps: [{ type: 'script', ref: 'scripts/fixed/handoff.ts' }] } },
    groups: { unattended: { id: 'unattended', name: '无人接管', cases: ['handoff'] } },
  }));
  try {
    const result = await cli(temp.root, ['run', '--group', 'unattended']);
    expect(result.code, result.stdout + result.stderr).toBe(1);
    expect(parseRun(result.stdout).cases[0]?.status).not.toBe('passed');
    expect(parseRun(result.stdout).errors).toEqual([]);
  } finally {
    await site.close(); await temp.dispose();
  }
});
