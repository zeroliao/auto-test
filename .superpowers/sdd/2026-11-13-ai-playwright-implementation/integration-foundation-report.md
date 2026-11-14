# Integration Foundation Report

## Result

Completed the Tasks 2-4 integration correction. No commit was created and no Git identity was configured.

## Interface and Changes

- `ProjectRepository.load()` now normalizes inline maps or YAML file/glob arrays into the existing cases/groups ID maps. When either field is omitted, it discovers `.yaml` and `.yml` files recursively under that directory. Results are sorted before parsing; YAML duplicate mapping keys and duplicate entity IDs across files fail validation.
- Configured relative roots resolve from the repository directory. The returned root is canonical and absolute. For compatibility with `generateFixtures`, an absolute root is accepted only when its real path equals the repository directory.
- Entity patterns are expanded with Node 22's `node:fs/promises` `glob`. Each match is resolved with `resolveProjectPath`; secret paths and paths escaping through symlinks/junctions are rejected before reading. An explicit list with no YAML matches fails, while empty default discovery directories remain valid.
- `ProjectSnapshot` now exposes `id`, `root`, frozen cloned `project`, `fingerprint`, and SHA-256 `files`, while retaining `runId`, `hash`, `scripts`, and `bundles`. The clone is captured synchronously before the first await. Fingerprints include a stable key-sorted semantic project representation, recursive in-root script bytes, and lockfile bytes; root, run ID, and group video settings are excluded.
- Snapshot output is validated through `resolveProjectPath` before creating its staging directory. Saved output includes project JSON, a manifest, recursive script sources, lockfile when present, and compiled bundles. The manifest records the fingerprint and hashes of saved files. Existing atomic staging/rename and no-overwrite behavior remain.
- Added generated-fixture integration coverage and repository/snapshot regression tests. Existing `parseProjectYaml` callers retain the same validated normalized-map behavior.

## TDD and Verification

Repository RED run before implementation:

```text
npm run test:unit -- tests/unit/project.test.ts
```

Observed `2 failed, 18 passed`: the relative `root` was returned unchanged instead of canonicalized, and array-based YAML discovery failed schema validation (`expected record, received array`).

Snapshot RED run before implementation:

```text
npm run test:unit -- tests/unit/snapshot.test.ts
```

Observed `4 failed, 18 passed` across the unit suite: three snapshot tests showed the missing `id`/`project` interface and project capture behavior; one project test still had an error-message matcher mismatch from the preceding repository RED run.

Passing verification:

```text
npm run test:unit
```

```text
Test Files  3 passed (3)
Tests       22 passed (22)
exit code   0
```

```text
npm run test:integration
```

```text
Test Files  3 passed (3)
Tests       18 passed (18)
exit code   0
```

```text
npm run typecheck
```

```text
tsc --noEmit
exit code 0
```

```text
git diff --check
```

```text
exit code 0
```

Git emitted only expected CRLF conversion notices for the changed TypeScript files.

## Scope and Notes

Changed files are limited to `src/project/repository.ts`, `src/project/schema.ts`, `src/scripts/snapshot.ts`, `tests/unit/project.test.ts`, `tests/unit/snapshot.test.ts`, `tests/integration/project-fixtures.test.ts`, and this report. No Task4-owned fixture source or templates were changed. The `files` map excludes `manifest.json` itself because a manifest cannot contain its own stable SHA-256 without a recursive definition; it covers all other persisted source and bundle bytes.

## Fix Round 1

Resolved the review findings:

- `cases: []` and `groups: []` now produce normalized empty maps. A non-empty explicit list that matches no YAML files still fails clearly.
- Repository file ordering and snapshot fingerprint source ordering now use a locale-independent Unicode code-point comparator instead of `localeCompare`.
- Added tests for explicitly empty lists, deterministic file order using `z.yaml` and `ä.yaml`, and fingerprints that remain stable when script sources are encountered in a different order.

TDD regression run before implementation:

```text
npm run test:unit -- tests/unit/project.test.ts tests/unit/snapshot.test.ts
```

```text
Test Files  1 failed | 2 passed (3)
Tests       2 failed | 23 passed (25)
```

The empty-list test failed because `cases: []` was treated as an explicit path list that matched nothing. The initial ordering test was also blocked by that same behavior because its fixture used `groups: []`; it was changed to `groups: {}` to isolate ordering.

Fix-round verification:

```text
npm run test:unit
```

```text
Test Files  3 passed (3)
Tests       25 passed (25)
exit code   0
```

```text
npm run test:integration
```

```text
Test Files  3 passed (3)
Tests       18 passed (18)
exit code   0
```

```text
npm run typecheck
```

```text
tsc --noEmit
exit code 0
```

```text
git diff --check
```

```text
exit code 0
```

Git emitted only expected CRLF conversion notices for the changed TypeScript files.
