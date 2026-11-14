import type { CaseContext, Json } from 'autotest/runtime';

/** Matrix examples are deterministic; natural-language examples are in a disabled separate case. */
export default async function scenario(ctx: CaseContext, args: Record<string, Json>): Promise<Json> {
  const id = String(args.scenario);
  const baseURL = String(args.baseURL ?? ctx.groupVars.baseURL ?? 'http://127.0.0.1:4174');
  const namespace = `${ctx.runId}-${ctx.executionId}`.replace(/[^\w.-]/g, '-').slice(0, 100);
  if (args.phase === 'reset') {
    const response = await ctx.page.request.post(`${baseURL}/api/test/reset`, { data: { namespace } });
    if (!response.ok()) throw new Error('Fixture namespace reset failed');
    return null;
  }
  if (args.phase === 'cleanup') {
    const response = await ctx.page.request.get(`${baseURL}/api/test/cleanup-failure?namespace=${namespace}`);
    if (!response.ok()) throw new Error('Cleanup unavailable');
    return null;
  }
  const url = `${baseURL}/${id}?namespace=${namespace}`;
  await ctx.tools.execute({ op: 'navigate', url });
  const click = (name: string) => ctx.tools.execute({ op: 'click', target: { element: { by: 'role', role: 'button', name, exact: true } } });
  const type = (value: string, text: string) => ctx.tools.execute({ op: 'type', target: { element: { by: 'label', value, exact: true } }, value: text, blur: true });
  const assertText = async (text: string, frames?: { selector: string }[]) => {
    const selector = ['Session expired', 'Cleanup unavailable'].includes(text) ? '#error' : '#status';
    let scope = ctx.page as import('playwright').Page | import('playwright').FrameLocator;
    for (const frame of frames ?? []) scope = scope.frameLocator(frame.selector);
    await scope.locator(selector).filter({ hasText: text }).waitFor({ state: 'visible', timeout: 3000 });
    const result = await ctx.assert({ kind: 'text', text, state: 'visible', target: { ...(frames ? { frames } : {}), element: { by: 'css', value: selector } } });
    if (result.status !== 'passed') throw new Error(`Matrix assertion ${result.status}`);
  };
  if (id === 'keyboard-login-iframe') {
    const frames = [{ selector: 'iframe[title="Keyboard login"]' }];
    for (const [label, value] of [['Username', 'demo'], ['Password', 'demo-password']]) await ctx.tools.execute({ op: 'type', target: { frames, element: { by: 'label', value: label, exact: true } }, value, secret: label === 'Password' });
    await ctx.tools.execute({ op: 'press', target: { frames, element: { by: 'label', value: 'Password', exact: true } }, key: 'Enter' });
    await assertText('Welcome, demo', frames);
  } else if (id === 'nested-cross-origin-content') {
    await assertText('Nested content loaded', [{ selector: 'iframe[title="Outer frame"]' }, { selector: 'iframe[title="Content frame"]' }]);
  } else if (id === 'replaced-frame-replay') {
    const frames = [{ selector: 'iframe[title="Replaceable frame"]' }];
    await ctx.tools.execute({ op: 'click', target: { frames, element: { by: 'role', role: 'button', name: 'Frame action', exact: true } } });
    await ctx.page.locator('iframe[title="Replaceable frame"][data-generation="1"]').waitFor({ timeout: 3000 });
    await ctx.tools.execute({ op: 'wait', target: { frames, element: { by: 'role', role: 'button', name: 'Frame action', exact: true } }, state: 'visible' });
    await ctx.tools.execute({ op: 'click', target: { frames, element: { by: 'role', role: 'button', name: 'Frame action', exact: true } } });
    await assertText('Frame action complete', frames);
  } else if (['session-storage-parallel', 'expired-login-handoff', 'multi-step-login', 'failure-login', 'popup-login'].includes(id)) {
    if (id === 'popup-login') {
      const popup = ctx.page.waitForEvent('popup'); await click('Open sign in'); const page = await popup;
      await page.getByLabel('Username').pressSequentially('demo'); await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByLabel('Password').pressSequentially('demo-password'); await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent === 'Welcome, demo');
      await page.close(); await ctx.tools.execute({ op: 'navigate', url: `${baseURL}/session-storage-parallel?namespace=${namespace}` });
      await assertText('Shared session ready');
    } else {
      await type('Username', 'demo'); if (id === 'multi-step-login') await click('Continue'); await type('Password', id === 'failure-login' ? 'wrong' : 'demo-password'); await click('Sign in');
      await assertText('Welcome, demo');
      if (id === 'session-storage-parallel') { await ctx.page.reload(); await assertText('Shared session ready'); }
      if (id === 'expired-login-handoff') { await click('Expire session'); await assertText('Session expired'); }
    }
  } else if (id === 'input-behaviors') { await type('Blur save', 'Blur saved'); await assertText('Blur saved'); }
  else if (id === 'shadow-dom-open') { await click('Save open shadow'); await assertText('Shadow saved'); }
  else if (id === 'shadow-dom-closed-adapter') { await ctx.page.locator('closed-field').evaluate((element) => (element as HTMLElement & { setValue(value: string): void }).setValue('Closed adapter saved')); await click('Save closed field'); await assertText('Closed adapter saved'); }
  else if (id === 'auth-methods') { await type('SMS code', '123456'); await click('Verify code'); await assertText('Authentication complete'); }
  else if (id === 'customer-operations') { await type('Name', 'Matrix customer'); await type('Email', 'matrix@example.test'); await click('Create customer'); await assertText('Customer created'); }
  else if (id === 'failure-missing-locator') { await click('Missing target'); await assertText('Impossible target'); }
  else if (id === 'failure-assertion') await assertText('Expected state missing');
  else if (id === 'failure-timeout') { await ctx.page.waitForTimeout(5000); }
  else if (id === 'failure-service') { await click('Call unavailable service'); await assertText('Service available'); }
  else if (id === 'failure-cancel') { await click('Delayed operation'); await new Promise((resolve) => setTimeout(resolve, 5000)); }
  else if (id === 'failure-cleanup') { await click('Run cleanup'); await assertText('Cleanup unavailable'); }
  else throw new Error(`Unknown matrix scenario: ${id}`);
  return { namespace };
}
