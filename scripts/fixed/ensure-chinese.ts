import type { CaseContext, Json } from 'autotest/runtime';

export default async function ensureChinese(ctx: CaseContext): Promise<Json> {
  const menu = ctx.page.locator('a[href="/keys"]');
  await menu.waitFor({ state: 'visible' });
  if ((await menu.innerText()).includes('API 密钥')) return { language: 'zh-CN' };

  const opened = await ctx.tools.execute({ op: 'click', target: { element: { by: 'css', value: 'button[title="English"]' } } });
  if (!opened || typeof opened !== 'object' || Array.isArray(opened) || opened.status !== 'passed') throw new Error('Language selector did not open');
  const selected = await ctx.tools.execute({ op: 'click', target: { element: { by: 'role', role: 'button', name: '中文' } } });
  if (!selected || typeof selected !== 'object' || Array.isArray(selected) || selected.status !== 'passed') throw new Error('Chinese language option was not selected');
  await ctx.page.getByRole('link', { name: 'API 密钥', exact: true }).waitFor({ state: 'visible' });
  return { language: 'zh-CN' };
}
