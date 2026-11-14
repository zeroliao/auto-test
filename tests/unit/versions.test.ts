import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VersionStore } from '../../src/scripts/versions.js';
import { temporaryProject } from '../support/project.js';

const projects: Array<Awaited<ReturnType<typeof temporaryProject>>> = [];
afterEach(async () => { await Promise.all(projects.splice(0).map((p) => p.dispose())); });
async function fixture() {
  const project = await temporaryProject(); projects.push(project);
  return { ...project, store: new VersionStore(project.root) };
}
const input = { caseId: 'c', source: 'export default () => null;', fingerprint: 'a'.repeat(64), sourceRunId: 'run-1', mode: 'script' as const, dependencies: ['scripts/fixed/helper.ts'] };

describe('immutable candidate versions', () => {
  it('persists original-failure and repair execution provenance without marking validation or activation', async () => {
    const { root, store } = await fixture();
    const candidate = await store.create({ ...input, sourceExecutionId: 'original-failed', repairExecutionId: 'repair-passed' });
    const reloaded = await new VersionStore(root).get(candidate);
    expect(reloaded).toMatchObject({ sourceExecutionId: 'original-failed', repairExecutionId: 'repair-passed' });
    expect(reloaded.validationRunId).toBeUndefined();
    expect(await store.active(input.caseId, input.fingerprint)).toBeUndefined();
  });
  it('deduplicates content, preserves provenance, and keeps old source and manifests readable', async () => {
    const { root, store } = await fixture();
    const first = await store.create(input);
    const manifest = await readFile(join(root, 'scripts/generated/c', first.version, 'manifest.json'), 'utf8');
    const duplicate = await store.create({ ...input, sourceRunId: 'run-2' });
    const newer = await store.create({ ...input, source: 'export default () => 42;' });
    expect(first.version).toMatch(/^[a-f0-9]{64}$/);
    expect(duplicate).toEqual(first);
    expect(newer.version).not.toBe(first.version);
    expect(await readFile(join(root, first.sourcePath), 'utf8')).toBe(input.source);
    expect(await readFile(join(root, 'scripts/generated/c', first.version, 'manifest.json'), 'utf8')).toBe(manifest);
    expect(await store.list('c')).toEqual(expect.arrayContaining([first, newer]));
    expect(await store.get(first)).toEqual(first);
  });

  it('publishes only complete versions when identical creates race across store instances', async () => {
    const { root, store } = await fixture();
    const versions = await Promise.all(Array.from({ length: 8 }, () => new VersionStore(root).create(input)));
    expect(new Set(versions.map((v) => v.version)).size).toBe(1);
    expect(await store.list('c')).toHaveLength(1);
    expect(await readdir(join(root, 'scripts/generated/c'))).toEqual([versions[0]!.version]);
  });

  it.each(['..', '../outside', 'c/../../x', 'c\\x', '%2e%2e', 'C:\\temp', 'CON', 'c.'])('rejects unsafe case IDs %s', async (caseId) => {
    const { store } = await fixture();
    await expect(store.create({ ...input, caseId })).rejects.toThrow(/invalid/i);
    await expect(store.list(caseId)).rejects.toThrow(/invalid/i);
  });

  it('rejects traversal selections, unsafe dependencies, and tampering instead of rewriting immutable files', async () => {
    const { root, store } = await fixture();
    await expect(store.get({ caseId: 'c', version: '../../outside' })).rejects.toThrow(/invalid/i);
    await expect(store.create({ ...input, dependencies: ['../outside.ts'] })).rejects.toThrow(/dependenc/i);
    const first = await store.create(input);
    await writeFile(join(root, first.sourcePath), 'tampered');
    await expect(store.get(first)).rejects.toThrow(/integrity/i);
    await expect(store.create(input)).rejects.toThrow(/integrity/i);
    expect(await readFile(join(root, first.sourcePath), 'utf8')).toBe('tampered');
  });

  it('refuses symlinked version roots even when the destination is inside the project', async () => {
    const { root, store } = await fixture();
    await mkdir(join(root, 'redirected'));
    await mkdir(join(root, 'scripts'), { recursive: true });
    await symlink(join(root, 'redirected'), join(root, 'scripts/generated'), 'junction');
    await expect(store.create(input)).rejects.toThrow(/symbolic|link/i);
    expect(await readdir(join(root, 'redirected'))).toEqual([]);
  });

  it('detects manifest changes even if a malicious sourcePath points to matching external content', async () => {
    const { root, store } = await fixture();
    const version = await store.create(input);
    const path = join(root, 'scripts/generated/c', version.version, 'manifest.json');
    await writeFile(path, JSON.stringify({ ...version, sourcePath: '../outside.ts', fingerprint: createHash('sha256').update('other').digest('hex') }));
    await expect(store.get(version)).rejects.toThrow(/integrity|invalid/i);
  });
});
