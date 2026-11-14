import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateFixtures } from '../../src/fixtures/generate.js';
import { ProjectRepository } from '../../src/project/repository.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('fixture project integration', () => {
  it('loads generated fixtures with normalized maps and a canonical root', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'autotest-fixture-project-'));
    roots.push(parent);
    const output = join(parent, 'generated');
    await generateFixtures(output);
    const project = await new ProjectRepository(output).load();
    expect(project.root).toBe(output);
    expect(Object.keys(project.cases).sort()).toEqual(['browser-input', 'customers', 'frame-host', 'frame-inner', 'frame-input', 'keyboard-login', 'login']);
    expect(Object.keys(project.groups)).toEqual(['baseline']);
    expect(project.groups.baseline.cases).toHaveLength(7);
  });
});
