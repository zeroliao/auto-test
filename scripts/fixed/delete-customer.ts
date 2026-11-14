import type { CaseContext, Json } from 'autotest/runtime';

export default async function deleteCustomer(ctx: CaseContext, args: Record<string, Json>): Promise<Json> {
  const customer = args.customer ?? ctx.vars.customer;
  if (!customer || typeof customer !== 'object' || Array.isArray(customer)) return null;
  const baseURL = String(customer.baseURL ?? args.baseURL ?? 'http://127.0.0.1:4174');
  await ctx.tools.execute({ op: 'navigate', url: `${baseURL}/customers?namespace=${encodeURIComponent(String(customer.namespace))}` });
  const button = ctx.page.getByRole('button', { name: `Delete ${String(customer.name)}`, exact: true });
  const response = await ctx.page.request.get(`${baseURL}/api/customers/${String(customer.id)}?namespace=${encodeURIComponent(String(customer.namespace))}`);
  if (response.ok()) {
    await button.waitFor({ state: 'visible', timeout: 3000 });
    await ctx.tools.execute({ op: 'click', target: { element: { by: 'role', role: 'button', name: `Delete ${String(customer.name)}`, exact: true } } });
    await ctx.page.locator('#status').filter({ hasText: 'Customer deleted' }).waitFor({ timeout: 3000 });
    const result = await ctx.assert({ kind: 'text', text: 'Customer deleted', state: 'visible', target: { element: { by: 'css', value: '#status' } } });
    if (result.status !== 'passed') throw new Error('Fixture cleanup did not pass');
  }
  return null;
}
