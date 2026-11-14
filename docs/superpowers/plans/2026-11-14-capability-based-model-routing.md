# 按能力路由模型 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为文本和视觉请求配置独立模型路由，默认都使用已验证支持截图的 `DeepSeek-V4.1-Flash`，并保留旧项目的默认模型回退。

**Architecture:** `models` 保持为可复用的模型档案，新增 `modelRoutes.text` 和 `modelRoutes.vision` 引用档案 ID。路由适配器根据请求中是否包含图片选择档案，按档案 ID 延迟加载和缓存模型，并在请求前检查视觉与工具调用能力；应用组合层提供密钥解析，设置页编辑路由。

**Tech Stack:** Node.js 22、TypeScript、Zod、React、Vitest、Playwright、Vite。

**Spec:** `docs/superpowers/specs/2026-11-14-capability-based-model-routing-design.md`

## Global Constraints

- `modelRoutes` 为可选配置；未配置时保持 `defaultModel` 和首个模型档案的旧回退行为。
- 模型配置按 ID 复用；文本和视觉路由允许引用同一档案或不同档案。
- 有图片的请求走视觉路由，无图片的请求走文本路由。
- 所选路由档案必须声明当前请求所需的 `vision` 和 `tools` 能力；缺少能力时不切换到另一个语义不匹配的路由。
- 本地 API 密钥继续按模型档案 ID 保存，不进入项目配置和运行数据。
- 默认 SiliconFlow 档案使用 `deepseek-ai/DeepSeek-V4.1-Flash`，声明 `vision: true`、`tools: true`，两种路由均引用 `siliconflow`。

---

## File Map

- Modify `src/domain/definitions.ts`: add the optional, strict `ModelRoutesSchema` and expose it in `ProjectDefinition`.
- Modify `src/project/schema.ts`: validate configured route IDs against the model profile map while preserving `defaultModel` checks.
- Create `src/models/router.ts`: select and cache a model profile per request, and enforce request-specific capabilities.
- Modify `src/app/composition.ts`: resolve legacy/default route IDs, build one routed adapter, and load API keys by profile ID.
- Modify `src/app/service.ts`: set visual support on the service fallback model while preserving existing default-model behavior.
- Modify `autotest.config.ts`: explicitly route both text and vision to SiliconFlow DeepSeek V4.1 Flash.
- Modify `web/src/pages/Settings.tsx`: expose text and vision profile selectors and preserve the routes through form/YAML save paths.
- Modify `tests/unit/project.test.ts`: cover the new project route schema and references.
- Create `tests/unit/model-router.test.ts`: cover routing, caching, fallback-independent capability checks, and errors.
- Modify `tests/unit/application.test.ts`: cover default route resolution and key resolution by profile ID.
- Create or modify `tests/e2e/settings-model-routes.spec.ts`: verify both selectors save separate profile IDs and retain profile-based key status.
- Update `tests/integration/fixtures.test.ts` only if it asserts the default model capability values.

## Task 1: Define and Validate Model Routes

**Files:**
- Modify: `src/domain/definitions.ts`
- Modify: `src/project/schema.ts`
- Test: `tests/unit/project.test.ts`

**Interfaces:**
- Produces `ModelRoutesSchema = z.object({ text: z.string().min(1).optional(), vision: z.string().min(1).optional() }).strict()`.
- Produces optional `ProjectDefinition.modelRoutes` with the inferred `{ text?: string; vision?: string }` type.
- `validateProjectReferences(project)` validates only explicitly configured routes; fallback resolution remains in the composition layer.

- [ ] **Step 1: Write failing schema tests**

Add Schema tests proving both routes can share one ID, routes can target separate IDs, partial routes are valid, and a legacy project without `modelRoutes` still parses. Add a repository test proving a route referencing a nonexistent profile is rejected with the capability and ID in the message.

```ts
expect(validateProject({ ...base, models, modelRoutes: { text: 'fast', vision: 'vision' } }).modelRoutes)
  .toEqual({ text: 'fast', vision: 'vision' });
expect(validateProject({ ...base, models, defaultModel: 'fast' }).modelRoutes).toBeUndefined();
```

For the unknown reference, write a temporary `autotest.yaml` with `models.fast` and `modelRoutes.text: missing`, then assert `await expect(new ProjectRepository(root).load()).rejects.toThrow(/text.*missing/i)`.

- [ ] **Step 2: Run the project unit test and confirm it fails on the missing route schema/reference check**

Run: `npx vitest run tests/unit/project.test.ts`

Expected: schema assertions fail because `ProjectDefinition` currently rejects/omits `modelRoutes`; the repository reference test fails because route IDs are not validated.

- [ ] **Step 3: Add the strict route schema and reference validation**

```ts
export const ModelRoutesSchema = z.object({
  text: z.string().min(1).optional(),
  vision: z.string().min(1).optional(),
}).strict();
```

Add `modelRoutes: ModelRoutesSchema.optional()` to `ProjectSchema`. In `validateProjectReferences`, iterate `Object.entries(project.modelRoutes ?? {})`; when an ID is not an own key of `project.models`, throw an error naming the route field and ID.

- [ ] **Step 4: Run project tests and confirm they pass**

Run: `npx vitest run tests/unit/project.test.ts`

Expected: shared, separate, partial, unknown-reference, and legacy cases all pass.

## Task 2: Implement the Request Router

**Files:**
- Create: `src/models/router.ts`
- Create: `tests/unit/model-router.test.ts`
- Uses: `ModelConfig` from `src/domain/definitions.ts`, `ModelAdapter` and `ModelRequest` from `src/domain/model.ts`, `ModelRequestError` from `src/models/shared.ts`.

**Interfaces:**
- `ModelRouterOptions` contains `profiles: Record<string, ModelConfig>`, `textModelId: string`, `visionModelId: string`, and `loadModel(id: string, config: ModelConfig): Promise<ModelAdapter>`.
- `createModelRouter(options: ModelRouterOptions): ModelAdapter` returns one adapter for the execution context.
- The returned adapter exposes `capabilities.vision` from the selected vision profile and `capabilities.tools` from the text profile; each request still checks the actual selected profile before dispatch.

- [ ] **Step 1: Write failing router tests**

Use two real in-memory adapter objects that record calls. Verify a text-only request reaches `loadModel('fast', ...)`, an image-bearing request reaches `loadModel('vision', ...)`, repeated requests reuse each loaded adapter, image requests reject a profile with `vision: false`, and tool requests reject the selected profile with `tools: false` before its `complete` method is called.

```ts
await router.complete(request({ messages: [{ role: 'user', content: 'Describe this image', images: [image] }] }));
expect(loadModel).toHaveBeenCalledWith('vision', profiles.vision);
expect(vision.complete).toHaveBeenCalledOnce();
```

- [ ] **Step 2: Run the router unit test and confirm it fails because the router module does not exist**

Run: `npx vitest run tests/unit/model-router.test.ts`

Expected: module-not-found failure before implementation.

- [ ] **Step 3: Implement request selection, lazy adapter caching, and capability guards**

The image predicate is `request.messages.some((message) => Boolean(message.images?.length))`. Select the vision ID for image-bearing requests and the text ID otherwise. Check the selected `ModelConfig` before loading or calling the provider; require `vision === true` for images and `tools === true` whenever `request.tools.length > 0`. Cache the `Promise<ModelAdapter>` by profile ID so concurrent requests do not construct duplicate adapters.

- [ ] **Step 4: Run the router unit test and confirm it passes**

Run: `npx vitest run tests/unit/model-router.test.ts`

Expected: all route selection, cache reuse, and capability rejection tests pass without network calls.

## Task 3: Connect Routes to Application Defaults

**Files:**
- Modify: `src/app/composition.ts`
- Modify: `src/app/service.ts`
- Modify: `autotest.config.ts`
- Modify: `tests/unit/application.test.ts`
- Test: `tests/integration/agent.test.ts` and `tests/integration/case-runner.test.ts` as needed for screenshot continuation.

**Interfaces:**
- Effective text profile ID: `project.modelRoutes?.text ?? project.defaultModel ?? Object.keys(project.models)[0]`.
- Effective vision profile ID: `project.modelRoutes?.vision ?? effectiveTextProfileId`.
- Composition supplies a `loadModel(id, config)` callback to `createModelRouter`; it calls `application.resolveModelKey(id, project)` and `createModel` once per profile ID.

- [ ] **Step 1: Write failing application tests**

Test that the service fallback profile declares `vision: true`, that `modelKeyStatus()` reports key presence by model profile ID, and that `resolveModelKey('vision', project)` resolves the visual profile's key without placing it in the loaded project. Request selection between explicit text and vision IDs is covered by Task 2's real router adapters.

```ts
expect(project.models.siliconflow).toMatchObject({ vision: true });
expect(await application.modelKeyStatus()).toMatchObject({ vision: true });
expect(JSON.stringify(project)).not.toContain('local-test-value');
```

- [ ] **Step 2: Run the application route tests and confirm they fail before composition uses the router**

Run: `npx vitest run tests/unit/application.test.ts`

Expected: the default profile currently does not declare vision support, so the default assertion fails.

- [ ] **Step 3: Replace the single lazy model with the routed adapter and update defaults**

Build the two effective route IDs using the interface above. Pass all `project.models` profiles to `createModelRouter`. In its loader, resolve the key using that route's profile ID, then construct and cache the adapter. Set `DEFAULT_MODEL.vision` to `true`. In `autotest.config.ts`, set both `modelRoutes.text` and `modelRoutes.vision` to `siliconflow` and keep `defaultModel: 'siliconflow'` for compatibility.

- [ ] **Step 4: Run focused app and agent tests**

Run: `npx vitest run tests/unit/application.test.ts tests/unit/model-router.test.ts tests/integration/agent.test.ts tests/integration/case-runner.test.ts`

Expected: configured routes, existing legacy projects, screenshot observation, semantic assertions, and tool calls all pass their model selection checks.

## Task 4: Add Route Selectors to Settings

**Files:**
- Modify: `web/src/pages/Settings.tsx`
- Create: `tests/e2e/settings-model-routes.spec.ts`
- Uses: `ProjectDefinition.modelRoutes` from Task 1.

**Interfaces:**
- The YAML-form settings draft stores route IDs in `draft.modelRoutes`.
- Text and vision selectors list the same `Object.keys(draft.models)` profiles as the default model selector.
- Saving form mode and switching to YAML mode preserve `modelRoutes`; TypeScript source editing remains unchanged.

- [ ] **Step 1: Write a failing settings E2E test**

Create a temporary YAML project with `fast` and `vision` profiles, open Settings, select `fast` for text and `vision` for screenshots, save, and verify the file contains those two IDs. The existing local-key E2E test continues to verify key status is profile-specific.

```ts
import { parse, stringify } from 'yaml';

const configPath = join(projectRoot, 'autotest.yaml');
await writeFile(configPath, stringify({
  baseURL: 'http://127.0.0.1:9999',
  models: { fast: { adapter: 'compatible', baseURL: 'http://127.0.0.1:9998/v1', model: 'fast' }, vision: { adapter: 'compatible', baseURL: 'http://127.0.0.1:9997/v1', model: 'vision', vision: true } },
  defaultModel: 'fast',
}));
await page.goto(`${uiURL}#settings`);
await page.getByLabel('文本模型').selectOption('fast');
await page.getByLabel('视觉模型').selectOption('vision');
await page.getByRole('button', { name: '保存项目设置' }).click();
expect(parse(await readFile(configPath, 'utf8'))).toMatchObject({ modelRoutes: { text: 'fast', vision: 'vision' } });
```

- [ ] **Step 2: Run the settings E2E test and confirm the selectors are absent**

Run: `npx playwright test tests/e2e/settings-model-routes.spec.ts`

Expected: test fails because Settings currently has no capability route selectors.

- [ ] **Step 3: Add route selectors and preserve values through save/toggle flows**

Use two `<select>` fields labeled `文本模型` and `视觉模型`. Initialize missing route values from the effective default model. On change, update only the corresponding `modelRoutes` property. Include `modelRoutes` in form-mode serialization; YAML mode continues to edit the full config. Do not add API-key values to the page state or serialized project file.

- [ ] **Step 4: Run the settings E2E test and web build**

Run: `npx playwright test tests/e2e/settings-model-routes.spec.ts`

Expected: saving and mode switching preserve separate route IDs and profile-key status.

Run: `npm run build:web`

Expected: Vite production build succeeds.

## Task 5: Full Verification and Configuration Output

**Files:**
- Verify: all files from Tasks 1–4.
- Update: `docs/user-guide.md` only if its model-configuration example is now stale.

- [ ] **Step 1: Run the complete verification set**

Run: `npm run typecheck`, `npm run test:unit`, `npm run test:integration`, `npm run test:e2e`, and `npm run build`.

Expected: all configured tests and both server/client builds pass. If the repository's standard Playwright browser is unavailable, report the exact prerequisite and retain unit, integration, and build evidence.

- [ ] **Step 2: Inspect the final configuration file without exposing secrets**

Verify `autotest.config.ts` contains one SiliconFlow profile, `vision: true`, `tools: true`, both route IDs set to `siliconflow`, and `defaultModel` set to `siliconflow`. Confirm no API key was added.

- [ ] **Step 3: Report the implemented behavior and print the current `autotest.config.ts` content**

The final response includes the file's complete current text and test results; it does not include `key.json` or other secret files.
