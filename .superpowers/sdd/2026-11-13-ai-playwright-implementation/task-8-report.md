# Task 8 implementation report

Implemented grouped scheduling, cancellation control, per-execution active clocks, and human handoff tracking. No commit was created.

## Files

- `src/engine/scheduler.ts`: schedules enabled groups and cases, applies global active-group and active-case limits plus group-local limits, runs group setup and teardown, blocks only cases in a group whose setup failed, supports fail-fast and cancellation, and accepts an optional real standalone-session opener.
- `src/engine/control.ts`: provides run and per-execution abort signals, independent active clocks, handoff-time accounting, and cleanup deadline signals.
- `src/engine/handoff.ts`: tracks logical page IDs and handoff state, supports resume/cancel/timeout, rejects unknown or completed handoffs, and removes abort listeners when a wait ends.
- `tests/unit/scheduler.test.ts`: uses promise barriers to verify global case concurrency, serial group behavior, fail-fast scheduling, setup-failure isolation, teardown, and cancellation release of case-slot waiters.
- `tests/integration/control.test.ts`: verifies execution-local clock pausing, run cancellation propagation, handoff resume conflicts, and cancel-aware handoff waiting.

## RED / GREEN evidence

Before the implementation modules were created, both requested commands failed while importing the expected missing modules:

```text
npm run test:unit -- tests/unit/scheduler.test.ts
Cannot find module '../../src/engine/scheduler.js'

npm run test:integration -- tests/integration/control.test.ts
Cannot find module '../../src/engine/control.js'
```

The final requested commands passed:

```text
npm run test:unit -- tests/unit/scheduler.test.ts
Test Files  4 passed (4)
Tests       30 passed (30)

npm run test:integration -- tests/integration/control.test.ts
Test Files  7 passed (7)
Tests       48 passed (48)

npm run typecheck
tsc --noEmit
[exit 0]
```

The npm scripts include the complete unit or integration directory in addition to the named test path. Each launched command completed before this report was written.

## Runtime boundary

Group setup and teardown scripts run through the injected dependency with the live `SchedulerSession`, so the caller can build the real management-page context. Standalone cases require `openStandalone`; when it is not configured, the result is `blocked` with an explicit reason. A group that is cancelled before acquiring an active-group slot does not open a session or execute setup/teardown; after a session is opened, configured teardown scripts are attempted once in `finally` with an independent signal. In-flight case cancellation relies on the case runner and trusted scripts honoring the supplied abort signal.

## Review Fix Round 1

Fixed the queued fail-fast race by rechecking the group's failure flag after a worker acquires both case slots. A queued case is now marked `skipped` without entering `runCase`. Case execution controls, active clocks, and timeout timers are created only after those slots have been acquired, so queue time does not consume the active timeout.

Standalone selection now excludes cases referenced by any project group, including groups that were not selected for the current run. Standalone work acquires the global group and case quotas before opening its session, and releases both quotas in `finally`. Multiple standalone cases may be scheduled concurrently while those same project-wide limits remain in force.

Group teardown now shares one `project.timeouts.cleanup` deadline (10 seconds by default). At the deadline the scheduler aborts the teardown signal, stops starting later teardown scripts, records a `GroupIssue` containing `Group teardown incomplete: cleanup deadline exceeded`, and closes that group's session. A teardown script that ignores its signal may continue in-process after the deadline; closing the session releases resources owned by this group, while unrelated case contexts remain untouched.

### RED

The new focused scheduler regressions failed before the fix:

```text
npm run test:unit -- tests/unit/scheduler.test.ts
Test Files  1 failed | 3 passed (4)
Tests       4 failed | 31 passed (35)
```

The failures reproduced a queued case entering after `failFast`, a never-settling teardown blocking the run, a queued case timing out before execution, and a case from an unselected group being incorrectly scheduled as standalone.

### GREEN

After the changes, all requested checks passed:

```text
npm run test:unit -- tests/unit/scheduler.test.ts
Test Files  4 passed (4)
Tests       36 passed (36)

npm run test:integration -- tests/integration/control.test.ts
Test Files  7 passed (7)
Tests       48 passed (48)

npm run typecheck
tsc --noEmit
[exit 0]
```

## Review Fix Round 2

The single group cleanup deadline now covers teardown scripts and `SchedulerSession.close()`. The scheduler invokes `close()` even when a teardown script has already exhausted the deadline, then races its promise against the same deadline instead of awaiting it without a bound. Deadline expiry aborts the shared teardown signal, records one explicit incomplete/deadline `GroupIssue`, and prevents later teardown scripts from starting. `Promise.race` observes a pending close promise's eventual rejection after the scheduler has returned.

### RED

Added a fake-timer regression with a no-op teardown and a `close()` promise that never settles. Before the fix:

```text
npm run test:unit -- tests/unit/scheduler.test.ts
Test Files  1 failed | 3 passed (4)
Tests       1 failed | 36 passed (37)
```

The scheduler did not return within the configured cleanup deadline because it awaited `session.close()` after clearing the deadline timer.

### GREEN

After the fix:

```text
npm run test:unit -- tests/unit/scheduler.test.ts
Test Files  4 passed (4)
Tests       37 passed (37)

npm run test:integration
Test Files  7 passed (7)
Tests       48 passed (48)

npm run typecheck
tsc --noEmit
[exit 0]
```
