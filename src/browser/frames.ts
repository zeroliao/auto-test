import type { Locator, Page } from 'playwright';
import type { Target } from '../domain/definitions.js';

export function resolveRawLocator(page: Page, target: Target): Locator {
  let scope: Page | ReturnType<Locator['frameLocator']> = page;
  for (const frame of target.frames ?? []) scope = scope.frameLocator(frame.selector);
  const element = target.element;
  switch (element.by) {
    case 'role': {
      const options = { name: element.name, exact: element.exact };
      switch (element.role) {
        case 'alert': return scope.getByRole('alert', options);
        case 'button': return scope.getByRole('button', options);
        case 'checkbox': return scope.getByRole('checkbox', options);
        case 'combobox': return scope.getByRole('combobox', options);
        case 'dialog': return scope.getByRole('dialog', options);
        case 'heading': return scope.getByRole('heading', options);
        case 'link': return scope.getByRole('link', options);
        case 'list': return scope.getByRole('list', options);
        case 'listitem': return scope.getByRole('listitem', options);
        case 'main': return scope.getByRole('main', options);
        case 'navigation': return scope.getByRole('navigation', options);
        case 'option': return scope.getByRole('option', options);
        case 'radio': return scope.getByRole('radio', options);
        case 'region': return scope.getByRole('region', options);
        case 'row': return scope.getByRole('row', options);
        case 'searchbox': return scope.getByRole('searchbox', options);
        case 'status': return scope.getByRole('status', options);
        case 'tab': return scope.getByRole('tab', options);
        case 'tabpanel': return scope.getByRole('tabpanel', options);
        case 'textbox': return scope.getByRole('textbox', options);
        default: throw new Error(`Unsupported ARIA role: ${element.role}`);
      }
    }
    case 'label': return scope.getByLabel(element.value, { exact: element.exact });
    case 'text': return scope.getByText(element.value, { exact: element.exact });
    case 'testId': return scope.getByTestId(element.value);
    case 'css': return scope.locator(element.value);
  }
}
