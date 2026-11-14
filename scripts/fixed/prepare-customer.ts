import type { CaseContext, Json } from 'autotest/runtime';

export default async function prepareCustomer(ctx: CaseContext, args: Record<string, Json>): Promise<Json> {
  const baseURL = String(args.baseURL ?? ctx.groupVars.baseURL ?? 'http://127.0.0.1:4174');
  const namespace = String(args.namespace ?? `${ctx.runId}-${ctx.executionId}`).replace(/[^\w.-]/g, '-').slice(0, 100);
  await ctx.tools.execute({ op: 'navigate', url: `${baseURL}/customers?namespace=${encodeURIComponent(namespace)}` });
  for (const [label, value] of [['Name', String(args.name ?? 'Matrix customer')], ['Email', String(args.email ?? 'matrix@example.test')]]) await ctx.tools.execute({ op: 'type', target: { element: { by: 'label', value: label, exact: true } }, value });
  await ctx.tools.execute({ op: 'click', target: { element: { by: 'role', role: 'button', name: 'Create customer', exact: true } } });
  await ctx.page.locator('#status').filter({ hasText: 'Customer created' }).waitFor({ timeout: 3000 });
  const customers = await (await ctx.page.request.get(`${baseURL}/api/customers?namespace=${encodeURIComponent(namespace)}`)).json() as { id: string; name: string; email: string }[];
  const created = customers.findLast((item) => item.name === String(args.name ?? 'Matrix customer') && item.email === String(args.email ?? 'matrix@example.test'));
  if (!created) throw new Error('Created fixture customer was not persisted');
  const verified = await ctx.assert({ kind: 'text', text: 'Customer created', state: 'visible', target: { element: { by: 'css', value: '#status' } } });
  if (verified.status !== 'passed') throw new Error('Fixture customer creation did not pass');
  return { ...created, namespace, baseURL };
}
