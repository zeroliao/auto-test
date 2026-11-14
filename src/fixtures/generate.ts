import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { CaseSchema, GroupSchema } from '../domain/definitions.js';
import { matrixScenarios, scenarios, type FixtureManifest } from './catalog.js';

const templatesDir = fileURLToPath(new URL('../../fixtures/templates/', import.meta.url));
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

export async function generateFixtures(outDir: string, options: { includeMatrix?: boolean; baseURL?: string } = {}): Promise<FixtureManifest> {
  const baseURL = options.baseURL ?? 'http://127.0.0.1:4174';
  if (!['http:', 'https:'].includes(new URL(baseURL).protocol)) throw new Error('Fixture baseURL must use HTTP or HTTPS');
  const output = resolve(outDir);
  const templates = await realpath(templatesDir);
  // Resolve existing ancestors as well, so aliases cannot overwrite source templates.
  let ancestor = output;
  const suffix: string[] = [];
  for (;;) {
    try { ancestor = await realpath(ancestor); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      suffix.unshift(relative(dirname(ancestor), ancestor)); ancestor = dirname(ancestor);
    }
  }
  const canonical = resolve(ancestor, ...suffix);
  if (canonical === templates || canonical.startsWith(`${templates}${sep}`)) throw new Error('Fixture output cannot overwrite source templates');
  const htmlDir = join(output, 'html');
  await Promise.all(['html', 'cases', 'groups'].map((directory) => mkdir(join(output, directory), { recursive: true })));
  const shell = await readFile(join(templates, 'shell.html'), 'utf8');
  const selected = options.includeMatrix ? [...scenarios, ...matrixScenarios] : scenarios;
  for (const scenario of selected) {
    const matrix = matrixScenarios.some(({ id }) => id === scenario.id);
    const templateName = matrix ? 'matrix.html' : scenario.id === 'customers' ? 'customer.html' : ['frame-host', 'frame-inner'].includes(scenario.id) ? 'frame.html' : scenario.id === 'browser-input' ? 'input.html' : scenario.id === 'frame-input' ? 'frame-input.html' : 'login.html';
    const template = await readFile(join(templates, templateName), 'utf8');
    const frameContent = scenario.id === 'frame-host' ? '<iframe id="outer" title="Outer frame" src="{{frameURL}}/frame-inner"></iframe>' : scenario.id === 'frame-inner' ? '<iframe id="inner" title="Inner frame" src="{{baseURL}}/frame-input"></iframe>' : '';
    const content = template.replaceAll('{{keyboard}}', scenario.id === 'keyboard-login' ? 'true' : 'false').replaceAll('{{frameContent}}', frameContent).replaceAll('{{scenario}}', scenario.id);
    const html = shell.replace('{{title}}', escapeHtml(scenario.id)).replace('{{query}}', '{{query}}').replace('{{content}}', content);
    await writeFile(join(htmlDir, `${scenario.id}.html`), html, 'utf8');
    const reset = { ref: 'scripts/fixed/scenario.ts', args: { scenario: scenario.id, phase: 'reset', baseURL } };
    const definition = matrix ? CaseSchema.parse({ id: scenario.id, name: scenario.id, mode: 'steps', ...(scenario.id === 'failure-timeout' ? { timeoutMs: 1500 } : {}), steps: [{ type: 'script', ref: 'scripts/fixed/scenario.ts', args: { scenario: scenario.id, baseURL } }], cleanup: [...(scenario.id === 'failure-cleanup' ? [{ ref: 'scripts/fixed/scenario.ts', args: { scenario: scenario.id, phase: 'cleanup', baseURL } }] : []), reset] }) : CaseSchema.parse({ id: scenario.id, name: scenario.id, enabled: !options.includeMatrix, mode: 'natural', description: scenario.id === 'customers' ? 'Open /customers, create a customer named Example with email example@example.test, edit it and delete it.' : `Open ${scenario.path}, enter demo and demo-password${scenario.id === 'keyboard-login' ? ' using keyboard events, then press Enter' : ' and click Sign in'}.`, expected: scenario.expected });
    await writeFile(join(output, 'cases', `${scenario.id}.yaml`), stringify(definition), 'utf8');
  }
  const group = GroupSchema.parse({ id: 'baseline', name: 'Baseline fixtures', enabled: !options.includeMatrix, session: 'isolated', cases: scenarios.map(({ id }) => id) });
  await writeFile(join(output, 'groups/baseline.yaml'), stringify(group), 'utf8');
  if (options.includeMatrix) {
    await mkdir(join(output, 'scripts/fixed'), { recursive: true });
    for (const name of ['login', 'prepare-customer', 'delete-customer', 'scenario']) await writeFile(join(output, `scripts/fixed/${name}.ts`), await readFile(new URL(`../../scripts/fixed/${name}.ts`, import.meta.url), 'utf8'), 'utf8');
    for (const [id, failed, parallel] of [['matrix-normal', false, true], ['matrix-serial', false, false], ['matrix-failures', true, false]] as const) {
      const entries = matrixScenarios.filter((item) => item.id.startsWith('failure-') === failed && (failed || item.parallelSafe === parallel));
      if (!entries.length) continue;
      await writeFile(join(output, `groups/${id}.yaml`), stringify(GroupSchema.parse({ id, name: id, enabled: !failed, execution: parallel ? 'parallel' : 'serial', concurrency: parallel ? 2 : 1, session: 'isolated', cases: entries.map(({ id }) => id) })), 'utf8');
    }
    await writeFile(join(output, 'groups/matrix-session-storage-parallel.yaml'), stringify(GroupSchema.parse({ id: 'matrix-session-storage-parallel', name: 'Shared sessionStorage under parallel execution', session: 'shared', execution: 'parallel', concurrency: 2, setup: [{ ref: 'scripts/fixed/login.ts', args: { baseURL, path: '/session-storage-parallel' } }], cases: ['session-storage-parallel'], sessionStorage: [{ origin: baseURL, keys: ['auth-token'] }] })), 'utf8');
    await writeFile(join(output, 'cases/matrix-natural.yaml'), stringify(CaseSchema.parse({ id: 'matrix-natural', name: 'Natural language customer example', enabled: false, mode: 'natural', description: 'Open /customers, create Matrix customer using matrix@example.test, then delete it.', expected: 'Customer deleted' })), 'utf8');
  }
  // The caller replaces the origin with startFixtureSite().baseURL before execution.
  await writeFile(join(output, 'autotest.yaml'), stringify({ root: output, baseURL, cases: ['cases/*.yaml'], groups: ['groups/*.yaml'] }), 'utf8');
  const manifest: FixtureManifest = { version: 1, outDir: output, htmlDir, site: { host: '127.0.0.1', port: 0, framePort: 0 }, scenarios: structuredClone(selected) };
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}
