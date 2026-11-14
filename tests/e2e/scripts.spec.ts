import { test, expect } from './support.js';
import { VersionStore } from '../../src/scripts/versions.js';
import { dependencyFingerprint } from '../../src/scripts/activation.js';
import { ProjectRepository } from '../../src/project/repository.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('keeps pinned candidate selections, separates validate/activate, and publishes edits as new versions', async ({ page, uiURL, projectRoot }) => {
  await writeFile(join(projectRoot, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\ndefaultModel: local\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\ncases:\n  c:\n    id: c\n    name: 客户流程\n    mode: natural\n    description: 检查客户\ngroups:\n  g:\n    id: g\n    name: 客户回归\n    cases: [c]\n');
  const project = await new ProjectRepository(projectRoot).load();
  const fingerprint = await dependencyFingerprint(project, { caseId: 'c', groupId: 'g' });
  const store = new VersionStore(projectRoot);
  const first = await store.create({ caseId: 'c', source: 'export default async () => 1;', fingerprint, sourceRunId: 'source-1', mode: 'script', dependencies: [] });
  const second = await store.create({ caseId: 'c', source: 'export default async () => 2;', fingerprint, sourceRunId: 'source-2', mode: 'hybrid', dependencies: [] });
  await page.goto(`${uiURL}#scripts`);
  await page.getByRole('button', { name: `查看版本 ${first.version}`, exact: true }).click();
  await page.getByLabel('执行范围').selectOption('g');
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('button', { name: '直接启用', exact: true }).click();
  await page.getByRole('button', { name: '确认直接启用', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('1 项已启用');
  expect((await store.active('c', fingerprint))?.version).toBe(first.version);
  await page.getByRole('button', { name: `查看版本 ${second.version}`, exact: true }).click();
  await page.getByRole('button', { name: '源码与对比', exact: true }).click();
  await expect(page.getByLabel('生成脚本源代码')).toHaveValue('export default async () => 2;');
  await page.getByLabel('生成脚本源代码').fill('export default async () => 3;');
  await page.getByRole('button', { name: '保存为新候选' }).click();
  await expect(page.getByRole('status')).toContainText('新候选已保存');
  expect(await store.list('c')).toHaveLength(3);
  expect(await store.readSource(second)).toBe('export default async () => 2;');
  expect((await store.active('c', fingerprint))?.version).toBe(first.version);
});

test('validated batch activation enables passing candidates and leaves failed selections unchanged', async ({ page, uiURL, projectRoot }) => {
  await writeFile(join(projectRoot, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\ndefaultModel: local\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\ncases:\n  c:\n    id: c\n    name: 通过候选\n    mode: natural\n    description: 检查客户\n  d:\n    id: d\n    name: 失败候选\n    mode: natural\n    description: 检查订单\ngroups:\n  g:\n    id: g\n    name: 客户回归\n    cases: [c, d]\n');
  const project = await new ProjectRepository(projectRoot).load(); const store = new VersionStore(projectRoot);
  const fingerprints = { c: await dependencyFingerprint(project, { caseId: 'c', groupId: 'g' }), d: await dependencyFingerprint(project, { caseId: 'd', groupId: 'g' }) };
  const cOld = await store.create({ caseId: 'c', source: 'export default async () => null;', fingerprint: fingerprints.c, sourceRunId: 'old-c', mode: 'script', dependencies: [] });
  const dOld = await store.create({ caseId: 'd', source: 'export default async () => null;', fingerprint: fingerprints.d, sourceRunId: 'old-d', mode: 'script', dependencies: [] });
  await page.goto(`${uiURL}#scripts`);
  await page.getByRole('button', { name: '批量处理', exact: true }).click();
  await page.getByLabel('候选版本 c', { exact: true }).selectOption(cOld.version);
  await page.getByLabel('候选版本 d', { exact: true }).selectOption(dOld.version);
  await page.getByLabel('执行范围').selectOption('g');
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('button', { name: '直接启用', exact: true }).click();
  await page.getByRole('button', { name: '确认直接启用', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('2 项已启用');
  const cPass = await store.create({ caseId: 'c', source: 'export default async () => { /* always-pass */ return null; };', fingerprint: fingerprints.c, sourceRunId: 'repair-c', mode: 'script', dependencies: [] });
  const dFail = await store.create({ caseId: 'd', source: 'export default async () => { /* always-fail */ return null; };', fingerprint: fingerprints.d, sourceRunId: 'repair-d', mode: 'hybrid', dependencies: [] });
  await page.reload();
  await page.getByRole('button', { name: '批量处理', exact: true }).click();
  await page.getByLabel('执行范围').selectOption('g');
  await page.getByLabel('候选版本 c', { exact: true }).selectOption(cPass.version);
  await page.getByLabel('候选版本 d', { exact: true }).selectOption(dFail.version);
  let submitted: { selections: { caseId: string; version: string; groupId?: string }[]; strategy: string } | undefined;
  await page.route('**/api/scripts/activate', async (route) => {
    submitted = route.request().postDataJSON() as typeof submitted;
    return route.fulfill({ json: [
      { selection: { caseId: 'c', version: cPass.version, groupId: 'g' }, enabled: true },
      { selection: { caseId: 'd', version: dFail.version, groupId: 'g' }, enabled: false, reason: 'candidate rejected' },
    ] });
  });
  await page.getByRole('button', { name: '验证成功后启用', exact: true }).click();
  await page.getByRole('button', { name: '确认验证并启用', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('1 项已启用');
  await expect(page.getByRole('button', { name: '验证成功后启用', exact: true })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(submitted).toMatchObject({ strategy: 'validated', selections: [{ caseId: 'c', version: cPass.version, groupId: 'g' }, { caseId: 'd', version: dFail.version, groupId: 'g' }] });
  expect((await store.active('d', fingerprints.d))?.version).toBe(dOld.version);
  await expect(page.getByText('candidate rejected')).toBeVisible();
});

test('reviews candidate source, verification outcome, and group impact before activation', async ({ page, uiURL, projectRoot }) => {
  await mkdir(join(projectRoot, 'scripts/fixed'), { recursive: true });
  await writeFile(join(projectRoot, 'scripts/fixed/customer.ts'), 'export const value = 1;');
  await writeFile(join(projectRoot, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\ndefaultModel: local\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\ncases:\n  c:\n    id: c\n    name: 客户流程\n    mode: natural\n    description: 检查客户\ngroups:\n  g:\n    id: g\n    name: 客户回归\n    cases: [c]\n');
  const project = await new ProjectRepository(projectRoot).load();
  const fingerprint = await dependencyFingerprint(project, { caseId: 'c', groupId: 'g' });
  const store = new VersionStore(projectRoot);
  const baseline = await store.create({ caseId: 'c', source: 'export default async () => 1;', fingerprint, sourceRunId: 'baseline-run', mode: 'script', dependencies: [] });
  const candidate = await store.create({ caseId: 'c', source: 'export default async () => 2;', fingerprint, sourceRunId: 'candidate-run', mode: 'hybrid', dependencies: ['scripts/fixed/customer.ts'] });
  await page.route('**/api/scripts/validate', (route) => route.fulfill({ json: [{ runId: 'validation-run', cases: [{ status: 'passed' }], errors: [] }] }));
  let activated = false;
  await page.route('**/api/scripts/activate', async (route) => {
    activated = true;
    return route.fulfill({ json: [{ selection: { caseId: 'c', version: candidate.version, groupId: 'g' }, enabled: true }] });
  });

  await page.goto(`${uiURL}#scripts`);
  await page.setViewportSize({ width: 390, height: 844 });
  const scope = page.getByRole('combobox', { name: '执行范围', exact: true });
  await scope.selectOption('g');
  const choose = page.getByRole('button', { name: `查看版本 ${candidate.version}`, exact: true });
  await choose.focus();
  await page.keyboard.press('Enter');
  await expect(choose).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByText('scripts/fixed/customer.ts', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '源码与对比', exact: true }).click();
  await page.getByLabel('比较版本').selectOption(baseline.version);
  await expect(page.getByRole('heading', { name: '比较版本' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '当前候选' })).toBeVisible();

  await page.getByRole('button', { name: '仅验证', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('验证已完成');
  await expect(page.getByText('通过', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '验证成功后启用', exact: true })).toBeEnabled();
  expect(activated).toBe(false);
});
