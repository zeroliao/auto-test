import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApplication } from '../../src/app/composition.js';
import { BrowserPool } from '../../src/browser/pool.js';
import { dependencyFingerprint } from '../../src/scripts/activation.js';
import { temporaryProject } from '../support/project.js';

it('finishes a natural replay without legacy assertions after the browser display delay', async () => {
  const temp = await temporaryProject();
  const app = await createApplication(temp.root);
  const launch = BrowserPool.launch.bind(BrowserPool);
  const browser = vi.spyOn(BrowserPool, 'launch').mockImplementation(() => launch({ headed: false }));
  try {
    await writeFile(join(temp.root, 'autotest.yaml'), [
      'baseURL: http://127.0.0.1:1',
      'cases:',
      '  natural:',
      '    id: natural',
      '    name: Natural replay',
      '    mode: natural',
      '    description: Open a blank page',
      '    expected: This legacy expectation should never be evaluated',
    ].join('\n'));
    const scope = { caseId: 'natural' };
    const fingerprint = await dependencyFingerprint(await app.loadProject(), scope);
    const candidate = await app.versions.create({
      ...scope, fingerprint, sourceRunId: 'legacy-source', mode: 'script', dependencies: [],
      source: `import { executeReplayProgram } from 'autotest/runtime';
        export default async function(ctx) {
          await executeReplayProgram(ctx, [
            { type: 'action', action: { op: 'navigate', url: 'about:blank' } },
            { type: 'action', action: { op: 'assert', assertion: { kind: 'url', matches: 'impossible' } } },
          ]);
          return null;
        }`,
    });
    const selection = { ...scope, version: candidate.version };
    expect(await app.activateVersions([selection], 'validated')).toMatchObject([{ enabled: true }]);

    for (const headed of [false, true]) {
      const { completion } = await app.run({ standalone: true, caseIds: ['natural'], mode: 'replay', headed });
      const run = await completion;
      expect(run.cases[0], JSON.stringify(run)).toMatchObject({ status: 'passed', assertions: [] });
      expect(browser).toHaveBeenLastCalledWith({ headed });
      const finished = Date.parse(run.cases[0]!.endedAt);
      const lastOperation = run.cases[0]!.operationRecord!.operations.at(-1)!;
      expect(finished - Date.parse(lastOperation.at)).toBeGreaterThanOrEqual(2990);
    }
  } finally {
    browser.mockRestore();
    await app.close();
    await temp.dispose();
  }
}, 45_000);

it('runs full child lifecycles and replays the active call tree with local credentials', async () => {
  const temp = await temporaryProject();
  const firstSecret = 'fixture-private-value-alpha';
  const secondSecret = 'fixture-private-value-beta';
  const app = await createApplication(temp.root, { env: { FIXTURE_FIRST: firstSecret, FIXTURE_SECOND: secondSecret } });
  try {
    await mkdir(join(temp.root, 'scripts/fixed'), { recursive: true });
    await writeFile(join(temp.root, 'records.json'), '{"records":[{"id":"one"},{"id":"two"}]}');
    await writeFile(join(temp.root, 'scripts/fixed/open.ts'), `export default async ctx => {
      await ctx.page.setContent('<input type="password" id="private"><p id="log"></p>');
      return null;
    };`);
    await writeFile(join(temp.root, 'scripts/fixed/log.ts'), `export default async (ctx, args) => {
      if (args.phase === 'body') {
        const result = await ctx.tools.execute({ op: 'type', target: { element: { by: 'css', value: '#private' } }, valueRef: 'inputs.password' });
        if (result.status !== 'passed' || await ctx.page.locator('#private').inputValue() !== ctx.resolveSecret('inputs.password')) throw Error('credential fill failed');
      }
      await ctx.page.locator('#log').evaluate((node, label) => { node.textContent += label; }, args.phase + ' ' + args.id + ';');
      return null;
    };`);
    await writeFile(join(temp.root, 'autotest.yaml'), `baseURL: http://127.0.0.1:1
timeouts: { assertion: 500 }
inputProfiles:
  first:
    file: records.json
    secrets: { password: { env: FIXTURE_FIRST } }
  second:
    file: records.json
    secrets: { password: { env: FIXTURE_SECOND } }
cases:
  parent:
    id: parent
    name: Parent
    mode: steps
    inputs: { records: { type: array, items: object, required: true } }
    beforeEach: [{ ref: scripts/fixed/open.ts }]
    steps:
      - type: foreach
        items: '\${inputs.records}'
        as: record
        key: id
        onError: continue
        steps:
          - type: case
            ref: child
            args: { id: '\${record.id}' }
      - type: assert
        kind: text
        target: { element: { by: css, value: '#log' } }
        text: 'setup one;body one;cleanup one;setup two;body two;cleanup two;'
        state: visible
  child:
    id: child
    name: Child
    mode: steps
    inputs:
      id: { type: string, required: true }
      password: { type: string, required: true, secret: true }
    beforeEach: [{ ref: scripts/fixed/log.ts, args: { phase: setup, id: '\${ inputs.id }' } }]
    cleanup: [{ ref: scripts/fixed/log.ts, args: { phase: cleanup, id: '\${inputs.id}' } }]
    steps:
      - { type: script, ref: scripts/fixed/log.ts, args: { phase: body, id: '\${inputs.id}' } }
      - { type: assert, kind: url, matches: 'about:blank' }
groups:
  suite: { id: suite, name: Suite, cases: [parent], video: true }
`);
    const request = { groupIds: ['suite'], caseIds: ['parent'], profile: 'first' };
    const first = await (await app.run({ ...request, mode: 'model' })).completion;
    expect(first.errors).toEqual([]);
    expect(first.cases, JSON.stringify(first)).toHaveLength(1);
    expect(first.cases[0]).toMatchObject({ status: 'passed', caseId: 'parent', artifacts: [] });
    expect(first.cases[0]!.iterations?.map(row => [row.caseId ?? row.label, row.status])).toEqual([['child', 'passed'], ['one', 'passed'], ['child', 'passed'], ['two', 'passed']]);
    const parent = (await app.versions.list('parent'))[0]!;
    const child = (await app.versions.list('child'))[0]!;
    const selected = { caseId: 'parent', version: parent.version, groupId: 'suite' };
    expect(await app.activateVersions([selected], 'direct')).toMatchObject([{ enabled: true }]);
    await expect(app.run({ ...request, mode: 'replay' })).rejects.toThrow(/parent → child/);
    expect(await app.activateVersions([{ caseId: 'child', version: child.version }], 'direct')).toMatchObject([{ enabled: true }]);
    await app.repository.saveVariables({ alternate_password: { type: 'string', secret: true, binding: { env: 'FIXTURE_SECOND' } } }, null);
    const replay = await (await app.run({ ...request, inputVariables: { child: { password: 'alternate_password' } }, mode: 'replay' })).completion;
    expect(replay.cases[0], JSON.stringify(replay)).toMatchObject({ status: 'passed', mode: 'replay', sourceVersion: parent.version, artifacts: [] });
    const validation = await app.validateVersions([{ ...selected, profile: 'second' }]);
    expect(validation[0]?.cases[0], JSON.stringify(validation)).toMatchObject({ status: 'passed', mode: 'validate' });
    const dir = await app.runDir(replay.runId);
    for (const file of ['result.json', 'report.html', 'events.ndjson', 'snapshot/inputs.json']) {
      const contents = await readFile(join(dir, file), 'utf8');
      expect(contents).not.toContain(firstSecret);
      expect(contents).not.toContain(secondSecret);
    }
    expect(await readdir(join(dir, 'artifacts'))).toEqual([]);
    expect(await readFile(join(dir, 'snapshot', 'inputs.json'), 'utf8')).toContain('alternate_password');
  } finally {
    await app.close();
    await temp.dispose();
  }
}, 60_000);

it('runs each input row in a separate browser context and preserves the input order', async () => {
  const temp = await temporaryProject();
  const app = await createApplication(temp.root);
  try {
    await mkdir(join(temp.root, 'scripts/fixed'), { recursive: true });
    await writeFile(join(temp.root, 'scripts/fixed/row.ts'), `export default async (ctx, args) => {
      const cookies = await ctx.context.cookies('http://127.0.0.1');
      if (cookies.length) throw Error('Browser state was shared');
      if (args.id !== 'first' && args.id !== 'second') throw Error('Unexpected row input');
      await ctx.context.addCookies([{ url: 'http://127.0.0.1', name: 'row', value: args.id }]);
      return null;
    };`);
    await writeFile(join(temp.root, 'autotest.yaml'), `baseURL: http://127.0.0.1:1
cases:
  row:
    id: row
    name: Row
    mode: steps
    inputs: { id: { type: string, required: true } }
    steps:
      - { type: script, ref: scripts/fixed/row.ts, args: { id: '\${inputs.id}' } }
      - { type: assert, kind: url, matches: 'about:blank' }
`);
    const request = { standalone: true, caseIds: ['row'], mode: 'model' as const };
    await expect(app.run({ ...request, rows: { row: [{ id: 1 }, {}] } })).rejects.toThrow(/第 1 行[\s\S]*第 2 行/);
    await app.repository.saveVariables({ second: { type: 'string', value: 'second' } }, null);
    const result = await (await app.run({ ...request, inputs: { row: { id: 'overridden' } }, rows: { row: [{ id: 'first' }, {}] }, rowVariables: { row: [{}, { id: 'second' }] } })).completion;
    expect(result.cases.map(item => [item.rowIndex, item.status])).toEqual([[1, 'passed'], [2, 'passed']]);
    expect(result.cases[0]?.executionId).not.toBe(result.cases[1]?.executionId);
  } finally {
    await app.close();
    await temp.dispose();
  }
}, 60_000);
