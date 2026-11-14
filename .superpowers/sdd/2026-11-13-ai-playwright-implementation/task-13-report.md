# Task 13 Report: Immutable Candidate Versions and Activation

## Delivered

- Added `VersionStore` with content-addressed directories at `scripts/generated/<caseId>/<version>/`, immutable `script.ts` and `manifest.json`, integrity checks on reads, and atomic `active.json` replacement. Candidate IDs and all store paths are validated; symbolic-link components and unsafe dependency paths are rejected. Existing versions remain readable after another candidate is created or activated.
- Added direct and validated batch activation. Direct activation skips execution and records its strategy. Validated activation captures a pinned candidate snapshot, runs the complete selected case with project and group repair disabled, and only enables a single matching result with passed status, cleanup, and at least one passing assertion. Run errors, group teardown errors, mismatched results, failed/pending/cancelled cases, cleanup errors, executor exceptions, and assertion-free results stay disabled. A successful selection is retained if another item in the batch fails.
- Added semantic fingerprints over the selected case and group, original group membership, relevant project configuration, transitive local script bytes, package lock, and declared candidate dependencies. Video settings are excluded. Final candidate and dependency fingerprint checks plus pointer replacement occur under a process-local per-case lock. This follows `ProjectRepository`'s trusted-local-filesystem assumption; a hostile process can still race filesystem changes after a path check, and locks do not coordinate separate Node processes.
- Added `resolveExecution`: a matching active version is used for replay, stale/missing active versions fail explicit replay, and auto mode falls back to model execution. Validation data is returned as an ordinary `RunResult`; the store does not overwrite prior runs or validation reports.
- Extended `runCase` so assertions and semantic usage/model-call telemetry invoked inside fixed or generated scripts are included once in the enclosing case result. Explicit assertion steps and Agent result collection retain their existing paths.

## Interface Decisions

- `CandidateInput` is `{ caseId, source, fingerprint, sourceRunId, mode, dependencies }`; `version` is SHA-256 over the candidate source and its case/fingerprint/mode/dependency identity. `CandidateVersion` remains the existing domain type.
- `VersionSelection` is `{ caseId, version, groupId? }`; `ActivationResult` and strategy are exported from `src/scripts/versions.ts` for future CLI and application-service composition.
- `ActivationDependencies` supplies `store`, `loadProject`, optional `createSnapshot`, and an `execute(snapshot, selection, { mode: 'validate', repair })` callback returning a complete `RunResult`. `validateBatch` validates only; `activateBatch` performs validation first only for the `validated` strategy.
- No shared domain or brief/spec contract changes were needed. This task adds no model cost calculation or budget feature; model token usage remains telemetry.

## Verification

- RED: the first required focused runs failed because `versions.ts` and `activation.ts` did not exist. New runner regressions also failed because fixed/generated script assertions were not reported by `runCase`.
- GREEN: `npx vitest run tests/unit/versions.test.ts tests/integration/activation.test.ts` passed, 25 tests.
- `npx vitest run tests/unit tests/integration` passed, 155 tests across 20 files.
- `npm run typecheck` passed; `git diff --check` passed.
- Coverage includes concurrent same-content creation, per-case activation serialization, immutable/tampered versions, traversal and symlink paths, direct versus validated activation, failed/pending/cancelled/cleanup/executor/run/group/assertion-free errors, source/dependency/case/group changes during validation, semantic usage, and replay invalidation with auto fallback.

## Follow-up Requirements From User

These arrived after Task 13 implementation began and are intentionally left for their owning tasks. Later case configuration should default successful-step logs off and failed-step logs on. Reports should provide a concise step summary focused on the relevant type, with sequence, purpose, result, reason, and repair suggestion. Model configuration should default to SiliconFlow with `deepseek-ai/DeepSeek-V4.1-Flash`, reading the API key from the user's `key.json` `apiKey` without exposing it in snapshots or logs. Wire these through the later configuration, report, and UI tasks; no brief/spec files were changed here.
