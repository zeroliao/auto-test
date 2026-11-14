# Task 9 Report: Persist Run Evidence and Reports

## Delivered

- `EventStore` appends serialized runtime events with monotonic sequence numbers, supports `readAfter`, resumes from an existing event file, serializes writes from multiple instances in-process, and redacts configured known secret values before persistence.
- `ArtifactManager` starts one trace per BrowserContext, associates each Page (including popups) with an owner and time range, captures failed-owner screenshots in the before-close hook, retains traces for failed owners or group issues, and removes traces after fully successful contexts. Artifact errors are available through `errors` and can be appended as `artifact.error` events through an injected EventStore.
- When group video is enabled, `GroupSession` configures recording before creating Pages. ArtifactManager collects and returns actual video paths after Context close.
- `writeReports` creates `result.json`, `events.ndjson`, `report.html`, `junit.xml`, `artifacts/`, and `snapshot/`. JSON is written from RunResult; known secrets are redacted before persistence. HTML and XML escape case data and event logs. JUnit maps pending, blocked, error, and cancelled cases to errors; skipped stays skipped. Group issues and run-level errors also appear as JUnit errors.
- HTML includes assertion evidence, artifact links, source/parent execution references, token usage with unknown values displayed as `unknown`, group issues, and runtime events.

## Verification

- RED phase: the requested report and artifact test commands initially failed because the modules were missing. Added regression cases also failed for secret persistence, absent owner/group diagnostics, and missing collected video paths before implementation.
- `npm run test:unit -- tests/unit/reports.test.ts`: passed (the package script runs the full unit directory): 40 tests.
- `npm run test:integration -- tests/integration/artifacts.test.ts`: passed (the package script runs the full integration directory): 51 tests.
- `npm run typecheck`: passed.
- Real Playwright integration verifies readable trace ZIP records, failure screenshot before Page close, successful trace deletion, teardown-failure trace retention, video retrieval after Context close, and cleanup despite screenshot collection failure.

## Composition Boundary

Task8's `schedule` still does not construct and inject ArtifactManager hooks, record case outcomes before Page closure, report group teardown issues to the manager, or compose the returned artifact paths into each `CaseResult`. The available integration points are `manager.hooks(groupId, { video })`, `manager.recordResult(executionId, status)`, `manager.recordGroupIssue(context, issue)`, and `manager.finish(context, caseResults)`. This wiring belongs to the later run orchestration/report composition task; these tests exercise the manager and session lifecycle directly.

The Manager accepts an `EventStore` in its options to persist artifact collection diagnostics. Callers must provide known secret values to EventStore and report options because secrets are intentionally not discoverable from definitions.
