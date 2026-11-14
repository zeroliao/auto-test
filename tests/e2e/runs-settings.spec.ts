import { test, expect } from './support.js';
import type { CaseResult } from '../../src/domain/execution.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ProjectRepository } from './support.js';

test('starts a scoped run from the unified test flow', async ({ page, uiURL, projectRoot }) => {
  await mkdir(join(projectRoot, 'cases'), { recursive: true });
  await mkdir(join(projectRoot, 'groups'), { recursive: true });
  await writeFile(join(projectRoot, 'cases/customer.yaml'), 'id: customer\nname: 创建客户\nmode: natural\ndescription: 创建客户\nexpected: 客户出现在列表\n');
  await writeFile(join(projectRoot, 'cases/orders.yaml'), 'id: orders\nname: 查看订单\nmode: natural\ndescription: 查看订单\nexpected: 订单列表显示\n');
  await writeFile(join(projectRoot, 'groups/regression.yaml'), 'id: regression\nname: 客户回归\ncases: [customer, orders]\n');
  await writeFile(join(projectRoot, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\ncases: [cases/*.yaml]\ngroups: [groups/*.yaml]\n');

  let submitted: Record<string, unknown> | undefined;
  const run = { runId: 'flow-run', cases: [], errors: [], groupIssues: [] };
  await page.route('**/api/runs', async (route) => {
    if (route.request().method() === 'POST') {
      submitted = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ json: { runId: 'flow-run' } });
      return;
    }
    await route.fulfill({ json: [] });
  });
  await page.route('**/api/runs/flow-run', (route) => route.fulfill({ json: run }));
  await page.route('**/api/runs/flow-run/events?*', (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));
  await page.route('**/api/handoffs', (route) => route.fulfill({ json: { handoffs: [] } }));

  await page.goto(uiURL);
  await expect(page.getByRole('heading', { name: '运行测试' })).toBeVisible();
  await page.getByLabel('选择测试组 客户回归').check();
  await page.getByLabel('选择用例 查看订单').uncheck();
  await page.getByRole('button', { name: '仅回放', exact: true }).click();
  await page.getByLabel('显示浏览器').check();
  await page.getByRole('button', { name: '开始运行', exact: true }).click();
  await expect.poll(() => submitted).toMatchObject({
    groupIds: ['regression'],
    caseIds: ['customer'],
    mode: 'replay',
    headed: true,
  });
});

test('preselects a standalone case from its quick-run route', async ({ page, uiURL, projectRoot }) => {
  await mkdir(join(projectRoot, 'cases'), { recursive: true });
  await writeFile(join(projectRoot, 'cases/customer.yaml'), 'id: customer\nname: 创建客户\nmode: natural\ndescription: 创建客户\nexpected: 客户出现在列表\n');

  let submitted: Record<string, unknown> | undefined;
  await page.route('**/api/runs', async (route) => {
    if (route.request().method() === 'POST') {
      submitted = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ json: { runId: 'standalone-run' } });
      return;
    }
    await route.fulfill({ json: [] });
  });
  await page.route('**/api/handoffs', (route) => route.fulfill({ json: { handoffs: [] } }));
  await page.route('**/api/runs/standalone-run', (route) => route.fulfill({ json: { runId: 'standalone-run', cases: [], errors: [], groupIssues: [] } }));
  await page.route('**/api/runs/standalone-run/events?*', (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));

  await page.goto(`${uiURL}#runs/new?caseId=customer`);
  await expect(page.getByRole('heading', { name: '运行测试' })).toBeVisible();
  await expect(page.getByLabel('选择独立用例 创建客户')).toBeChecked();
  await page.getByRole('button', { name: '开始运行', exact: true }).click();
  await expect.poll(() => submitted).toMatchObject({ caseIds: ['customer'], standalone: true, mode: 'auto', headed: false });
});

test('opens a completed run from the history view', async ({ page, uiURL }) => {
  const run = { runId: 'history-run', cases: [], errors: [], groupIssues: [] };
  await page.route('**/api/runs', (route) => route.fulfill({ json: [{ runId: 'history-run', status: 'completed', result: run }] }));
  await page.route('**/api/runs/history-run', (route) => route.fulfill({ json: run }));
  await page.route('**/api/runs/history-run/events?*', (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));
  await page.route('**/api/handoffs', (route) => route.fulfill({ json: { handoffs: [] } }));

  await page.goto(`${uiURL}#runs/history`);
  await expect(page.getByRole('heading', { name: '运行记录' })).toBeVisible();
  await page.getByRole('button', { name: /history-run/ }).click();
  await expect(page.getByRole('link', { name: 'HTML 报告' })).toHaveAttribute('href', '/api/runs/history-run/reports/html');
});

test('does not show a missing-run error while a known run is still running', async ({ page, uiURL }) => {
  const runId = 'pending-run';
  const result = { runId, cases: [], errors: [], groupIssues: [] };
  let completed = false;
  await page.route('**/api/runs', (route) => route.fulfill({
    json: [completed ? { runId, status: 'completed', result } : { runId, status: 'running' }],
  }));
  await page.route(`**/api/runs/${runId}`, (route) => completed
    ? route.fulfill({ json: result })
    : route.fulfill({ status: 404, json: { error: 'Run not found' } }));
  await page.route(`**/api/runs/${runId}/events?*`, (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));

  const pendingResponse = page.waitForResponse((response) => response.url().endsWith(`/api/runs/${runId}`) && response.status() === 404);
  await page.goto(`${uiURL}#runs/${runId}`);
  await pendingResponse;
  await expect(page.getByRole('button', { name: '停止运行' })).toBeVisible();

  completed = true;
  await expect(page.getByRole('link', { name: 'HTML 报告' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('recovers when a newly started run is briefly missing from the run list', async ({ page, uiURL, projectRoot }) => {
  await mkdir(join(projectRoot, 'cases'), { recursive: true });
  await writeFile(join(projectRoot, 'cases/customer.yaml'), 'id: customer\nname: 创建客户\nmode: natural\ndescription: 创建客户\nexpected: 客户出现在列表\n');
  await writeFile(join(projectRoot, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\ncases: [cases/*.yaml]\n');

  const runId = 'new-run';
  const result = { runId, cases: [], errors: [], groupIssues: [] };
  let listRequests = 0;
  await page.route('**/api/runs', (route) => {
    if (route.request().method() === 'POST') return route.fulfill({ json: { runId } });
    listRequests += 1;
    return route.fulfill({ json: listRequests < 6 ? [] : [{ runId, status: 'completed', result }] });
  });
  await page.route(`**/api/runs/${runId}`, (route) => route.fulfill({ status: 404, json: { error: 'Run not found' } }));
  await page.route(`**/api/runs/${runId}/events?*`, (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));
  await page.route('**/api/handoffs', (route) => route.fulfill({ json: { handoffs: [] } }));

  await page.goto(`${uiURL}#runs/new?caseId=customer`);
  await page.getByRole('button', { name: '开始运行', exact: true }).click();
  await expect(page.getByRole('link', { name: 'HTML 报告' })).toBeVisible();
  expect(listRequests).toBeGreaterThanOrEqual(6);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('pendingRun:new-run'))).toBeNull();

  await page.goto(`${uiURL}#runs/missing-run`);
  await expect(page.getByRole('alert')).toContainText('Run not found');
});

test('keeps regression failure separate from repair, resumes handoffs, and restores the run after refresh', async ({ page, uiURL }) => {
  const failed: CaseResult = { executionId: 'original', groupId: 'g', caseId: 'c', mode: 'replay', status: 'failed', reason: '旧定位失效', cleanup: { status: 'passed', errors: [] }, assertions: [{ status: 'failed', evidence: '按钮未找到' }], artifacts: ['artifacts/failure.png'], usage: { inputTokens: null, outputTokens: null }, modelCalls: 0, startedAt: '2026-11-14T00:00:00Z', endedAt: '2026-11-14T00:00:01Z', activeMs: 1000, handoffMs: 0, executionSummary: [{ seq: 1, purpose: '点击保存', result: 'failed', reason: '旧定位失效', fixSuggestion: '检查按钮名称' }] };
  const run = { runId: 'run-ui', cases: [failed], repairs: [{ originalExecutionId: 'original', groupId: 'g', caseId: 'c', diagnosis: '按钮名称变化', attempt: { ...failed, executionId: 'repair', parentExecutionId: 'original', mode: 'model', status: 'passed', artifacts: [] } }], errors: [], groupIssues: [] };
  let handoffWaiting = true;
  await page.route('**/api/runs', (route) => route.fulfill({ json: [{ runId: 'run-ui', status: 'completed', result: run }] }));
  await page.route('**/api/runs/run-ui', (route) => route.fulfill({ json: run }));
  await page.route('**/api/runs/run-ui/events?*', (route) => route.fulfill({ contentType: 'text/event-stream', body: 'id: 1\nevent: run.completed\ndata: {"seq":1,"runId":"run-ui","at":"2026-11-14T00:00:01Z","type":"run.completed","data":null}\n\nid: 2\nevent: candidate.unavailable\ndata: {"seq":2,"runId":"run-ui","at":"2026-11-14T00:00:02Z","type":"candidate.unavailable","data":{"reason":"Compilation unavailable"}}\n\n' }));
  await page.route('**/api/handoffs', (route) => route.fulfill({ json: { handoffs: handoffWaiting ? [{ id: 'handoff-1', runId: 'run-ui', executionId: 'original', pageId: 'page-local', reason: '完成辅助认证', status: 'waiting', timeoutMs: 300000, createdAt: '2026-11-14T00:00:00Z' }] : [] } }));
  await page.route('**/api/handoffs/handoff-1/resume', (route) => { handoffWaiting = false; return route.fulfill({ json: { resumed: true } }); });
  await page.goto(`${uiURL}#runs/run-ui`);
  await expect(page.getByText('原始回归：失败', { exact: true })).toBeVisible();
  await expect(page.getByText('候选版本不可用', { exact: true })).toBeVisible();
  await expect(page.getByText('独立修复尝试', { exact: true })).toBeVisible();
  await expect(page.getByText('旧定位失效', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('page-local', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '继续执行' }).click();
  await expect(page.getByRole('status')).toContainText('已请求继续');
  await page.reload();
  await expect(page.getByText('原始回归：失败', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'HTML 报告' })).toHaveAttribute('href', '/api/runs/run-ui/reports/html');
  await expect(page.getByRole('link', { name: 'artifacts/failure.png' })).toHaveAttribute('href', '/api/runs/run-ui/artifacts/failure');
});

test('saves settings while preserving file-backed entity ownership', async ({ page, uiURL, projectRoot }) => {
  await mkdir(join(projectRoot, 'cases'), { recursive: true });
  await mkdir(join(projectRoot, 'groups'), { recursive: true });
  await writeFile(join(projectRoot, 'cases/one.yaml'), 'id: one\nname: Original\nmode: natural\ndescription: Inspect\nexpected: Visible\n');
  await writeFile(join(projectRoot, 'groups/suite.yaml'), 'id: suite\nname: Suite\ncases: [one]\n');
  const configPath = join(projectRoot, 'autotest.yaml');
  await writeFile(configPath, `${await readFile(configPath, 'utf8')}cases: [cases/*.yaml]\ngroups: [groups/*.yaml]\n`);
  await page.goto(`${uiURL}#settings`);
  await page.getByRole('button', { name: '重新载入' }).click();
  await expect(page.getByLabel('目标地址')).toHaveValue('http://127.0.0.1:9999');
  await page.getByLabel('目标地址').fill('http://127.0.0.1:9876');
  await page.getByRole('button', { name: 'YAML 查看与编辑' }).click();
  await expect(page.getByLabel('项目配置 YAML')).toHaveValue(/cases:/);
  await page.getByRole('button', { name: '保存项目设置', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('项目设置已保存');
  expect(parse(await readFile(configPath, 'utf8'))).toMatchObject({ baseURL: 'http://127.0.0.1:9876', cases: ['cases/*.yaml'], groups: ['groups/*.yaml'] });
  await writeFile(join(projectRoot, 'cases/one.yaml'), 'id: one\nname: External change\nmode: natural\ndescription: Inspect\nexpected: Visible\n');
  expect((await new ProjectRepository(projectRoot).load()).cases.one?.name).toBe('External change');
});

test('edits the authoritative TypeScript config without creating ignored YAML settings', async ({ page, uiURL, projectRoot }) => {
  const configPath = join(projectRoot, 'autotest.config.ts');
  await writeFile(configPath, "export default { baseURL: 'http://127.0.0.1:1234' };\n");
  let savedSettings: Record<string, unknown> | undefined;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/settings') && request.method() === 'PUT') savedSettings = request.postDataJSON() as Record<string, unknown>;
  });
  await page.goto(`${uiURL}#settings`);
  await expect(page.getByText('TypeScript 配置使用源码编辑，保存会更新当前配置文件。')).toBeVisible();
  const editor = page.getByLabel('项目配置源代码');
  await editor.fill("export default { baseURL: 'http://127.0.0.1:5678' };\n");
  await expect(editor).toHaveValue(/5678/);
  await page.getByRole('button', { name: '保存项目设置', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('项目设置已保存');
  expect(savedSettings).toMatchObject({ path: 'autotest.config.ts', content: expect.stringContaining('5678') });
  expect(await readFile(configPath, 'utf8')).toContain('5678');
  expect((await new ProjectRepository(projectRoot).load()).baseURL).toBe('http://127.0.0.1:5678');
  expect(await readFile(join(projectRoot, 'autotest.yaml'), 'utf8')).not.toContain('5678');
});

test('writes local model keys without returning them to the UI or keeping the input after save', async ({ page, uiURL }) => {
  await page.goto(`${uiURL}#settings`);
  const responses: string[] = [];
  page.on('response', (response) => { if (response.url().includes('/api/')) void response.text().then((body) => responses.push(body)).catch(() => {}); });
  await page.getByLabel('密钥所属模型').selectOption('local');
  await page.getByLabel('新 API 密钥').fill('test-only-ui-value');
  await page.getByRole('button', { name: '保存密钥', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('密钥已更新');
  await expect(page.getByLabel('新 API 密钥')).toHaveValue('');
  await page.reload();
  await page.getByLabel('密钥所属模型').selectOption('local');
  await expect(page.getByText('已配置', { exact: true })).toBeVisible();
  await expect(page.getByLabel('新 API 密钥')).toHaveValue('');
  expect(responses.join('\n')).not.toContain('test-only-ui-value');
});
