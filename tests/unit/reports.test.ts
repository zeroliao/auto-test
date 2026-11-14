import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EventStore } from '../../src/reports/events.js';
import { writeReports } from '../../src/reports/html.js';
import type { RunResult, RuntimeEvent } from '../../src/domain/execution.js';
import { summarizeRun } from '../../src/reports/result.js';

describe('run reports', () => {
  it('redacts known secrets before persistence and resumes concurrent event sequences after reopen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-events-'));
    try {
      const store = new EventStore(dir, { secrets: ['private-token'] });
      const events = await Promise.all(Array.from({ length: 5 }, (_, i) => store.append({ runId: 'r', at: String(i), type: 'step', data: { text: 'use private-token' } })));
      expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(await readFile(join(dir, 'events.ndjson'), 'utf8')).not.toContain('private-token');
      const reopened = new EventStore(dir);
      expect((await reopened.append({ runId: 'r', at: '5', type: 'end', data: null })).seq).toBe(6);
      const overlapping = await Promise.all([store.append({ runId: 'r', at: '6', type: 'log', data: null }), reopened.append({ runId: 'r', at: '7', type: 'log', data: null })]);
      expect(overlapping.map((event) => event.seq)).toEqual([7, 8]);
      expect((await reopened.readAfter(4)).map((event) => event.seq)).toEqual([5, 6, 7, 8]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('preserves EventStore logs, redacts every report and records group issues as CI errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-report-'));
    try {
      const store = new EventStore(dir, { secrets: ['private-token'] });
      await store.append({ runId: 'r', at: 'now', type: 'step', data: 'private-token' });
      await writeReports({ runId: 'r', cases: [], errors: ['private-token'], groupIssues: [{ groupId: 'g', phase: 'teardown', message: 'private-token' }] }, dir, { secrets: ['private-token'] });
      for (const file of ['result.json', 'events.ndjson', 'report.html', 'junit.xml']) expect(await readFile(join(dir, file), 'utf8')).not.toContain('private-token');
      expect(await readFile(join(dir, 'events.ndjson'), 'utf8')).toContain('"seq":1');
      expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain('步骤');
      expect(await readFile(join(dir, 'junit.xml'), 'utf8')).toContain('<error ');
      expect((await stat(join(dir, 'snapshot'))).isDirectory()).toBe(true);
      expect((await stat(join(dir, 'artifacts'))).isDirectory()).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('persists sequenced events and emits escaped HTML and JUnit status mappings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-report-'));
    try {
      const events = new EventStore(dir);
      const first = await events.append({ runId: 'run', at: '2026-01-01T00:00:00.000Z', type: 'log', data: '<script>alert(1)</script>' });
      const second = await events.append({ runId: 'run', at: '2026-01-01T00:00:01.000Z', type: 'log', data: 'second' });
      expect([first.seq, second.seq]).toEqual([1, 2]);
      expect(await events.readAfter(1)).toEqual([second]);

      const run: RunResult = { runId: 'run', errors: [], groupIssues: [], cases: ['pending', 'blocked', 'error', 'cancelled', 'skipped'].map((status, i) => ({
        executionId: `e${i}`, groupId: 'g', caseId: `c${i}`, mode: 'model', status: status as RunResult['cases'][number]['status'],
        cleanup: { status: 'passed', errors: [] }, assertions: [], artifacts: [], usage: { inputTokens: null, outputTokens: null }, modelCalls: 0,
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z', activeMs: 1, handoffMs: 0, reason: '<unsafe>'
      })) };
      await writeReports(run, dir, { events: [first, second] });
      const html = await readFile(join(dir, 'report.html'), 'utf8');
      const junit = await readFile(join(dir, 'junit.xml'), 'utf8');
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
      expect(junit.match(/<error /g)).toHaveLength(4);
      expect(junit.match(/<skipped\/>/g)).toHaveLength(1);
      expect(await readFile(join(dir, 'result.json'), 'utf8')).toContain('"status": "pending"');
      expect(await readFile(join(dir, 'events.ndjson'), 'utf8')).toContain('"seq":1');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('shows repair attempts separately from regression cases in reports and summaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-repair-report-'));
    try {
      const original = { executionId: 'original', groupId: 'g', caseId: 'c', mode: 'replay' as const, status: 'failed' as const,
        cleanup: { status: 'passed' as const, errors: [] }, assertions: [], artifacts: ['failure.png'], usage: { inputTokens: null, outputTokens: null },
        modelCalls: 0, startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z', activeMs: 1, handoffMs: 0 };
      const attempt = { ...original, executionId: 'repair', mode: 'model' as const, status: 'passed' as const, parentExecutionId: 'original', artifacts: [] };
      const run: RunResult = { runId: 'r', cases: [original], repairs: [{ originalExecutionId: 'original', groupId: 'g', caseId: 'c', diagnosis: 'selector changed', attempt }], errors: [], groupIssues: [] };
      expect(summarizeRun(run)).toMatchObject({ exitCode: 1, counts: { failed: 1, passed: 0 }, repairCounts: { passed: 1 } });
      await writeReports(run, dir);
      const html = await readFile(join(dir, 'report.html'), 'utf8');
      const json = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')) as RunResult;
      const junit = await readFile(join(dir, 'junit.xml'), 'utf8');
      expect(html).toContain('独立修复尝试');
      expect(html).toContain('selector changed');
      expect(json.cases).toHaveLength(1);
      expect(json.repairs?.[0].attempt?.status).toBe('passed');
      expect(junit).toContain('failures="1"');
      expect(junit).not.toContain('name="repair"');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('renders Chinese execution summaries and event labels in the HTML report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'autotest-report-'));
    try {
      const run: RunResult = {
        runId: 'run', errors: [], groupIssues: [],
        cases: [{ executionId: 'e', groupId: '', caseId: 'login', mode: 'model', status: 'error',
          reason: '当前模型不支持截图视觉分析。', cleanup: { status: 'passed', errors: [] }, assertions: [], artifacts: [],
          usage: { inputTokens: 0, outputTokens: 0 }, modelCalls: 0, startedAt: 'now', endedAt: 'now', activeMs: 1, handoffMs: 0,
          executionSummary: [{ seq: 1, purpose: '访问页面：https://example.test/login', result: '通过' }, { seq: 2, purpose: '模型请求截图观察', result: '错误', reason: '当前模型不支持截图视觉分析。', fixSuggestion: '关闭截图观察。' }],
        }],
      };
      const event: RuntimeEvent = { runId: 'run', seq: 1, at: 'now', type: 'case.completed', data: { status: 'error' } };
      await writeReports(run, dir, { events: [event] });
      const html = await readFile(join(dir, 'report.html'), 'utf8');
      expect(html).toContain('访问页面：https://example.test/login');
      expect(html).toContain('模型请求截图观察');
      expect(html).toContain('当前模型不支持截图视觉分析。');
      expect(html).toContain('用例完成');
      expect(html).not.toContain('case.completed');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
