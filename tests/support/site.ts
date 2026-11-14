import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateFixtures } from '../../src/fixtures/generate.js';
import { startFixtureSite } from '../../src/fixtures/server.js';

export async function startTestSite() {
  const outDir = await mkdtemp(join(tmpdir(), 'autotest-site-'));
  try {
    const manifest = await generateFixtures(outDir);
    const site = await startFixtureSite(manifest, { port: 0, framePort: 0 });
    let closed = false;
    return { ...site, manifest, async close() {
      if (closed) return;
      closed = true;
      try { await site.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
    } };
  } catch (error) { await rm(outDir, { recursive: true, force: true }); throw error; }
}
