# Task 4 implementation report

Implemented deterministic local HTML fixture generation and an actual stateful HTTP service using Node HTTP (no new dependencies). Only task-owned files changed. No commits were made; owned source/test/template files were staged separately from existing staged work.

## Files

- `src/fixtures/catalog.ts`: manifest and scenario interfaces/catalog.
- `src/fixtures/generate.ts`: generator with canonical output-path protection, escaped HTML shell substitutions, per-case YAML and group YAML generation validated against shared domain schemas.
- `src/fixtures/state.ts`: process-owned namespace state (customers, deterministic IDs, authenticated state).
- `src/fixtures/server.ts`: two loopback listeners, request validation, real login/customer/reset/session endpoints, cleanup on partial startup failure.
- `fixtures/templates/{shell,login,customer}.html`: ordinary login, keyboard-event login and customer CRUD UI. Customer values use DOM textContent, never innerHTML.
- `tests/support/site.ts`: temporary generated directory, ephemeral ports, idempotent close with output cleanup.
- `tests/integration/fixtures.test.ts`: filesystem, HTTP, namespace/process isolation, and Chromium interaction tests.

## RED / GREEN evidence

1. Added integration tests before implementation. `npm run test:integration -- tests/integration/fixtures.test.ts` failed with `Cannot find module '../../src/fixtures/generate.js'`; scripts integration remained 10/10 passing. This first RED was missing implementation/import rather than a route assertion.
2. Implemented generator/server/templates; first GREEN was 2 files / 13 tests passed, plus successful `npm run typecheck`.
3. Added real-browser coverage of login, keyboard event behavior, CRUD, text escaping, and session reset; 2 files / 14 tests passed.
4. Explicit route mutation verification: temporarily changed registered `/health` to `/missing-health` and ran the same integration command. It failed with `expected 404 to be 200` at the health assertion (1 failed / 13 passed). Restored production source immediately. This confirms route removal is caught; it is a mutation check, not the original test-first RED.
5. Final commands on restored source, Node v22.23.5:

```text
npm run test:integration -- tests/integration/fixtures.test.ts
Test Files  2 passed (2)
Tests       14 passed (14)
Duration    3.84s

npm run typecheck
tsc --noEmit
[exit 0]

git diff --check
[exit 0, no output]
```

The integration npm script also selects the preexisting scripts suite, hence 14 total tests (4 fixture tests, 10 scripts tests). Chromium is genuinely launched headlessly; no browser mocks or network mocks.

## Interfaces for Task 5

```ts
generateFixtures(outDir: string): Promise<FixtureManifest>
startFixtureSite(manifest: FixtureManifest, options?: { port?: number; framePort?: number }):
  Promise<{ baseURL: string; frameURL: string; close(): Promise<void> }>
startTestSite(): Promise<{
  baseURL: string; frameURL: string; manifest: FixtureManifest; close(): Promise<void>
}>
```

Manifest shape, also serialized as `manifest.json`:

```ts
{
  version: 1,
  outDir: string, // absolute generated project root
  htmlDir: string, // absolute <outDir>/html
  site: { host: '127.0.0.1', port: 0, framePort: 0 },
  scenarios: Array<{
    id: string; path: string; tags: string[];
    expected: string; parallelSafe: boolean;
  }>
}
```

Scenario IDs/paths: `login` `/login`, `keyboard-login` `/keyboard-login`, `customers` `/customers`. `/` also serves ordinary login. Each is parallel-safe when callers assign their own namespace. `baseURL` and `frameURL` contain the *actual* bound addresses after both `127.0.0.1` listeners bind, including when the caller passes port 0. The second origin currently serves the same baseline routes/state; iframe matrix expansion belongs to Task 20.

Output structure:

```text
<outDir>/
  manifest.json
  autotest.yaml
  html/login.html
  html/keyboard-login.html
  html/customers.html
  cases/login.yaml
  cases/keyboard-login.yaml
  cases/customers.yaml
  groups/baseline.yaml
```

Generated config is exactly the YAML equivalent of `{ root: <absolute outDir>, baseURL: 'http://127.0.0.1', cases: ['cases/*.yaml'], groups: ['groups/*.yaml'] }`. Individual case/group documents are shared-schema-valid natural cases/isolated serial group. The baseURL is a placeholder origin: callers must replace it with the returned live `baseURL` before execution. No port is guessed. Existing repository discovery currently expects inline definitions; parent will update it to the approved file-backed format. Generator does not mutate templates, including attempts to target the template directory or descendants via canonical path aliases.

## HTTP / browser contract

- `GET /health` -> 200 `{ status: 'ok' }` on both origins.
- `POST /api/login` JSON `{ username: 'demo', password: 'demo-password', namespace?: string }` -> 200 `{ authenticated: true, username: 'demo' }`, wrong credentials -> deterministic 401. These are explicitly public demo credentials, not real secrets.
- `GET /api/session?namespace=x` -> `{ authenticated: boolean }`.
- `GET /api/customers?namespace=x` -> `Customer[]`, initially empty.
- `POST /api/customers?namespace=x` JSON `{name,email}` -> 201 customer `{id,name,email}`.
- `GET /api/customers/:id?namespace=x` -> customer or 404.
- `PUT /api/customers/:id?namespace=x` -> replace name/email; `PATCH` -> merge/validate; both return customer.
- `DELETE /api/customers/:id?namespace=x` -> 204 or 404.
- `POST /api/test/reset` JSON `{ namespace: 'x' }` clears only namespace x, including session state/ID counter. Missing/invalid namespace -> 400. It cannot touch filesystem or another server process's state.
- Query namespace defaults to `default`; identifiers must match `[A-Za-z0-9_.-]{1,100}`. Customer name/email validated. Request JSON body capped at 64 KiB; malformed input -> 400. Unknown routes -> 404; unsupported customer methods -> 405.
- UI inputs use labels `Username`, `Password`, `Name`, `Email`. Login button: `Sign in`; successful status: `Welcome, demo`.
- Keyboard fixture rejects fill-only login with `Use the keyboard to enter both fields`. Use `pressSequentially()` on both inputs and `Enter` to submit. It observes real trusted keydown events on each field. Ordinary login accepts fill/click.
- Customer buttons: `Create customer`, `Save customer`, accessible `Edit <customer name>`, `Delete <customer name>`; statuses `Customer created`, `Customer updated`, `Customer deleted`.

Fixture code owns its listener/state lifecycle. Call `close()` in `finally`. `startTestSite()` additionally deletes its own temporary directory and supports repeated closes. There are no fixed ports, randomized failure branches, or external application dependencies.

## Reviewer Fix Round 1

Preserved each page's query string in generated navigation links, so a namespace remains selected moving among Login, Keyboard login, and Customers. Customer delete now checks `response.ok`; a failed/stale delete sets `Could not delete customer` without the success status. A successful delete of the record being edited clears edit mode and resets the form/button.

RED: before changing templates, ran:

```text
npx vitest run tests/integration/fixtures.test.ts
Test Files  1 failed (1)
Tests       3 failed | 4 passed (7)
```

Failures were observed for namespace navigation (`expected null to be 'a'`), retained edited form value (`expected 'Old' to be ''`), and no stale-delete feedback (`expected '' to be 'Could not delete customer'`).

GREEN after changes:

```text
npx vitest run tests/integration/fixtures.test.ts
Test Files  1 passed (1)
Tests       7 passed (7)

npm run typecheck
tsc --noEmit
[exit 0]
```

The namespace regression creates distinct real server data for namespaces `a` and `b`, then uses browser navigation and confirms each customers page still displays only its own record; the default namespace remains empty. The edit regression deletes the selected row and then creates a new customer to prove editing state was cleared. The failure regression resets the active namespace to make the visible record stale, clicks Delete, observes the actual 404, and checks that no success status was shown.
