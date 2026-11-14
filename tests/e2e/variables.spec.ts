import { test, expect } from './support.js';

test('generates parameters from a description, chooses a managed default and submits a typed runtime override', async ({ page, uiURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${uiURL}#variables`);
  for (const [name, value] of [['qa_account', 'qa@example.invalid'], ['alt_account', 'alt@example.invalid']]) {
    await page.getByRole('button', { name: '新建变量' }).click();
    await page.getByLabel('变量名').fill(name);
    await page.getByLabel('变量值').fill(value);
    await page.getByRole('button', { name: '保存变量' }).click();
    await expect(page.getByRole('status')).toHaveText('变量已保存');
  }

  await page.getByRole('link', { name: '用例', exact: true }).click();
  await page.getByRole('button', { name: '新建用例' }).click();
  await page.getByLabel('用例 ID').fill('managed');
  await page.getByLabel('用例名称').fill('变量用例');
  await page.getByLabel('操作描述').fill('使用 \${ inputs.account } 登录');
  await expect(page.getByLabel('参数 1 名称')).toHaveValue('account');
  await page.getByLabel('参数 1 名称').fill('account');
  await page.getByLabel('必填', { exact: true }).check();
  await page.getByLabel('account 默认值来源', { exact: true }).selectOption('variable');
  await page.getByLabel('account 默认值变量', { exact: true }).selectOption('qa_account');
  await page.getByRole('button', { name: '保存用例' }).click();
  await expect(page.getByRole('status')).toHaveText('用例已保存');

  await page.getByRole('button', { name: '运行此用例' }).click();
  await expect(page.getByRole('combobox', { name: 'managed · account来源' }).locator('option:checked')).toHaveText('沿用变量 qa_account');
  await page.getByLabel('managed · account来源', { exact: true }).selectOption('literal');
  await page.getByLabel('managed · account', { exact: true }).fill('temporary@example.invalid');
  await page.getByLabel('managed · account来源', { exact: true }).selectOption('variable');
  await page.getByLabel('managed · account变量', { exact: true }).selectOption('alt_account');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const submission = page.waitForRequest(request => request.url().endsWith('/api/runs') && request.method() === 'POST');
  await page.getByRole('button', { name: '开始运行' }).click();
  expect((await submission).postDataJSON()).toMatchObject({
    caseIds: ['managed'], standalone: true, inputVariables: { managed: { account: 'alt_account' } },
  });
});
