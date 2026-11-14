export class ActiveClock {
  private accumulated = 0;
  private runningSince = 0;
  private paused = true;

  get elapsedMs(): number { return this.accumulated + (this.paused ? 0 : Math.max(0, Date.now() - this.runningSince)); }
  pause(): void { if (!this.paused) { this.accumulated = this.elapsedMs; this.paused = true; } }
  resume(): void { if (this.paused) { this.paused = false; this.runningSince = Date.now(); } }
  start(): void { this.resume(); }
}

export class ExecutionControl {
  readonly signal: AbortSignal;
  readonly activeClock = new ActiveClock();
  private readonly controller = new AbortController();
  private readonly relay: () => void;
  private handedOffMs = 0;

  constructor(readonly executionId: string, parent: AbortSignal) {
    this.signal = this.controller.signal;
    this.relay = () => this.controller.abort(parent.reason);
    if (parent.aborted) this.relay(); else parent.addEventListener('abort', this.relay, { once: true });
  }

  start(): void { this.activeClock.start(); }
  get handoffMs(): number { return this.handedOffMs; }
  cancel(reason?: unknown): void { this.controller.abort(reason); }
  async waitForHandoff<T>(wait: () => Promise<T>): Promise<T> {
    const started = Date.now();
    this.activeClock.pause();
    try { return await wait(); } finally { this.handedOffMs += Math.max(0, Date.now() - started); this.activeClock.resume(); }
  }
  cleanupDeadline(timeoutMs: number): { signal: AbortSignal; dispose(): void } {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Cleanup deadline exceeded')), timeoutMs);
    return { signal: controller.signal, dispose: () => clearTimeout(timer) };
  }
}

export class RunControl {
  private readonly controller = new AbortController();
  private readonly executions = new Map<string, ExecutionControl>();
  readonly signal = this.controller.signal;

  cancel(reason?: unknown): void {
    if (this.signal.aborted) return;
    this.controller.abort(reason);
    for (const execution of this.executions.values()) execution.cancel(reason);
  }
  forExecution(executionId: string): ExecutionControl {
    let control = this.executions.get(executionId);
    if (!control) { control = new ExecutionControl(executionId, this.signal); this.executions.set(executionId, control); }
    return control;
  }
}
