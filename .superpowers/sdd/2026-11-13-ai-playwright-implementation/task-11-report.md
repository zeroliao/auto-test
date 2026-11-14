# Task 11 Report: Controlled Agent and Semantic Assertions

## Delivered

- Added an allowlisted model tool loop for navigation, browser actions, observation, and deterministic assertions. Calls are strictly validated, bound to the `CaseContext` page, bounded to eight turns, and rejected when call IDs or side-effecting actions repeat.
- Agent prompts identify page content as untrusted and omit other case data. Natural cases without an explicit expected result return pending without executing actions. A model's plain completion text cannot pass a case without assertion evidence.
- Added semantic verdict parsing with strict JSON validation. Unsupported, malformed, or unevidenced conclusions become pending; verdict evidence includes the assertion, actual page observation, model usage telemetry, and verdict evidence strings. Agent and semantic token usage is carried into `CaseResult.usage` without converting it to cost.
- Sensitive `valueRef` inputs resolve inside the browser tool using the current case variables. The model and stored action plan see the reference, not the resolved value. Screenshot bytes are sent as image input and excluded from plans and tool text logs.
- Wired model-backed Agent and semantic execution through `step-runner.ts`; natural case execution now consumes Agent assertion results in `case-runner.ts` without running the same expected assertion twice.

## Verification

- RED: `npm run test:unit -- tests/unit/agent.test.ts` and `npm run test:integration -- tests/integration/agent.test.ts` failed because the Agent module was missing; the existing suites remained green.
- GREEN: `npx vitest run tests/unit/agent.test.ts` passed (7 tests); `npx vitest run tests/integration/agent.test.ts` passed (3 tests, Chromium).
- `npm run typecheck` passed.
- The Task11 budget hooks and caps were removed following the user's updated requirement. Model-reported token usage remains telemetry; fixed turn count and case timeout bound execution. Task10 adapter-level budget APIs are outside this Task11 report and are being handled separately.

## Review Fix Round 1

- RED: three new Chromium regressions failed because an unrelated passing URL assertion passed a case despite a conflicting expected result, an expectation-free natural case entered model execution, and `CaseResult` discarded plans and reported zero model calls.
- Fix: natural cases require a non-empty expectation before setup, observation, or action. After agent actions, a separate semantic verdict checks the declared expectation against fresh page evidence; only that verdict can establish the natural case's expected outcome. Semantic verdict evidence retains the page observation and reported token usage.
- Added optional `CaseResult.plans` for serialized Agent plans; every case produced by this runner populates it, while existing result constructors remain source-compatible. Structured AI step plans are retained through the same field. `CaseResult.modelCalls` now counts each logical model completion in Agent and semantic paths.
- GREEN: focused agent tests passed (7 unit, 7 Chromium integration). Full unit suite passed (54 tests), full integration suite passed (58 tests), `npm run typecheck`, `git diff --check`, and `git diff --cached --check` passed.

## Review Fix Round 2

- RED: a new eight-turn regression showed repeated assertions were rejected before final verification; another regression showed an injected `runAgent` could bypass expected-result validation.
- Fix: natural Agent execution performs exactly one independent semantic check of the declared expectation after normal completion or the turn limit. The injected Agent path also performs that check and returns pending when no verifier is configured. Read-only `assert` and `wait` actions can repeat with fresh call IDs; reused IDs and repeated side-effecting actions remain rejected. Model calls increment only after successful completions.
- GREEN: focused agent tests passed (10 unit, 9 Chromium integration); full unit suite passed (57 tests), full integration suite passed (60 tests), `npm run typecheck`, and `git diff --check` passed.
