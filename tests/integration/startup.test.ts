import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startProject } from '../../scripts/start.js';
import { generateFixtures } from '../../src/fixtures/generate.js';

describe('full project startup', () => {
  it('starts the workbench and fixture site while reusing existing fixtures', async () => {
    const root = await mkdtemp(join(tmpdir(), 'autotest-startup-'));
    const fixtures = join(root, '.autotest/fixtures');
    await writeFile(join(root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:4174\n');
    await generateFixtures(fixtures, { includeMatrix: true });
    await mkdir(join(fixtures, 'cases'), { recursive: true });
    await writeFile(join(fixtures, 'cases/custom.yaml'), 'keep this file\n');

    let running: Awaited<ReturnType<typeof startProject>> | undefined;
    try {
      running = await startProject(root, { webPort: 0, fixturePort: 0 });

      const [workbench, site] = await Promise.all([
        fetch(`${running.webURL}/api/project`),
        fetch(`${running.fixtureURL}/health`),
      ]);

      expect(workbench.status).toBe(200);
      expect(site.status).toBe(200);
      expect(await readFile(join(fixtures, 'cases/custom.yaml'), 'utf8')).toBe('keep this file\n');
    } finally {
      await running?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('generates fixtures when the manifest is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'autotest-startup-'));
    await writeFile(join(root, 'autotest.yaml'), 'baseURL: http://127.0.0.1:4174\n');

    let running: Awaited<ReturnType<typeof startProject>> | undefined;
    try {
      running = await startProject(root, { webPort: 0, fixturePort: 0 });

      expect(await readFile(join(root, '.autotest/fixtures/manifest.json'), 'utf8')).toContain('"version": 1');
      expect((await fetch(`${running.fixtureURL}/health`)).status).toBe(200);
    } finally {
      await running?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
