import { test, expect } from './support.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('workspace settings remain readable at desktop and narrow mobile widths', async ({ page, uiURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${uiURL}#runs`);
  await expect(page.getByRole('heading', { name: '运行测试' })).toBeVisible();
  await page.screenshot({ path: 'test-results/workbench-desktop.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.goto(`${uiURL}#settings`);
  await expect(page.getByRole('heading', { name: '项目设置' })).toBeVisible();
  await page.screenshot({ path: 'test-results/workspace-desktop.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of ['runs', 'cases', 'groups', 'scripts', 'settings']) {
    await page.goto(`${uiURL}#${route}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${route} should not overflow horizontally`).toBe(true);
    await expect(page.getByRole('link', { name: route === 'runs' ? '运行测试' : route === 'cases' ? '用例' : route === 'groups' ? '分组' : route === 'scripts' ? '脚本与版本' : '项目设置' })).toBeVisible();
  }
  await page.screenshot({ path: 'test-results/workspace-mobile-viewport.png' });
  await page.screenshot({ path: 'test-results/workspace-mobile.png', fullPage: true });
  await expect(page.getByLabel('新 API 密钥')).toBeVisible();
});

test('fixed script editing keeps navigation beside the editor on desktop and fits mobile', async ({ page, uiURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${uiURL}#scripts`);
  await page.getByRole('button', { name: '固定脚本', exact: true }).click();
  const fileButton = page.getByRole('button', { name: /scripts\/fixed\/login\.ts/ });
  await fileButton.click();
  const list = page.locator('.list-panel');
  const editor = page.locator('.editor-panel');
  await expect(editor.getByLabel('固定脚本源代码')).toBeVisible();
  await page.mouse.move(0, 0);
  const selectedBackground = await fileButton.evaluate((element) => getComputedStyle(element).backgroundColor);
  const themeSelectionBackground = await page.evaluate(() => {
    const sample = document.createElement('div');
    sample.style.backgroundColor = 'var(--accent-soft)';
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  });
  expect(selectedBackground).toBe(themeSelectionBackground);
  const desktopLayout = await page.evaluate(() => {
    const listRect = document.querySelector('.list-panel')!.getBoundingClientRect();
    const editorRect = document.querySelector('.editor-panel')!.getBoundingClientRect();
    return { listRight: listRect.right, editorLeft: editorRect.left };
  });
  expect(desktopLayout.editorLeft).toBeGreaterThanOrEqual(desktopLayout.listRight - 1);
  await page.screenshot({ path: 'test-results/fixed-script-desktop.png' });

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/fixed-script-mobile.png' });
  await expect(editor.getByLabel('固定脚本源代码')).toBeVisible();
  await expect(list).toBeVisible();
});

test('run group options keep their labels readable on narrow screens', async ({ page, projectRoot, uiURL }) => {
  await mkdir(join(projectRoot, 'cases'), { recursive: true });
  await mkdir(join(projectRoot, 'groups'), { recursive: true });
  await writeFile(join(projectRoot, 'cases', 'mobile-smoke.yaml'), [
    'id: mobile-smoke',
    'name: Mobile smoke case',
    'mode: natural',
    'description: Open the example page.',
    'expected: The example page appears.',
  ].join('\n'));
  await writeFile(join(projectRoot, 'groups', 'responsive-group.yaml'), [
    'id: responsive-group',
    'name: Deterministic fixture examples',
    'cases:',
    '  - mobile-smoke',
  ].join('\n'));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${uiURL}#runs`);
  const option = page.locator('.run-option').filter({ hasText: 'Deterministic fixture examples' });
  await expect(option).toBeVisible();
  const layout = await option.evaluate((element) => {
    const copy = element.querySelector<HTMLElement>('.run-option-copy')!;
    return {
      optionWidth: element.clientWidth,
      optionScrollWidth: element.scrollWidth,
      copyWidth: copy.getBoundingClientRect().width,
    };
  });
  expect(layout.optionScrollWidth).toBeLessThanOrEqual(layout.optionWidth);
  expect(layout.copyWidth).toBeGreaterThan(140);
});
