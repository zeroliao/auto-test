# Task 12 Report: Operation Recording and Candidate Compilation

## Delivered

- Added `OperationRecorder` and connected it to `runCase`. It records only successful tool/assertion operations, associates each with its step and page, records the source run status, and returns an optional `CaseResult.operationRecord`.
- Dynamic type values remain variable references; secret values and tool results are not persisted. Unmapped secret input, observations, unreliable operations, and unknown operations become explicit hybrid fallbacks.
- Added `compileCandidate` using a fixed TypeScript wrapper and serialized JSON replay data. It preserves fixed script refs, arguments, `saveAs`, assertions, and AI steps; runtime resolves value references and delegates actions through the existing tools.
- Added a generic replay executor and snapshot-loader support for recursive fixed-script execution, keeping snapshots as the source of script bytes.
- Integration coverage records real Agent tool calls, resets the fixture state, compiles and runs the candidate without invoking the model again, and covers Frame replacement, dynamic/secret refs, waits, assertions, clicks, fixed scripts, dynamic args, and `saveAs`.

## Verification

- RED: the first focused run failed because `src/scripts/compiler.ts` was missing. A later regression failed because generated fixed-script refs had no replay runner; the loader/runtime hook then made it pass.
- `npx vitest run tests/unit/compiler.test.ts tests/integration/replay.test.ts`: 10 tests passed.
- `npm run test:unit`: 65 tests passed.
- `npx vitest run tests/integration/case-runner.test.ts tests/integration/agent.test.ts`: 20 tests passed.
- `npm run typecheck` and `git diff --check` passed.

## Required Existing-Path Changes

- `src/engine/case-runner.ts` and `src/domain/execution.ts` expose operation records from actual model runs.
- `src/runtime.ts` exports the generic executor; `src/scripts/loader.ts` binds nested fixed-script execution for generated scripts.

No model cost calculation, request/action/token budget settings, or commits were added.

## Review Fix Round 1

- RED: regressions showed explicit recorded assertions were emitted twice, nested refs such as `customer.name` did not resolve in browser tools, hybrid fallbacks discarded the original AI instruction, and generated TypeScript lacked semantic checking.
- Fix: the compiler suppresses recorded assertions that duplicate their explicit step, preserves AI instructions alongside unsupported-operation diagnostics, and emits a `ReplayProgramEntry`-typed JSON literal. Candidate generation now runs the TypeScript compiler API against the runtime export mapping before returning source. Browser input refs support own-property dotted paths and reject prototype-related segments.
- GREEN: compiler/replay tests passed (12 tests); full unit suite passed (67 tests); full integration suite passed (62 tests); `npm run typecheck` and staged diff checks passed. Replay integration confirms a nested `customer.name` ref after an iframe replacement, followed by fixture reset and model-free replay.
- Additional existing-path change: `src/browser/tools.ts` was updated only to resolve nested replay value refs safely.

## Review Fix Round 2

- RED: an inferred non-secret nested ref correctly stored `customer.email`, but its successful type outcome still retained `first-run@example.com`.
- Fix: all inferred `ref` value sources now retain only the successful outcome status, matching explicit refs; non-secret literals retain their existing result behavior.
- GREEN: focused compiler/recorder/replay tests passed (13 tests), `npm run typecheck`, `git diff --check`, and staged diff checks passed. No unrelated production files changed in this round.
