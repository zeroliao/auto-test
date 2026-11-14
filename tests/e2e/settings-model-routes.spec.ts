import { test, expect } from './support.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';

test('selects and preserves separate text and vision model routes', async ({ page, uiURL, projectRoot }) => {
  const configPath = join(projectRoot, 'autotest.yaml');
  await writeFile(configPath, stringify({
    baseURL: 'http://127.0.0.1:9999',
    models: {
      fast: { adapter: 'compatible', baseURL: 'http://127.0.0.1:9998/v1', model: 'fast' },
      slow: { adapter: 'compatible', baseURL: 'http://127.0.0.1:9996/v1', model: 'slow' },
      vision: { adapter: 'compatible', baseURL: 'http://127.0.0.1:9997/v1', model: 'vision', vision: true },
    },
    defaultModel: 'slow',
    modelRoutes: { text: 'fast' },
  }));

  await page.goto(`${uiURL}#settings`);
  const textModel = page.getByLabel('文本模型');
  const visionModel = page.getByLabel('视觉模型');
  await expect(textModel).toHaveValue('fast');
  await expect(visionModel).toHaveValue('fast');
  await textModel.selectOption('fast');
  await visionModel.selectOption('vision');
  await page.getByRole('button', { name: 'YAML 查看与编辑' }).click();
  await expect(page.getByLabel('项目配置 YAML')).toHaveValue(/modelRoutes:[\s\S]*text: fast[\s\S]*vision: vision/);
  await page.getByRole('button', { name: '表单编辑' }).click();
  await expect(textModel).toHaveValue('fast');
  await expect(visionModel).toHaveValue('vision');
  await page.getByRole('button', { name: '保存项目设置' }).click();
  await expect(page.getByRole('status')).toContainText('项目设置已保存');
  expect(parse(await readFile(configPath, 'utf8'))).toMatchObject({ modelRoutes: { text: 'fast', vision: 'vision' } });
});

test('separates project connection from advanced execution controls', async ({ page, uiURL }) => {
  await page.goto(`${uiURL}#settings`);
  await expect(page.getByRole('heading', { name: '连接与模型' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '执行限制' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '诊断修复' })).toBeVisible();
  await expect(page.getByLabel('目标地址')).toBeVisible();
  await expect(page.getByLabel('并发分组上限')).toBeVisible();
  await expect(page.getByLabel('密钥所属模型')).toBeVisible();
});
