# Task 10 Report: Unified Model Adapters

## Delivered

- Added a unified registry with `registerAdapter(name, factory)` and `createModel(config, env)`, including compatible chat-completions and Anthropic Messages adapters.
- Compatible requests use the configured API root plus `/chat/completions`, map tool results through `tool_call_id`, and encode PNG/JPEG images as data URLs. Anthropic requests use `/messages`, a top-level `system`, base64 image source blocks, `tool_use`, and `tool_result` blocks.
- API keys are looked up for each invocation. Compatible requests use `Authorization: Bearer`; Anthropic requests use `x-api-key`. Error messages omit response bodies and credential values.
- Inference requests have an AbortSignal timeout, propagate caller cancellation, and retry at most twice after 429, 5xx, or transient network failures. 400/401/403/404/422 and malformed successful responses fail without retries. These retries happen in the inference adapter before any browser tool execution; adapters do not execute browser actions.
- Responses are shape-checked, tool argument strings must parse as JSON, and missing token counts remain `null`. Provider token usage is retained as telemetry; no currency conversion or budget counters are provided.
- Added a local HTTP protocol stub and focused tests for both wire protocols, tool call IDs/results, system placement, image encoding, key rotation/header behavior, missing usage, strict validation, 429 and 401 behavior, timeout, and caller abort.

## Protocol Reference

Anthropic request and response fields were checked against the official Messages API documentation at <https://platform.claude.com/docs/en/api/messages> (current Anthropic Messages protocol; `POST /v1/messages`, top-level `system`, `messages` content blocks, `tool_use`/`tool_result`, `anthropic-version`, `x-api-key`, and usage token fields). The implementation uses the documented base64 image source fields and `input_tokens`/`output_tokens` response usage names. The API supports additional content block and error variants outside this adapter's normalized text/tool response scope.

## Verification

- TDD RED: before implementation, `npm run test:unit -- tests/unit/model-adapters.test.ts` failed because `src/models/registry.js` did not exist; the other 40 existing unit tests passed. This showed the new protocol behavior was not implemented.
- GREEN under the original scope: `npm run test:unit -- tests/unit/model-adapters.test.ts` passed: 47 tests across the unit suite, including 7 Task10 adapter tests.
- `npm run typecheck`: passed.
- `git diff --check`: passed.

## User Scope Update

- The user removed model cost calculation and related request/action/token budget settings. Accordingly, `Budget`, `ModelRequest.onRequestAttempt`, budget-only tests, and the project-level budget setting were removed. Bounded protocol retries remain a transport reliability rule; provider-reported token counts remain telemetry only.
- The prior review fix that charged retries against `Budget` was intentionally superseded by this user decision. The regression now verifies that removed `budget` project configuration is rejected by the strict schema.
- Current-scope verification results are recorded after the model and Agent cleanup in the implementation progress ledger.

The protocol tests use local HTTP stubs. They verify request/response conversion and transport behavior only; they do not validate credentials against or claim successful operation with real OpenAI-compatible or Anthropic services. No real provider request was made.
