import type { CaseContext, Json } from 'autotest/runtime';

export default async function login(ctx: CaseContext, args: Record<string, Json>): Promise<Json> {
  const baseURL = String(args.baseURL ?? ctx.groupVars.baseURL ?? 'http://127.0.0.1:4174');
  const namespace = String(args.namespace ?? `${ctx.runId}-${ctx.executionId}`).replace(/[^\w.-]/g, '-').slice(0, 100);
  await ctx.tools.execute({ op: 'navigate', url: `${baseURL}${String(args.path ?? '/login')}?namespace=${encodeURIComponent(namespace)}` });
  for (const [label, value] of [['Username', String(args.username ?? 'demo')], ['Password', String(args.password ?? 'demo-password')]]) {
    await ctx.tools.execute({ op: 'type', target: { element: { by: 'label', value: label, exact: true } }, value, secret: label === 'Password', blur: true });
  }
  await ctx.tools.execute({ op: 'press', target: { element: { by: 'label', value: 'Password', exact: true } }, key: 'Enter' });
  const verified = await ctx.assert({ kind: 'text', text: 'Welcome, demo', state: 'visible' });
  if (verified.status !== 'passed') throw new Error('Fixture login did not pass');
  return { namespace, baseURL };
}
