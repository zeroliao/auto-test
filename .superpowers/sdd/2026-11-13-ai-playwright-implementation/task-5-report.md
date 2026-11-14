# Task 5 implementation report

Implemented frame-aware browser tools and actual Chromium coverage. No commits were made. Task-owned files were staged explicitly; pre-existing staged work was left as-is.

## Files

- `src/browser/frames.ts`: nested `frameLocator` chains and explicit supported ARIA role dispatch.
- `src/browser/locators.ts`: synchronous locator resolution, visible filtering, and a pre-action uniqueness check.
- `src/browser/input.ts`: click, platform-aware select-all, clear, sequential key entry, value verification, and optional blur. Secret values are only reported as a match result.
- `src/browser/observe.ts`: bounded page/frame metadata, at most 100 total element summaries, capped labels/text, and an opt-in bounded JPEG screenshot.
- `src/browser/tools.ts`: Zod validation, execution ID propagation, click uncertainty reporting without retry, supported input/select/check/press/wait/upload/observe/handoff/assert actions, and upload-root containment.
- `fixtures/templates/{input,frame,frame-input}.html`: controlled input and two-level cross-origin frame fixtures.
- `src/fixtures/{catalog,generate,server}.ts`: generated fixture routes and substitution of both actual ephemeral origins.
- `tests/integration/browser-tools.test.ts`: real Chromium checks for keyboard-only login, prefilled clearing, hidden and ambiguous targets, nested frames after iframe replacement, controlled input, select/check/wait, bounded observations, rejected roles and upload traversal, and a successful contained upload.
- `tests/integration/{fixtures,project-fixtures}.test.ts`: assertions updated for generated fixture scenarios.

## RED / GREEN evidence

Added the browser integration test before the browser module. The requested command initially failed with `Cannot find module '../../src/browser/tools.js'`, confirming the missing implementation was the test failure. An intermediate run then exposed observation-shape and stale fixture-count expectations; those were corrected and verified.

Final verification (Node v22.23.5):

```text
npx vitest run tests/integration/browser-tools.test.ts
Test Files  1 passed (1)
Tests       5 passed (5)

npm run test:unit
Test Files  3 passed (3)
Tests       25 passed (25)

npm run test:integration
Test Files  4 passed (4)
Tests       23 passed (23)

npm run typecheck
tsc --noEmit
[exit 0]
```

Chromium launches locally and accesses the actual generated fixture server on two assigned loopback ports. The iframe replacement case reuses the same selector chain on the next action, proving locators are rebuilt instead of retaining a stale frame handle. Upload containment is checked against the provided project/run roots; no root means uploads are rejected. Click errors return `uncertain: true` and are never retried.

## Review Fix Round 1

Fixed all four findings:

- Secret entry now compares the full observed input value with the expected value internally. Mismatches return a generic error; successful secret results contain only `{ matches: true }`.
- Upload roots and files are resolved with `realpath` before containment checks. Playwright receives the canonical file paths, so a symlink or junction pointing outside an allowed project/run root is rejected.
- Observation labels are capped at 200 characters. Optional screenshots use JPEG quality 60, clip to at most 1600x1200, and omit payloads above 1 MiB with an explicit reason and dimensions.
- Press exceptions return `status: 'error'` and `uncertain: true`; the operation is never retried. This conservative behavior also covers Enter submissions.

### RED

Before production changes, ran:

```text
npx vitest run tests/integration/browser-tools.test.ts
Test Files  1 failed (1)
Tests       4 failed | 5 passed (9)
```

The four expected failing cases showed: same-length wrong secret accepted (`status: passed`); symlinked outside upload accepted (`status: passed`); accessible label length 600 rather than at most 200; and press failure returned `status: passed` without uncertainty. The same-length password test also asserts neither the expected nor actual secret appears in the result.

### GREEN

After the changes:

```text
npx vitest run tests/integration/browser-tools.test.ts
Test Files  1 passed (1)
Tests       9 passed (9)

npm run test:unit
Test Files  3 passed (3)
Tests       25 passed (25)

npm run test:integration
Test Files  4 passed (4)
Tests       27 passed (27)

npm run typecheck
tsc --noEmit
[exit 0]
```

The symlink regression created an outside temporary file and a directory link beneath the allowed run directory; it ran on this Windows environment without requiring a skip. The screenshot regression expands the page viewport and verifies both reported dimensions and the encoded payload cap.

## Review Fix Round 2

Always pass a screenshot clip computed from the viewport or bounded fallback dimensions. With `viewport: null`, the fallback metadata (1280x720) previously described an unbounded 2400x1600 browser screenshot. The real Chromium regression creates a null-viewport context, resizes its window to 2400x1600 using CDP, decodes the JPEG SOF dimensions, and checks they equal the returned metadata and stay within 1600x1200.

### RED

Before the production fix:

```text
npx vitest run tests/integration/browser-tools.test.ts
Test Files  1 failed (1)
Tests       1 failed | 9 passed (10)
```

The decoded image measured 2400x1600 while the observer reported 1280x720.

### GREEN

After always applying the clip:

```text
npx vitest run tests/integration/browser-tools.test.ts
Test Files  1 passed (1)
Tests       10 passed (10)

npm run test:unit
Test Files  3 passed (3)
Tests       25 passed (25)

npm run test:integration
Test Files  4 passed (4)
Tests       28 passed (28)

npm run typecheck
tsc --noEmit
[exit 0]
```
