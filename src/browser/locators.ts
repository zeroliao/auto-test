import type { Locator, Page } from 'playwright';
import type { ElementTarget, Target } from '../domain/definitions.js';
import { resolveRawLocator } from './frames.js';

export function resolveLocator(page: Page, target: Target): Locator {
  return resolveRawLocator(page, target).filter({ visible: true });
}

export function exactTarget(target: Target): Target | undefined {
  const { element } = target;
  if ((element.by === 'role' || element.by === 'label' || element.by === 'text') && !element.exact) {
    return { ...target, element: { ...element, exact: true } };
  }
}

export function usesDomOrder(target: Target): boolean {
  const { element } = target;
  return element.by === 'css' && />>\s*nth\s*=|:(?:nth-(?:last-)?(?:child|of-type)|(?:first|last|only)-(?:child|of-type))\b/i.test(element.value);
}

export async function stableActionTarget(page: Page, target: Target, selected: Locator): Promise<Target | undefined> {
  const attributes = await selected.evaluate(node => ({
    testId: node.getAttribute('data-testid'),
    idSelector: node.id ? '#' + CSS.escape(node.id) : undefined,
    valueSelector: ['data-value', 'value'].flatMap(name => {
      if (name === 'value' && !node.matches('option, input[type="radio"], input[type="checkbox"]')) return [];
      const value = node.getAttribute(name);
      return value ? [node.localName + '[' + name + '=' + CSS.escape(value) + ']'] : [];
    }),
    role: node.getAttribute('role') || (node.matches('button') ? 'button' : node.matches('a[href]') ? 'link' : undefined),
    label: node.getAttribute('aria-label'),
    text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
  }), undefined, { timeout: 500 });
  const candidates: ElementTarget[] = [];
  if (attributes.testId) candidates.push({ by: 'testId', value: attributes.testId });
  for (const value of attributes.valueSelector) candidates.push({ by: 'css', value });
  if (attributes.role && (attributes.label || attributes.text)) candidates.push({ by: 'role', role: attributes.role, name: attributes.label || attributes.text, exact: true });
  if (attributes.label) candidates.push({ by: 'label', value: attributes.label, exact: true });
  if (attributes.text) candidates.push({ by: 'text', value: attributes.text, exact: true });
  if (attributes.idSelector) candidates.push({ by: 'css', value: attributes.idSelector });
  for (const element of candidates) {
    const candidate = { ...target, element };
    try {
      const matches = resolveLocator(page, candidate);
      if (await matches.count() === 1 && await matches.and(selected).count() === 1) return candidate;
    } catch { /* A candidate may use an unsupported role or have detached. */ }
  }
}

export async function selectMostLikelyMatch(
  locator: Locator,
  options: { exactMatch?: Locator; preferEnabled?: boolean; requireVisibleMatch?: boolean } = {},
): Promise<Locator> {
  const count = await locator.count();
  if (count === 0 && options.requireVisibleMatch) throw new Error('Target has no visible match');
  const exact = options.exactMatch;
  const exactCount = count > 1 && exact ? await exact.count() : 0;

  if (options.preferEnabled && count > 1) {
    for (const [matches, size] of [[exact, exactCount], [locator, count]] as const) {
      if (!matches) continue;
      for (let index = 0; index < size; index++) {
        const candidate = matches.nth(index);
        if (await candidate.isEnabled()) return candidate;
      }
    }
  }
  return (exactCount > 0 && exact ? exact : locator).first();
}
