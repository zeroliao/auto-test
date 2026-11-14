import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectDefinition } from '../../src/domain/definitions.js';
import { createSnapshot } from '../../src/scripts/snapshot.js';
import { temporaryProject } from '../support/project.js';

const projects: Array<Awaited<ReturnType<typeof temporaryProject>>> = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((project) => project.dispose()));
});

async function projectWithScript(): Promise<{ root: string; project: ProjectDefinition }> {
  const temporary = await temporaryProject();
  projects.push(temporary);
  await mkdir(join(temporary.root, 'scripts', 'fixed'), { recursive: true });
  await writeFile(join(temporary.root, 'scripts', 'fixed', 'run.ts'), 'export default () => null;');
  const project = { root: temporary.root, baseURL: 'http://localhost:3000', cases: { c: { id: 'c', name: 'Case', enabled: true, mode: 'natural', description: 'run', beforeEach: [{ ref: 'scripts/fixed/run.ts' }], cleanup: [], allowReplaySideEffects: false } }, groups: {}, models: {}, maxGroups: 1, maxCases: 1, timeouts: {}, execution: { agent: { maxTurns: 60, maxOutputTokens: 2400 }, model: { assertionOutputTokens: 800, diagnosisOutputTokens: 1000, retryAttempts: 3, retryInitialDelayMs: 250 }, observation: { maxElements: 300, maxFrames: 50 } }, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false } } as ProjectDefinition;
  return { root: temporary.root, project };
}

describe('project snapshots', () => {
  it('records a stable content fingerprint and snapshot directory', async () => {
    const { root, project } = await projectWithScript();
    const snapshot = await createSnapshot(project, 'run-unit');

    expect(snapshot.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.root).toBe(join(root, '.autotest', 'runs', 'run-unit', 'snapshot'));
    expect(snapshot.scripts).toHaveProperty('scripts/fixed/run.ts');
    expect(snapshot.id).toBe('run-unit');
    expect(snapshot.project.cases.c.name).toBe('Case');
    expect(snapshot.files['scripts/fixed/run.ts']).toMatch(/^[a-f0-9]{64}$/);
    const savedScript = await readFile(join(snapshot.root, 'scripts/fixed/run.ts'));
    expect(snapshot.files['scripts/fixed/run.ts']).toBe(createHash('sha256').update(savedScript).digest('hex'));
    expect(JSON.parse(await readFile(join(snapshot.root, 'project.json'), 'utf8'))).toEqual(snapshot.project);
    expect(JSON.parse(await readFile(join(snapshot.root, 'manifest.json'), 'utf8')).files).toEqual(snapshot.files);
  });

  it('captures and freezes the project before asynchronous snapshot work', async () => {
    const { project } = await projectWithScript();
    const creating = createSnapshot(project, 'run-captured');
    project.cases.c.name = 'Mutated during capture';
    const snapshot = await creating;
    project.cases.c.name = 'Mutated after capture';
    expect(snapshot.project.cases.c.name).toBe('Case');
    expect(Object.isFrozen(snapshot.project.cases.c)).toBe(true);
  });

  it('fingerprints semantic definitions independent of run, key order, root, and video', async () => {
    const first = await projectWithScript();
    const second = await projectWithScript();
    const group = (video: boolean) => ({ z: { id: 'z', name: 'Group', enabled: true, session: 'isolated' as const, execution: 'serial' as const, concurrency: 1, setup: [], teardown: [], beforeEach: [], cases: ['c'], failFast: false, video, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false }, sessionStorage: [] } });
    first.project.groups = group(false);
    second.project.groups = group(true);
    const a = await createSnapshot(first.project, 'fingerprint-a');
    const equivalent = structuredClone(second.project);
    equivalent.root = second.root;
    equivalent.cases = { c: structuredClone(equivalent.cases.c) };
    const b = await createSnapshot(equivalent, 'fingerprint-b');
    expect(a.fingerprint).toBe(b.fingerprint);
    const reordered = Object.fromEntries(Object.entries(equivalent).reverse()) as typeof equivalent;
    const keyOrderChanged = await createSnapshot(reordered, 'fingerprint-order');
    expect(keyOrderChanged.fingerprint).toBe(b.fingerprint);
    equivalent.cases.c.name = 'Changed';
    const changed = await createSnapshot(equivalent, 'fingerprint-c');
    expect(changed.fingerprint).not.toBe(b.fingerprint);
  });

  it('keeps fingerprints stable when discovered script sources arrive in a different order', async () => {
    const { root, project } = await projectWithScript();
    await writeFile(join(root, 'scripts', 'fixed', 'ä.ts'), 'export default () => "umlaut";');
    const firstCase = structuredClone(project.cases.c);
    const secondCase = { ...structuredClone(project.cases.c), id: 'second', name: 'Second', beforeEach: [{ ref: 'scripts/fixed/ä.ts' }] };
    project.cases = { c: firstCase, second: secondCase };
    const first = await createSnapshot(project, 'source-order-a');
    project.cases = { second: secondCase, c: firstCase };
    const second = await createSnapshot(project, 'source-order-b');
    expect(first.fingerprint).toBe(second.fingerprint);
  });

  it('rejects a project script import outside fixed and generated script roots', async () => {
    const { root, project } = await projectWithScript();
    await writeFile(join(root, 'outside.ts'), 'export const value = 1;');
    await writeFile(join(root, 'scripts', 'fixed', 'run.ts'), "import { value } from '../../outside.js'; export default () => value;");

    await expect(createSnapshot(project, 'run-outside')).rejects.toThrow(/outside|snapshot root|script root/i);
  });

  it('does not overwrite an existing run snapshot', async () => {
    const { root, project } = await projectWithScript();
    await createSnapshot(project, 'run-immutable');
    await writeFile(join(root, 'scripts', 'fixed', 'run.ts'), "export default () => 'changed';");

    await expect(createSnapshot(project, 'run-immutable')).rejects.toThrow(/snapshot phase failed/i);
    await expect(readFile(join(root, '.autotest', 'runs', 'run-immutable', 'snapshot', 'scripts', 'fixed', 'run.ts'), 'utf8'))
      .resolves.toBe('export default () => null;');
  });
});
