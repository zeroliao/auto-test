import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunControl } from '../../src/engine/control.js';
import { HandoffRegistry } from '../../src/engine/handoff.js';

describe('execution control', () => {
  afterEach(() => vi.useRealTimers());

  it('pauses only the handed-off execution active clock', async () => {
    vi.useFakeTimers();
    const run = new RunControl();
    const first = run.forExecution('first');
    const second = run.forExecution('second');
    first.start();
    second.start();
    first.activeClock.pause();
    await vi.advanceTimersByTimeAsync(50);
    first.activeClock.resume();
    expect(first.activeClock.elapsedMs).toBe(0);
    expect(second.activeClock.elapsedMs).toBe(50);
    await vi.advanceTimersByTimeAsync(25);
    expect(first.activeClock.elapsedMs).toBe(25);
    expect(second.activeClock.elapsedMs).toBe(75);
  });

  it('cancels the run and all execution signals', () => {
    const run = new RunControl();
    const execution = run.forExecution('case-1');
    run.cancel('requested');
    expect(run.signal.aborted).toBe(true);
    expect(execution.signal.aborted).toBe(true);
    expect(execution.signal.reason).toBe('requested');
  });

  it('resumes a live handoff and reports conflicts for completed handoffs', async () => {
    const registry = new HandoffRegistry();
    const pending = registry.wait({ runId: 'run', executionId: 'case', pageId: 'page', reason: 'inspect', timeoutMs: 1000 });
    const [handoff] = registry.list();
    expect(handoff?.status).toBe('waiting');
    registry.resume(handoff!.id);
    await pending;
    expect(registry.list()[0]?.status).toBe('resumed');
    expect(() => registry.resume(handoff!.id)).toThrow(/completed/i);
  });

  it('rejects an aborted handoff promptly', async () => {
    vi.useFakeTimers();
    const registry = new HandoffRegistry();
    const controller = new AbortController();
    const pending = registry.wait({ runId: 'run', executionId: 'case', pageId: 'page', reason: 'inspect', timeoutMs: 10_000, signal: controller.signal });
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
  });
});
