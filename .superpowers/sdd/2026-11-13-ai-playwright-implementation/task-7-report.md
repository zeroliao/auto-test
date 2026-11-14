# Task 7 implementation report

Implemented deterministic step assertions, case lifecycle execution, and run summaries. No commit was created.

## Files

- `src/engine/step-runner.ts`: runs fixed scripts with args/saveAs, delegates configured AI execution, returns a clear configuration error when AI is unavailable, and performs Playwright auto-waiting text, URL, value, count, and state assertions. Assertion evidence contains expected and observed data; password values and secret-key fields are redacted.
- `src/engine/case-runner.ts`: runs group beforeEach, case beforeEach, and case steps in order; runs cleanup under a fresh signal and independent deadline after success, failure, or cancellation; records primary and cleanup errors separately; and applies pending/failure/error/cancelled status handling.
- `src/reports/result.ts`: returns per-status counts and exit codes 0 (all passed), 1 (nonempty run with any non-passed case), or 2 (empty run).
- `tests/integration/case-runner.test.ts`: covers real-browser deterministic assertions and mismatch evidence, script argument/saveAs propagation, AI configuration errors, setup/assertion failure cleanup, cancellation, cleanup timeout, and result precedence.

## RED / GREEN evidence

Before implementation, the requested command failed because the runner modules did not exist:

```text
npm run test:integration -- tests/integration/case-runner.test.ts
Failed to load ... Cannot find module '../../src/engine/step-runner.js'
```

The final requested command expands to the complete integration directory in this repository's npm script and Vitest configuration. It passed:

```text
npm run test:integration
Test Files  6 passed (6)
Tests       41 passed (41)
```

Type checking passed:

```text
npm run typecheck
tsc --noEmit
[exit 0]
```

The focused command `npm run test:integration -- tests/integration/case-runner.test.ts` also passed with the same 6 files and 41 tests because the npm script already supplies `tests/integration`.

## Review Fix Round 1

Fixed hidden-target assertion handling. Hidden state and text assertions count raw locator matches, require exactly one target, verify exact text when applicable, and then verify hidden visibility. Targetless text assertions use the same uniqueness rule, so ambiguous matches raise an execution error. Added real Chromium coverage for these cases and a real `createSnapshot`/`runFixedScript` test proving script args and `saveAs` populate `ctx.vars`; the test uses a case definition that references the script so it is included in the snapshot.

Cleanup now checks its independent signal before and after each script, reports deadline expiry, and does not start later scripts after observing cancellation. The runner bounds its own wait and calls `abort()` at the cleanup deadline. Trusted in-process scripts must honor `ctx.signal` and yield to the event loop: JavaScript cannot forcibly terminate same-thread script code that never yields or ignores cancellation. This constraint is covered by a deadline test that verifies the cleanup signal is aborted, no next cleanup step starts, and the case caller returns within its bound.

Removed the unused per-case `groupCleanup` dependency; group teardown belongs to the group lifetime managed by the scheduler.
