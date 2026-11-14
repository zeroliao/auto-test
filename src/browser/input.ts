import type { Locator } from 'playwright';

export async function typeCredential(locator: Locator, value: string, options: { clear?: boolean; blur?: boolean; secret?: boolean } = {}): Promise<void> {
  await locator.click();
  if (options.clear !== false) {
    await locator.press('ControlOrMeta+A');
    await locator.press('Backspace');
  }
  await locator.pressSequentially(value);
  const actual = await locator.inputValue();
  if (actual !== value) throw new Error('Input value did not match typed value');
  if (options.blur) await locator.press('Tab');
}
