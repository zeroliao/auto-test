import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { chromium } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { ArtifactManager } from '../../src/reports/artifacts.js';
import { GroupSession } from '../../src/browser/session.js';
import type { GroupDefinition } from '../../src/domain/definitions.js';

const group: GroupDefinition = { id: 'g', name: 'group', enabled: true, session: 'shared', execution: 'parallel', concurrency: 2, setup: [], teardown: [], beforeEach: [], cases: ['a', 'b'], failFast: false, video: false, repair: { enabled: false, maxAttempts: 0, allowSideEffects: false }, sessionStorage: [] };

describe('artifact collection', () => {
  it('starts tracing once per shared context and retains readable trace only for failed owners', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-artifacts-'));
    const browser = await chromium.launch({ headless: true });
    try {
      const manager = new ArtifactManager(dir);
      const session = await GroupSession.create(browser, group, {}, manager.hooks('g'));
      const one = await session.openCase('pass');
      const two = await session.openCase('fail');
      const startSpy = vi.spyOn(one.context.tracing, 'start');
      const stopSpy = vi.spyOn(one.context.tracing, 'stop');
      await manager.start(one.context, 'pass');
      await manager.start(two.context, 'fail');
      await one.page.setContent('<p>success</p>');
      await two.page.setContent('<p>failure</p>');
      manager.recordResult('pass', 'passed');
      manager.recordResult('fail', 'failed');
      await two.close();
      await one.close();
      await session.close();
      const collected = await manager.finish(session.setupContext, new Map());
      expect(collected.get('fail')?.some((path) => path.endsWith('trace.zip'))).toBe(true);
      const trace = (collected.get('fail') ?? []).find((path) => path.endsWith('trace.zip'))!;
      expect((await stat(join(dir, trace))).size).toBeGreaterThan(100);
      const entries = unzip(await readFile(join(dir, trace)));
      const traceData = [...entries].filter(([name]) => name.endsWith('.trace')).map(([, value]) => value).join('\n');
      expect(traceData).toContain('context-options');
      expect(traceData).toContain('setContent');
      expect(startSpy).not.toHaveBeenCalled();
      expect(stopSpy).toHaveBeenCalledTimes(1);
      expect(collected.get('fail')?.some((path) => path.endsWith('.png'))).toBe(true);
      const ownership = manager.ownership(session.setupContext);
      expect(ownership.filter((entry) => entry.ownerId === 'fail')).toHaveLength(1);
      expect(ownership.every((entry) => entry.endedAt && entry.startedAt <= entry.endedAt)).toBe(true);
      expect(collected.get('pass') ?? []).toEqual([]);
    } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it('discards successful traces and retains a group trace when teardown fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-artifacts-'));
    const browser = await chromium.launch();
    try {
      const manager = new ArtifactManager(dir);
      const success = await GroupSession.create(browser, group, {}, manager.hooks('success'));
      manager.recordResult('pass', 'passed');
      const page = await success.openCase('pass');
      await page.page.setContent('<p>ok</p>');
      await success.close();
      await manager.finish(success.setupContext, new Map());
      expect((await readdir(join(dir, 'artifacts'))).filter((file) => file.endsWith('.zip'))).toHaveLength(0);
      const failed = await GroupSession.create(browser, group, {}, manager.hooks('teardown'));
      manager.recordGroupIssue(failed.setupContext, { groupId: 'teardown', phase: 'teardown', message: 'cleanup failed' });
      await failed.close();
      const artifacts = await manager.finish(failed.setupContext, new Map());
      expect(artifacts.get('teardown')?.some((path) => path.endsWith('trace.zip'))).toBe(true);
    } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it('configures videos before pages exist and returns real video paths only after context close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-video-'));
    const browser = await chromium.launch();
    try {
      const manager = new ArtifactManager(dir);
      const videoGroup = { ...group, video: true };
      const session = await GroupSession.create(browser, videoGroup, {}, manager.hooks('video', { video: true }));
      const item = await session.openCase('video-owner');
      expect(item.page.video()).not.toBeNull();
      const pageClosed = vi.spyOn(item.page, 'screenshot').mockRejectedValueOnce(new Error('screenshot unavailable'));
      manager.recordResult('video-owner', 'failed');
      await item.page.setContent('<body>video</body>');
      await session.close();
      const artifacts = await manager.finish(session.setupContext, new Map());
      const video = artifacts.get('video-owner')?.find((path) => path.endsWith('.webm'));
      expect(video).toBeDefined();
      expect((await stat(join(dir, video!))).size).toBeGreaterThan(0);
      expect(pageClosed).toHaveBeenCalled();
      expect(manager.errors.some((error) => error.ownerId === 'video-owner' && error.message.includes('screenshot unavailable'))).toBe(true);
      expect(item.page.isClosed()).toBe(true);
    } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
  });
});

// Read the central directory so real trace JSON is validated without a new zip dependency.
function unzip(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  for (let cursor = 0; cursor <= buffer.length - 46; cursor++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) continue;
    const method = buffer.readUInt16LE(cursor + 10);
    const length = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const offset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    const begin = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    const data = buffer.subarray(begin, begin + length);
    entries.set(name, (method === 8 ? inflateRawSync(data) : data).toString('utf8'));
    cursor += 45 + nameLength + extraLength + commentLength;
  }
  return entries;
}
