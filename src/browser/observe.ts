import type { Page } from 'playwright';
import type { Json } from '../domain/definitions.js';

export async function observePage(page: Page, options: { screenshot?: boolean; pageId?: string; maxElements?: number; maxFrames?: number } = {}): Promise<Json> {
  const maxElements = options.maxElements ?? 500;
  const pages: Json[] = [];
  const elements: Json[] = [];
  for (const frame of page.frames().slice(0, options.maxFrames ?? 100)) {
    const remaining = maxElements - elements.length;
    const frameElements = remaining > 0 ? await frame.locator('body').evaluate((body, limit) => Array.from(body.querySelectorAll('a,button,input,select,textarea,[role]')).slice(0, limit).map((element) => ({
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute('role') ?? '',
      label: (element.getAttribute('aria-label') ?? '').slice(0, 200),
      text: (element.textContent ?? '').trim().slice(0, 200),
      type: element.getAttribute('type') ?? '',
      visible: element.getClientRects().length > 0 && !['hidden', 'collapse'].includes(getComputedStyle(element).visibility),
      disabled: element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true',
      ...(element.id ? { id: element.id.slice(0, 200) } : {}),
      ...(element.getAttribute('name') ? { name: element.getAttribute('name')!.slice(0, 200) } : {}),
      ...(element.getAttribute('data-testid') ? { testId: element.getAttribute('data-testid')!.slice(0, 200) } : {}),
    })), remaining).catch(() => []) : [];
    const bounded = frameElements as Json[];
    elements.push(...bounded.map((element) => ({ ...element as Record<string, Json>, frameUrl: frame.url().slice(0, 2000) })));
    pages.push({ url: frame.url().slice(0, 2000), name: frame.name().slice(0, 200), elements: bounded });
  }
  const result: Record<string, Json> = { pageId: options.pageId ?? 'page', url: page.url().slice(0, 2000), title: (await page.title()).slice(0, 300), frames: pages, elements };
  if (options.screenshot) {
    const viewport = page.viewportSize();
    const width = Math.min(viewport?.width ?? 1280, 1600);
    const height = Math.min(viewport?.height ?? 720, 1200);
    const bytes = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 5000, clip: { x: 0, y: 0, width, height } });
    result.screenshot = bytes.byteLength > 1_048_576
      ? { omitted: true, reason: 'Screenshot exceeds the 1 MiB limit', width, height }
      : { mimeType: 'image/jpeg', width, height, data: bytes.toString('base64') };
  }
  return result;
}
