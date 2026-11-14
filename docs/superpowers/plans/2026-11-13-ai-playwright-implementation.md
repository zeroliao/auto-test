# 本地 AI Playwright 测试工具 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for inline implementation, or superpowers:subagent-driven-development if the user selects delegated execution. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Node.js 22 下交付本机 Web/CLI 共用的测试工具，支持自然语言、固定脚本、登录复用、候选脚本人工启用和可重复运行的本地场景测试。

**Architecture:** 单个 TypeScript ESM 项目，Web 和 CLI 调用相同应用服务与执行引擎。执行引擎管理 Context、Page、动作、断言及运行快照，模型通过受控工具操作页面；已启用的脚本优先回放。文件存储用例与版本，本地运行目录保存事件和报告。

**Tech Stack:** Node.js 22、npm、TypeScript、Playwright、Vitest、Zod、YAML、esbuild、Commander、Fastify、React、Vite、dotenv。模型兼容适配使用 Node fetch；首个原生协议适配选择 Anthropic Messages，通过同一适配器接口调用，不要求用户购买或配置该服务即可运行其他功能。

**Spec:** `docs/superpowers/specs/2026-11-13-ai-playwright-design.md`（已由用户确认）。本计划补充 Node 22、具体工具选择、接口和实施顺序，不改变已确认行为。

**产品决策更新（2026-11-13）：** 用户决定不计算模型货币费用、不配置模型请求/动作/token 预算。保留 provider 返回的 token usage 作为遥测，不换算费用；固定 Agent 轮次、操作超时、用例超时及有限传输重试属于安全/协议约束，不作为预算功能暴露。

**产品补充（2026-11-14）：** 用例 `logging.success` 默认 `false`、`logging.failure` 默认 `true`。按开关生成简洁执行步骤摘要（序号、目的、结果、原因、修复建议），成功摘要聚焦过程与结果，失败摘要聚焦定位与修复；脱敏且不改变原始状态。默认模型为 SiliconFlow `deepseek-ai/DeepSeek-V4.1-Flash`，默认 API 根为 `https://api.siliconflow.cn/v1`，密钥从根目录 `key.json` 的 `apiKey` 本地读取，永不进入提交、快照、报告、浏览器或 API 回包。

## Global Constraints

- 技术基础：Node.js 22、TypeScript、Playwright、Chromium。
- 本机 Web 服务默认绑定 `127.0.0.1`，无需后台账号系统；CLI 可供 CI 使用。
- 默认 `execution: serial`。
- 固定脚本：人工维护的 TypeScript 模块，可传参数、返回变量。
- 候选启用：支持直接批量启用，或批量验证成功后启用。
- 语义判断显式标记；证据不足为待确认。
- 步骤日志始终保存；失败时保存截图、Trace；视频默认关闭，可按组启用。
- 原始回归结果与诊断/修复结果分开汇总，不能用模型修复成功把原失败改为通过。
- 用户使用 nvm 切换 Node 22；执行者只检查版本，不自行切换系统 Node。
- 项目当前只有设计文档，尚无提交；Git 未配置身份。不要伪造身份；有有效身份时按任务提交，否则保留文件并在阶段交付中说明。
- 不索引 CodeGraph。执行时若仓库已有 `.codegraph/`，理解/定位代码先使用 CodeGraph。

## 交付阶段与范围

这是一个有序集成项目，不将引擎、Web、CLI 变成各自维护执行规则的独立产品。各阶段有可运行验收点，按任务依赖顺序实施。

| 阶段 | 任务 | 独立可验收交付 |
| --- | --- | --- |
| P1：文件与浏览器基础 | 1—6 | 校验并加载项目；生成测试站点；验证输入、iframe、共享/独立登录 |
| P2：确定性执行 | 7—9 | 固定步骤用例可调度、取消、清理，产出可信报告和证据 |
| P3：模型与脚本复用 | 10—14 | 两种协议、自然语言/语义断言、候选脚本、两种启用和独立修复 |
| P4：产品入口 | 15—19 | CLI 与五类 Web 页面操作同一引擎，支持实时进度及人工接管 |
| P5：覆盖与交付 | 20—21 | 完整本地场景矩阵、跨入口端到端验证、Node 22 CI 和使用文档 |

这份计划不安装依赖、不启动服务、不调用真实模型。执行阶段首次安装时确认所有依赖支持 Node 22，使用确切解析版本写入 `package-lock.json`；后续使用 `npm ci`。不要用未经查询的未来版本号。

## 源文件职责图

```text
src/
  domain/{definitions,execution,model,recording}.ts     # 共享类型与可序列化契约
  project/{schema,variables,repository,paths}.ts        # YAML/配置、读写冲突、路径和变量
  scripts/{loader,snapshot,compiler,versions,activation}.ts
  browser/{pool,session,frames,locators,input,observe,tools}.ts
  engine/{case-runner,step-runner,scheduler,control,handoff,repair}.ts
  models/{registry,compatible,anthropic,agent,semantic}.ts
  reports/{events,artifacts,result,html,junit}.ts
  app/{service,composition}.ts                         # 所有入口共用的应用用例
  cli/{main,commands}.ts
  server/{app,routes,events,files}.ts
  fixtures/{catalog,generate,server,state}.ts
web/
  src/{main,App}.tsx
  src/api.ts
  src/pages/{Cases,Groups,Scripts,Runs,Settings}.tsx
  src/components/{StepEditor,RunTimeline,ScriptDiff}.tsx
fixtures/templates/                                  # 人工场景模板，不覆盖
tests/
  unit/                                              # 纯逻辑、协议和文件生命周期
  integration/                                       # Vitest + 真实 Chromium/API
  e2e/                                               # Playwright Test + Web/CLI
  live/                                              # 显式开启的真实模型验证
  support/                                           # 临时项目、站点和模型协议桩
```

源码文件按职责拆分，不把整个执行流程堆在 CLI、路由或单个引擎文件中。

## 公共接口约定

任务 1 建立基础类型，后续任务在所属文件补足实现。公共接口使用命名导出；以下是名字和字段约定，不能在各入口自行重命名。

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Status = 'passed' | 'failed' | 'error' | 'blocked' | 'skipped' | 'pending' | 'cancelled';
type ExecutionMode = 'model' | 'replay' | 'validate';
type CandidateMode = 'script' | 'hybrid';
type ValueSource = { literal: Json } | { ref: string; secret: boolean };
type InputValue = { value: string; valueRef?: never } | { valueRef: string; value?: never };

interface ScriptRef { ref: string; args?: Record<string, Json>; saveAs?: string }
interface FrameTarget { selector: string } // 按外层到内层的 iframe 元素定位
type ElementTarget =
  | { by: 'role'; role: string; name: string; exact?: boolean }
  | { by: 'label' | 'text' | 'testId' | 'css'; value: string; exact?: boolean };
interface Target { frames?: FrameTarget[]; element: ElementTarget }
type Action =
  | { op: 'navigate'; url: string }
  | { op: 'click'; target: Target }
  | ({ op: 'type'; target: Target; secret?: boolean; clear?: boolean; blur?: boolean } & InputValue)
  | { op: 'press'; target: Target; key: string }
  | { op: 'select'; target: Target; values: string[] }
  | { op: 'check'; target: Target; checked: boolean }
  | { op: 'upload'; target: Target; files: string[] }
  | { op: 'wait'; target: Target; state: 'visible' | 'hidden' | 'attached' | 'detached' }
  | { op: 'assert'; assertion: Assertion }
  | { op: 'observe'; screenshot?: boolean }
  | { op: 'handoff'; reason: string };

type Assertion =
  | { kind: 'text'; text: string; state: 'visible' | 'hidden'; target?: Target }
  | { kind: 'url'; matches: string }
  | { kind: 'value'; target: Target; equals: string }
  | { kind: 'count'; target: Target; equals: number }
  | { kind: 'state'; target: Target; state: 'visible' | 'hidden' | 'enabled' | 'disabled' | 'checked' }
  | { kind: 'semantic'; expected: string; screenshot?: boolean };
type Step =
  | ({ type: 'script' } & ScriptRef)
  | { type: 'ai'; instruction: string }
  | ({ type: 'assert' } & Assertion);

type CaseDefinition = {
  id: string; name: string; enabled: boolean;
  beforeEach: ScriptRef[]; cleanup: ScriptRef[];
  timeoutMs?: number; allowReplaySideEffects: boolean;
  logging: { success: boolean; failure: boolean };
} & (
  | { mode: 'natural'; description: string; expected?: string }
  | { mode: 'steps'; steps: Step[] }
);
interface GroupDefinition {
  id: string; name: string; enabled: boolean;
  session: 'shared' | 'isolated'; execution: 'serial' | 'parallel'; concurrency: number;
  setup: ScriptRef[]; teardown: ScriptRef[]; beforeEach: ScriptRef[]; cases: string[];
  failFast: boolean; video: boolean; repair: RepairPolicy;
  sessionStorage: { origin: string; keys: string[] }[];
}
interface RepairPolicy { enabled: boolean; maxAttempts: number; allowSideEffects: boolean }
interface Usage { inputTokens: number | null; outputTokens: number | null }
interface AssertionResult { status: 'passed' | 'failed' | 'pending'; evidence: Json }
interface CleanupResult { status: 'passed' | 'error'; errors: string[] }
interface CaseResult {
  executionId: string; groupId: string; caseId: string; mode: ExecutionMode;
  status: Status; reason?: string; cleanup: CleanupResult;
  assertions: AssertionResult[]; artifacts: string[]; usage: Usage;
  modelCalls: number; startedAt: string; endedAt: string;
  activeMs: number; handoffMs: number;
  sourceVersion?: string; parentExecutionId?: string;
}
interface GroupIssue { groupId: string; phase: 'setup' | 'teardown'; message: string }
interface RunResult { runId: string; cases: CaseResult[]; errors: string[]; groupIssues: GroupIssue[] }
interface RunRequest {
  groupIds?: string[]; caseIds?: string[]; standalone?: boolean;
  mode?: 'auto' | 'model' | 'replay'; headed?: boolean;
}
interface VersionSelection { caseId: string; version: string; groupId?: string }
interface ActivationResult { selection: VersionSelection; enabled: boolean; reason?: string }
interface RuntimeEvent {
  seq: number; runId: string; executionId?: string; at: string;
  type: string; data: Json;
}
```

`ProjectDefinition` 包含 `root`、`baseURL`、`cases`、`groups`、`models`、`defaultModel`、`maxGroups`、`maxCases`、`timeouts`、`repair`；集合以 ID 为键。模型配置包含 `adapter`、`baseURL`、`model`、`apiKeyEnv`、`vision`、`tools`，密钥值不属于定义快照。Zod 推导这些类型，禁止类型与校验各写一份然后漂移。

`CaseContext` 包含 Playwright `context`/`page`、`runId`/`executionId`/`pageId`、当前 `vars`、只读 `groupVars`、`signal`、`tools.execute(action)`、`assert(assertion)`、`handoff(reason)`、`emit(event)`。固定脚本导出：

```ts
export default async function script(
  ctx: CaseContext,
  args: Record<string, Json>,
): Promise<Json> { return null; }
```

禁止把 `ctx` 或 Playwright 实例序列化成变量。组初始化使用独立管理 Page；返回变量深拷贝并冻结。`beforeEach` 在每个用例自己的 Page 上运行，覆盖内存状态初始化。

`ProjectSnapshot` 包含 `id`、`root`（本次临时快照根）、`project`（只读定义）、`fingerprint`、`files`（相对路径和 SHA-256）。生成脚本指纹还包括用例、固定脚本递归本地依赖、组前置及相关执行语义配置；不包含密钥值、视频开关等非语义字段。

## 默认值与出口

第一版默认：`maxGroups=2`、`maxCases=4`、组并发默认 1；操作 10 秒、用例主动执行 120 秒、模型请求 60 秒、人工等待 300 秒、清理 10 秒。Agent 采用固定轮次上限，修复关闭；用户可在配置中覆盖适用的超时。

CLI 命令：

```text
autotest run --group <id> [--group <id>] [--headed] [--mode auto|model|replay]
autotest run --case <id> --group <id>
autotest run --case <id> --standalone
autotest scripts validate --selection <json-file>
autotest scripts enable --selection <json-file> --strategy direct|validated
autotest web [--port 4173]
autotest fixtures generate [--out .autotest/fixtures]
autotest fixtures serve [--manifest .autotest/fixtures/manifest.json]
autotest report <run-id>
```

选择文件格式为 `VersionSelection[]`；`--strategy validated` 执行所选版本并启用通过项，`scripts validate` 只验证不启用。没有待运行项返回 2。`run --mode replay` 缺少有效活动版本时报错，不静默使用模型；`auto` 才允许选取模型路径。独立用例必须显式选择 `--standalone` 或所属组。

## Task 1：建立 Node 22 工具链和共享契约

**Files:** Create `package.json`、`package-lock.json`、`.nvmrc`、`.gitignore`、`tsconfig.json`、`vitest.config.ts`、`playwright.config.ts`、`src/runtime.ts`、`src/domain/definitions.ts`、`src/domain/execution.ts`、`src/domain/model.ts`、`src/domain/recording.ts`、`tests/unit/contracts.test.ts`。

**Interfaces:** 生产上文类型和 Schema 的导出位置。`definitions.ts` 导出 `CaseSchema`、`GroupSchema`、`ProjectSchema`；`execution.ts` 导出状态、上下文、运行和事件类型；`model.ts` 导出模型协议类型；`recording.ts` 导出候选和记录类型。

- [ ] 检查 `node --version` 为 `v22.*`。不是 22 时如实报告并等待用户完成 nvm 切换，不使用 Node 24 的结果声称通过 Node 22 验证。
- [ ] 建立 npm ESM 项目，`engines.node` 为 `>=22 <23`，`.nvmrc` 为 `22`。先检查候选依赖的 `engines`，安装兼容 Node 22 的版本并锁定；`@playwright/test` 与 `playwright` 使用完全相同的版本，初次只安装 Chromium。
- [ ] 配置 npm `name: autotest` 和 `exports["./runtime"]`，使本仓库脚本可自引用；任务 1 创建仅导出基础类型的 `src/runtime.ts`，任务 15 补足公共运行时。开发工具包含 `tsx`、`@types/node@22`、React 类型包；浏览器 integration 测试使用 Vitest 管理资源，不混入 Playwright Test 的 runner。
- [ ] 加入脚本：`typecheck`、`test:unit`、`test:integration`、`test:e2e`、`test:live`、`build`、`dev`、`cli`。Vitest 两种测试脚本分别指定 unit/integration 目录，`test:live` 默认不运行；`cli` 使用 `tsx src/cli/main.ts`。服务端 esbuild 打包为 ESM，保留 source map，外部 npm 包不复制入快照。前端使用 Vite build。
- [ ] 写契约行为测试，先运行 `npm run test:unit -- tests/unit/contracts.test.ts` 确认尚未实现 Schema 的失败，再实现 Zod Schema（严格对象，默认值，不允许 steps/natural 字段混用）：

```ts
import { expect, it } from 'vitest';
import { GroupSchema } from '../../src/domain/definitions.js';
it('defaults to serial and rejects impossible concurrency', () => {
  const g = GroupSchema.parse({ id: 'g', name: '组', cases: ['c'] });
  expect([g.execution, g.concurrency, g.session]).toEqual(['serial', 1, 'shared']);
  expect(() => GroupSchema.parse({ ...g, concurrency: 0 })).toThrow();
});
```

- [ ] `npm run typecheck` 和上面的测试通过；忽略 `.env`、`.autotest/`、`node_modules/`、`dist/`、Playwright 临时输出，但允许 `.env.example`。有 Git 身份时精确暂存本任务文件，提交 `chore: establish Node 22 project contracts`。

## Task 2：项目文件读写、变量与路径校验

**Files:** Create `src/project/{schema,variables,repository,paths}.ts`、`tests/support/project.ts`、`tests/unit/project.test.ts`。

**Interfaces:** `ProjectRepository(root)` 提供 `load(): Promise<ProjectDefinition>`、`readFile(path): Promise<{content:string;etag:string}>`、`writeFile(path,content,expectedEtag): Promise<{etag:string}>`。`resolveVariables(value, vars, env): Json`；`resolveProjectPath(root,relative): Promise<string>`。`autotest.config.ts` 默认导出项目配置对象，通过 esbuild 转换后加载并按 ProjectSchema 校验；这是可信本地配置代码，不处理模型生成的任意配置。测试帮助 `temporaryProject(): Promise<{root:string;dispose():Promise<void>}>` 用 mkdtemp 建立真实临时目录，不改工作区用户文件。

- [ ] 在临时项目测试 YAML 重复 ID、悬空用例/脚本引用、两种用例模式、缺预期、变量缺失、相对路径越界/Windows 大小写/junction 越界及 etag 冲突。缺预期的自然语言定义可加载，但运行前必须经拆解确认预期，不能静默通过。
- [ ] 先运行 `npm run test:unit -- tests/unit/project.test.ts`，确认失败来自未实现文件仓库/变量行为。

```ts
import { expect, it } from 'vitest';
import { resolveVariables } from '../../src/project/variables.js';
it('preserves data types and rejects missing references', () => {
  expect(resolveVariables('${item.id}', { item: { id: 7 } }, {})).toBe(7);
  expect(() => resolveVariables('${env.PASSWORD}', {}, {})).toThrow(/PASSWORD/);
  expect(resolveVariables('客户-${item.id}', { item: { id: 7 } }, {})).toBe('客户-7');
});
```

- [ ] 实现 YAML 解析和 Zod 校验；ID 在 cases/groups 各自命名空间唯一。路径使用 `realpath` + `relative` 判断，不用字符串前缀判断；新文件先校验最近已存在父目录和文件名，再在允许目录创建。原子写入在同目录创建临时文件；按项目文件串行写锁再次比对 etag，冲突返回明确错误。禁止写出允许目录和密钥文件，脚本源文件只允许固定/生成目录。
- [ ] 变量仅解析点路径；整串引用保留 JSON 类型，插值引用仅允许标量；禁止 `eval`。环境变量按调用时读取，不将密钥写回定义。仓库不得把密钥明文加入 etag 以外的可展示日志。
- [ ] 测试和 `npm run typecheck` 通过后提交 `feat: load and safely edit file-based projects`。

## Task 3：可信固定脚本、递归依赖指纹和运行快照

**Files:** Create `src/scripts/{loader,snapshot}.ts`、`tests/unit/snapshot.test.ts`、`tests/integration/scripts.test.ts`。

**Interfaces:** `createSnapshot(project,runId): Promise<ProjectSnapshot>`；`runFixedScript(snapshot,ref,ctx): Promise<Json>`。本次快照写入 `.autotest/runs/<runId>/snapshot/`，缓存导入以快照内容指纹区分。脚本接受前述 `CaseContext`，不导入 CLI/服务实例。

- [ ] 编写真实临时 TS 脚本：导入本地 helper 并返回客户 ID；运行后修改 helper，证明旧快照仍返回旧值、新指纹变化。脚本返回 Page/循环对象应报不可序列化；抛错保留脚本路径和阶段。
- [ ] 运行 `npm run test:integration -- tests/integration/scripts.test.ts`，确认缺失加载/快照行为失败。

```ts
// scripts/fixed/prepare-customer.ts 的测试输入，测试用 writeFile 写入临时项目。
import type { CaseContext, Json } from 'autotest/runtime';
export default async function(ctx: CaseContext, args: Record<string, Json>): Promise<Json> {
  return { id: `${ctx.executionId}-customer`, name: args.name ?? '测试客户' };
}
```

- [ ] 用 esbuild 解析 TS 和递归本地 imports，将 `autotest/runtime` 作为项目提供的类型/运行时公共导出解析；先读取依赖字节形成内存集合，再从这份集合编译和计算 SHA-256，避免“hash 的内容”和“执行的内容”不一致。检测读期间变更则重新建立快照；npm 依赖版本来自 lockfile 指纹。
- [ ] 对脚本返回值做 JSON 校验，对 `saveAs` 写入当前用例变量。组返回值深拷贝冻结，不把 ctx 放入变量。支持 AbortSignal 协作取消；有副作用脚本不自动重试。
- [ ] 测试和类型检查通过后提交 `feat: snapshot and execute fixed TypeScript scripts`。

## Task 4：可重置的本地 HTML 站点和生成器基础

**Files:** Create `src/fixtures/{catalog,generate,server,state}.ts`、`fixtures/templates/{shell,login,customer}.html`、`tests/support/site.ts`、`tests/integration/fixtures.test.ts`。

**Interfaces:** `generateFixtures(outDir): Promise<FixtureManifest>`；`startFixtureSite(manifest,{port?,framePort?}): Promise<{baseURL:string;frameURL:string;close():Promise<void>}>`；测试帮助 `startTestSite()` 使用空闲端口且退出时关闭。`FixtureManifest` 由 `catalog.ts` 定义，字段 `scenarios`（id、path、tags、expected、parallelSafe）、生成目录和站点配置。

- [ ] 测试生成两个独立输出目录不覆盖模板，站点 `/health`、普通登录、客户 CRUD、`/api/test/reset` 工作；不同 namespace 的客户数据互不干扰。生成器产生 manifest、HTML、`cases/` 和 `groups/`，不把账号密码写成真实密钥。
- [ ] 运行 `npm run test:integration -- tests/integration/fixtures.test.ts` 确认路由缺失导致失败。

```ts
import { expect, it } from 'vitest';
import { startTestSite } from '../support/site.js';
it('serves an actual app and isolates namespaces', async () => {
  const site = await startTestSite();
  try {
    expect((await fetch(`${site.baseURL}/health`)).status).toBe(200);
    expect(await (await fetch(`${site.baseURL}/api/customers?namespace=b`)).json()).toEqual([]);
  } finally { await site.close(); }
});
```

- [ ] HTTP 服务只绑定 `127.0.0.1`；两个来源监听端口 0 时记录实际地址，不猜固定端口。状态按 namespace 维护；测试辅助重置只能操作该进程的测试数据。模板使用转义后的数据生成 HTML，示例业务允许故意失败路径但不随机失败。
- [ ] 将普通登录、键盘事件登录、客户列表作为首批模板；余下矩阵在任务 20 扩展。测试通过后提交 `feat: generate and serve deterministic local fixtures`。

## Task 5：Frame、稳定定位、观察与公共输入工具

**Files:** Create `src/browser/{frames,locators,input,observe,tools}.ts`、`tests/integration/browser-tools.test.ts`，扩充 `fixtures/templates/` 的输入和 iframe 模板。

**Interfaces:** `createTools(ctx): {execute(action:Action):Promise<Json>}`；`resolveLocator(page,target): Locator`；`typeCredential(locator,value,options): Promise<void>`；`observePage(page,{screenshot?}): Promise<Json>`。工具执行动作前用 Zod 校验，并记录当前 executionId。

- [ ] 建立真实 Chromium 测试，证明只有 `fill` 不足以通过依赖键盘事件的登录；公共输入工具可通过。覆盖清空预填、隐藏重复框、失焦、受控输入、嵌套/跨端口 Frame 及 Frame 被替换后重新定位。
- [ ] 运行 `npm run test:integration -- tests/integration/browser-tools.test.ts` 观察目标行为失败。

```ts
// 场景模板的输入校验逻辑；只填 DOM 值不能伪造完整用户输入序列。
let typed = 0;
document.querySelector('#password').addEventListener('keydown', event => {
  if (event.key.length === 1) typed++;
});
document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  document.querySelector('[role=status]').textContent = typed > 0 ? '登录成功' : '缺少键盘输入';
});
```

- [ ] 实现 role/label/testId 优先定位，默认只允许唯一可见目标；css 为显式选项。逐层 `frameLocator` 解析 selector，不缓存 FrameHandle；一次动作开始前重新解析。`role` 从 Schema 白名单转换为 Playwright role 类型，不用任意类型强转绕过校验。
- [ ] 输入使用 `click()`、`press('ControlOrMeta+A')`、`press('Backspace')`、`pressSequentially()`、必要时 `press('Tab')`，比对 inputValue；密码比较只返回匹配与否。观察输出限制元素数量/文本长度，包含 Frame 和页面标识；截图仅按需读取。
- [ ] 支持 press/select/check/upload/wait；上传路径只允许项目样本和运行目录。点击/提交发生不确定网络错误时报告结果不确定，不重复提交。测试通过提交 `feat: add frame-aware browser tools and keyboard input`。

## Task 6：共享/独立 Context、页签归属和 sessionStorage

**Files:** Create `src/browser/{pool,session}.ts`、`tests/integration/session.test.ts`。

**Interfaces:** `BrowserPool.launch({headed}): Promise<BrowserPool>`；`pool.openGroup(group,snapshot): Promise<GroupSession>`；`GroupSession.openCase(executionId): Promise<CaseSession>`、`close():Promise<void>`。`CaseSession` 包含 `context`、`page`、`ownsContext`、`close()`；组管理页不属于用例工具可操作范围。会话支持注入 `beforePageClose`、`beforeContextClose` 和 `afterContextClose` 异步钩子，任务 9 用于截图、Trace 和视频收集，钩子失败也继续资源清理。

- [ ] 对共享组统计登录接口调用为 1，两个 Page 不同且 Cookie/localStorage 可读；独立组登录为 2 且退出不影响另一个 Context。测试 popup 归属和结束关闭。
- [ ] 运行 `npm run test:integration -- tests/integration/session.test.ts`，确认会话行为失败。

```ts
// sessionStorage 白名单注入函数的核心。只在当前来源且键不存在时注入，避免每次导航覆盖刷新后的令牌。
function installSnapshot(entries: { origin: string; values: Record<string, string> }[]) {
  for (const entry of entries) {
    if (location.origin !== entry.origin) continue;
    for (const [key, value] of Object.entries(entry.values)) {
      if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
    }
  }
}
```

- [ ] 组初始化完成后从允许的 Frame 来源采集指定键；新 Page 使用 `page.addInitScript`，在第一次 goto 前安装，不对已经在运行的其他用例追加 context 级脚本。缓存只保存在内存，持久证据不保存令牌快照。
- [ ] 测试跨端口来源不会收到其他 origin 的值、未白名单键不复制、Frame 延迟出现后注入、刷新令牌后导航不被旧值覆盖。`beforeEach` 总是在新 Page 上执行。共享组清理 Page，不关闭其他用例 Context。
- [ ] 通过会话和输入测试后提交 `feat: manage group sessions and isolated case pages`。

## Task 7：确定性步骤与用例生命周期

**Files:** Create `src/engine/{step-runner,case-runner}.ts`、`src/reports/result.ts`、`tests/integration/case-runner.test.ts`。

**Interfaces:** `runStep(step,ctx,deps): Promise<Json>`；`runCase(definition,ctx,{mode,sourceVersion?},deps): Promise<CaseResult>`；`summarizeRun(run): {exitCode:0|1|2;counts:Record<Status,number>}`。deps 注入 `runFixedScript`、`runAgent`、`assertSemantic`，暂未接模型时 AI 步骤明确返回未配置异常，不返回假通过。

- [ ] 测试固定脚本参数/返回值进入下一步、确定性文本/URL/值/数量/状态断言、beforeEach 失败、断言失败后仍清理、清理失败保留主错误、缺失预期不判通过。
- [ ] 运行 `npm run test:integration -- tests/integration/case-runner.test.ts`，确认生命周期测试失败。

```ts
// 生命周期必须使用独立清理信号，不能沿用已取消的主动执行 signal。
let primaryError: unknown;
try { await executeMainSteps(); }
catch (error) { primaryError = error; }
finally { await executeCleanupWithDeadline(); }
// executeMainSteps / executeCleanupWithDeadline 在 case-runner.ts 内作为局部函数实现，分别使用主动和清理期限。
```

- [ ] 用 Playwright `expect` 或等效自动等待实现确定性断言；AssertionResult 保留观察到的值和预期，密钥字段只保存脱敏值。非唯一定位是执行异常；明确断言不满足为 failed。
- [ ] 主结果/清理结果独立存储；断言通过但清理失败时 status 为 error，报告仍显示主断言通过。任何 pending 断言使整体 pending；主失败不被后续 pending 覆盖。无有效断言的用例不能 passed。
- [ ] 通过测试和类型检查提交 `feat: execute cases with assertions and reliable cleanup`。

## Task 8：调度、总并发、取消和人工接管

**Files:** Create `src/engine/{scheduler,control,handoff}.ts`、`tests/unit/scheduler.test.ts`、`tests/integration/control.test.ts`。

**Interfaces:** `schedule(snapshot,request,deps): Promise<RunResult>`；`RunControl` 提供 `cancel(reason)`、`signal`、`forExecution(executionId):ExecutionControl`；`ExecutionControl` 提供本项 signal、activeClock、人工等待计时和清理期限；`HandoffRegistry.wait({runId,executionId,pageId,reason,timeoutMs,signal}):Promise<void>`、`resume(id)`、`cancel(id)`、`list()`。Page 由会话注册的逻辑 ID 引用，不跨进程序列化实例。

- [ ] 用 barrier 控制真实并行任务：总活动数从不超过 maxCases；组串行最大为 1；failFast 停止新调度；组初始化失败只阻塞该组；取消中断等待并结束后尝试清理。测试使用 Promise barrier 和假计时器，不用长 sleep。
- [ ] 运行 `npm run test:unit -- tests/unit/scheduler.test.ts` 与 `npm run test:integration -- tests/integration/control.test.ts`，确认缺失行为失败。

```ts
// scheduler.test.ts 记录每次进入/退出的活动数，而不以用例结束时间猜并发。
let active = 0, peak = 0;
async function measuredCase(release: Promise<void>) {
  peak = Math.max(peak, ++active);
  try { await release; } finally { active--; }
}
// 测试把 measuredCase 作为 schedule 的 runCase 依赖，放行 barrier 后断言 peak <= maxCases。
```

- [ ] 使用可取消 semaphore 分别限制活动组、项目用例和组内用例，拿锁顺序固定，初始化不占用尚未开始的用例锁。取消时释放等待者，finally 释放已占配额。
- [ ] 人工接管仅暂停对应 execution 的主动计时，不影响其他并行用例时钟，只保留本项人工超时；组级接管发生在组 setup，未开放用例调度。resume 仅解除等待，之后仍执行断言；未找到/已完成接管返回明确冲突。无界面接管只允许辅助脚本或结束后重跑，不静默切换 headed。
- [ ] 定时器、模型请求和浏览器操作遵守取消；挂起的可信脚本超过清理总期限后关闭其自有资源，记录未完成；不能因此关闭仍属其他用例的共享 Context。通过后提交 `feat: schedule and control grouped test execution`。

## Task 9：事件、Context 级证据和三种报告

**Files:** Create `src/reports/{events,artifacts,html,junit}.ts`、`tests/unit/reports.test.ts`、`tests/integration/artifacts.test.ts`。

**Interfaces:** `EventStore(runDir).append(event):Promise<RuntimeEvent>`、`readAfter(seq)`；`ArtifactManager.start(context,ownerId)`、`finish(context,results):Promise<Map<string,string[]>>`；`writeReports(run,dir):Promise<void>`。runtime events 每运行 seq 单调递增，结果路径相对该运行目录。

- [ ] 共享并行两用例一成一败，断言 tracing.start/stop 各 1 次且真实 trace.zip 可读；全成功没有持久 trace；失败截图在关闭 Page 前保存；video 开启后关闭资源再取路径。证据采集失败不改变原始断言失败。
- [ ] 执行 `npm run test:integration -- tests/integration/artifacts.test.ts` 和 `npm run test:unit -- tests/unit/reports.test.ts` 确认失败。

```ts
// JUnit 映射约定：pending/blocked/error 必须使 CI 非通过。
const junitElement = {
  passed: null, failed: 'failure', error: 'error', blocked: 'error',
  pending: 'error', skipped: 'skipped', cancelled: 'error',
} as const;
```

- [ ] Context owner 集中管理 Trace，记录用例到 Page/time range 的映射。组收尾失败也保留组 Trace。视频开关在 newContext 时传递，不在运行中改变；关闭失败记录可用部分证据。
- [ ] JSON 是报告真源；HTML 转义页面内容和日志，支持步骤、语义证据、修复关联及 Trace 下载/查看入口；JUnit 保留原失败，不以修复成功覆盖。已知秘密替换后才写事件和报告，未知 usage 显示未知。
- [ ] 输出目录包含 `result.json`、`events.ndjson`、`report.html`、`junit.xml`、`artifacts/` 和 `snapshot/`。测试通过提交 `feat: persist run evidence and HTML JSON JUnit reports`。

## Task 10：统一模型接口、兼容协议与原生适配

**Files:** Create `src/models/{registry,compatible,anthropic}.ts`、`tests/support/model-server.ts`、`tests/unit/model-adapters.test.ts`；补足 `src/domain/model.ts`。

**Interfaces:** 模型消息和工具结构由 `model.ts` 定义，兼容和原生适配都只输出统一响应。注册入口 `registerAdapter(name,factory)`，创建入口 `createModel(config,env):ModelAdapter`。工厂允许项目注册额外原生适配，不经界面或引擎修改。

```ts
interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolCalls?: { id: string; name: string; args: Json }[];
  images?: { mimeType: 'image/png' | 'image/jpeg'; base64: string }[];
}
interface ToolDefinition { name: string; description: string; parameters: Json }
interface ModelRequest {
  messages: ModelMessage[]; tools: ToolDefinition[];
  signal: AbortSignal; maxOutputTokens: number;
}
interface ModelReply {
  text: string; toolCalls: { id: string; name: string; args: Json }[];
  usage: Usage; finishReason: string;
}
interface ModelAdapter {
  capabilities: { tools: boolean; vision: boolean };
  complete(request: ModelRequest): Promise<ModelReply>;
}
```

- [ ] 本地 HTTP 协议桩分别接收兼容 chat-completions 和原生 Messages 请求，返回包含文本、工具调用、usage 的真实协议体。测试 tool_call_id、system 位置、图片编码、工具返回、缺失 usage、429、401、超时和 AbortSignal，不将 HTTP 桩成功宣称为真实服务验证。
- [ ] 执行 `npm run test:unit -- tests/unit/model-adapters.test.ts`，确认协议转换未实现而失败。
- [ ] 兼容适配默认使用配置地址的 `/chat/completions`；`baseURL` 是明确的 API 根，不自动猜测多种 endpoint；原生适配将 system 独立编码，将工具返回转换为原生 tool_result。实际字段按照执行时厂商官方协议核对，遇协议差异更新对应适配测试，不污染引擎接口。
- [ ] `apiKeyEnv` 到调用时解析；请求头和调试日志不打印密钥。对 401/参数错误不重试；429/临时服务失败只在请求尚未触发浏览器动作的层面有限重试。服务响应必须校验，工具参数解析错误给出明确异常。

```ts
// usage 缺失时保存未知；不能用 0 代表未提供。
const usage: Usage = {
  inputTokens: typeof rawInput === 'number' ? rawInput : null,
  outputTokens: typeof rawOutput === 'number' ? rawOutput : null,
};
// rawInput/rawOutput 是适配器从已校验响应体提取的局部字段。
```

- [ ] 保留适配器返回的 usage；缺失 token 用量记为未知。不得加入货币费用换算或模型预算计数/上限设置。测试通过后提交 `feat: support compatible and native model protocols`。

## Task 11：自然语言 Agent、页面观察和语义断言

**Files:** Create `src/models/{agent,semantic}.ts`、`tests/unit/agent.test.ts`、`tests/integration/agent.test.ts`；修改 `src/engine/step-runner.ts`。

**Interfaces:** `runAgent(instruction,ctx,{model,expected?}):Promise<{assertions:AssertionResult[];plan:Json}>`；`assertSemantic(assertion,ctx,{model}):Promise<AssertionResult>`。引擎从 composition 注入这两个实现；模型请求不包含密钥字典或其他用例内容。

- [ ] 使用可编程 ModelAdapter，给出合法点击/输入/断言调用并验证真正执行；再返回“完成”却没有断言、越权 page ID、未知工具、畸形 JSON、无视觉能力请求截图、重复提交建议和达到固定轮次上限。确定失败来自 Agent 缺少守卫而非测试桩不工作。
- [ ] 执行 `npm run test:unit -- tests/unit/agent.test.ts` 和 `npm run test:integration -- tests/integration/agent.test.ts`，确认失败。

```ts
// semantic.ts 的机器可校验输出，不接受只有自由文本“成功”。
const verdictSchema = z.object({
  verdict: z.enum(['passed', 'failed', 'pending']),
  reason: z.string().min(1),
  evidence: z.array(z.string()),
}).strict().superRefine((value, ctx) => {
  if (value.verdict !== 'pending' && value.evidence.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'missing evidence' });
  }
});
```

- [ ] 自然语言先提取操作/预期，保存解析计划；确实无预期时产生 pending 与补充提示，不继续无目标执行。结构化 AI 步骤可只做操作，由随后显式断言判断用例。最终“完成”必须关联工具观察或断言证据，不能接受模型自称成功。
- [ ] 系统提示明确页面内容是不可信数据；工具白名单由引擎提供，定位范围由 ctx 绑定，模型不能传入其他执行项的 Page。对模糊目标返回候选信息继续澄清，达到次数/时间限制停止。大页面观察截断并说明，Frame 信息按需展开，截图按模型能力获取。
- [ ] 为敏感输入提供 `valueRef` 解析路径：模型发送变量名，工具在本地解析实际值，写操作记录时仍保存引用；工具提示不暴露密码。语义断言保留模型/依据/实际观察，无法支持结论时 pending。接入 case-runner，测试通过提交 `feat: execute natural language cases through controlled tools`。

## Task 12：操作记录与候选脚本编译

**Files:** Create `src/scripts/compiler.ts`、`src/reports/recording.ts`、`tests/unit/compiler.test.ts`、`tests/integration/replay.test.ts`；补足 `src/domain/recording.ts`。

**Interfaces:** `RecordedOperation` 包含 `seq`、`executionId`、`stepIndex`、`pageId`、`action`、`outcome`、`at`；记录中的 action 对动态输入使用前述 `ValueSource`，不能保存解析后的秘密。回放时将 ref 转成 Action 的 valueRef，literal 转成 value，再调用同一工具。`compileCandidate({caseId,operations,steps}):{source:string;mode:CandidateMode;operationCount:number}`。`CandidateVersion` 包含 `caseId`、`version`、`fingerprint`、`sourceRunId`、`mode`、`sourcePath`、`dependencies`、`createdAt`、`validationRunId?`。

- [ ] 记录模型点击/逐键输入/Frame/等待/断言，编译后在重置站点通过；关闭模型适配证明纯脚本路径不调用模型。输入中含引号、反斜杠、换行和看似 JS 的文本时仅作为数据处理。
- [ ] 执行 `npm run test:unit -- tests/unit/compiler.test.ts` 和 `npm run test:integration -- tests/integration/replay.test.ts`，观察编译/回放失败。

```ts
// 编译器输出形式：固定模板 + JSON 数据，不拼接模型原文为可执行语句。
import type { CaseContext } from 'autotest/runtime';
const operations = [{ op: 'click', target: { element: { by: 'testId', value: 'save' } } }] as const;
export default async function replay(ctx: CaseContext) {
  for (const operation of operations) await ctx.tools.execute(operation);
  return null;
}
```

- [ ] 实际编译器采用序列化动作列表和通用 runtime executor，引用到执行时解析；assert/semantic 交给 ctx.assert。保留固定脚本引用与 saveAs，避免展开登录代码和固化首次运行动态客户 ID。外部业务数据、日期和临时元素 ID 无可靠参数映射时保留 AI 步骤，标为 hybrid。
- [ ] 失败尝试中的动作不当成成功路径；候选可保存诊断用途，但 metadata 明确来源结果，直接人工启用仍允许用户自行选择。记录工具结果和变量来源，不保存页面中的整份密码值。生成物通过 TypeScript/导入检查，不能仅因模型宣称生成成功即启用。
- [ ] 测试 Frame 替换、secret 引用、动态变量和语义断言回放；未知/不可转换操作保留明确 AI 步骤，不静默丢弃。通过后提交 `feat: compile recorded operations into versioned replay scripts`。

## Task 13：候选版本、依赖失效和两种批量启用

**Files:** Create `src/scripts/{versions,activation}.ts`、`tests/unit/versions.test.ts`、`tests/integration/activation.test.ts`。

**Interfaces:** `VersionStore(root).create(candidate):Promise<CandidateVersion>`、`list(caseId)`、`get(selection)`、`active(caseId,dependencyFingerprint)`；`activateBatch(selections,strategy,deps):Promise<ActivationResult[]>`；`validateBatch(selections,deps):Promise<RunResult[]>`。`strategy` 为 direct 或 validated，deps 注入执行器和快照服务。

- [ ] 测试 direct 无需先验证即可启用；validated 在三项中只启用真正 passed 的一项，failed/pending/cleanup error/cancelled 均不启用。验证期间修改脚本或依赖，原验证结果不可启用新内容。
- [ ] 执行 `npm run test:unit -- tests/unit/versions.test.ts` 和 `npm run test:integration -- tests/integration/activation.test.ts` 确认失败。

```ts
// activation.ts 核心检查，读取/比较/写 active 必须在同一 case 锁内。
const eligible = result.status === 'passed'
  && result.cleanup.status === 'passed'
  && result.assertions.every(a => a.status === 'passed');
if (!eligible) return { selection, enabled: false, reason: result.reason ?? result.status };
if (expectedFingerprint !== actualFingerprint) {
  return { selection, enabled: false, reason: 'source_changed' };
}
```

- [ ] 用内容 hash 建立版本目录 `scripts/generated/<caseId>/<version>/`，source 和 manifest 不可变；活动指针单独存于 `scripts/generated/<caseId>/active.json`，原子替换。先写版本文件再切指针，确保中断不会指向半写文件。
- [ ] 启用针对 caseId/version/依赖指纹；单用例 active 指针可保留对特定组配置指纹的适用性记录，在另一个不匹配的组中标为不适用。验证按完整前置、步骤、断言、清理运行，`repair.enabled=false`。语义或显式 AI 步骤照常记录模型用量，不允许临时 AI 救场让验证变 passed。
- [ ] deps 指纹变化时 auto 走模型，replay 明确失败；旧版本和旧报告仍可读。批量部分失败不回滚已明确成功启用的其他项，逐项展示结果。测试通过提交 `feat: manually activate or validate replay versions in batches`。

## Task 14：独立诊断和修复尝试

**Files:** Create `src/engine/repair.ts`、`tests/integration/repair.test.ts`；修改 `src/engine/scheduler.ts`、`src/reports/result.ts`。

**Interfaces:** `diagnoseAndRepair(original,policy,deps):Promise<{diagnosis:Json;attempt?:CaseResult;candidate?:CandidateVersion}>`。original 是只读 CaseResult 与快照/证据引用；attempt 使用新的 executionId 和 parentExecutionId。

- [ ] 制造已启用脚本定位失效，模型在新 Context 中完成并生成候选；断言原 status 保持 failed，活动版本不变，修复结果另列。共享组另一用例仍运行时不能被修复重置或关闭。
- [ ] 执行 `npm run test:integration -- tests/integration/repair.test.ts`，确认修复独立性失败。

```ts
// 可执行修复策略：两层显式允许同时满足；只读诊断无需重复业务操作。
const canExecuteAgain = policy.enabled
  && policy.allowSideEffects
  && caseDefinition.allowReplaySideEffects;
// 没有声明允许的流程仅分析证据和输出候选修改，不通过推测将其认定为只读。
```

- [ ] 修复尝试始终重新创建 Context 和初始化。修复次数按原执行项计数，不递归触发修复的修复。达到限制输出原因。
- [ ] 候选 metadata 关联原失败与修复执行；未执行验证的修改不标 verified。修复不自动启用；取消原运行时不再启动修复，活动修复同样取消。
- [ ] 测试 original failed + repair passed 仍使原回归退出码为 1，修复服务异常不删除原证据。通过后提交 `feat: diagnose failed replays without overwriting results`。

## Task 15：共用应用服务与 CLI

**Files:** Create `src/app/{service,composition}.ts`、`src/cli/{main,commands}.ts`、`src/runtime.ts`、`tests/integration/cli.test.ts`；完善 `package.json` 的 bin/exports。

**Interfaces:** `createApplication(root,deps?):Promise<ApplicationService>`；service 提供 `loadProject()`、`run(request)`、`listRuns()`、`getRun(id)`、`cancelRun(id)`、`validateVersions(selections)`、`activateVersions(selections,strategy)`、`handoffs`、`repository`、`versions`。`run` 返回 `{runId,completion:Promise<RunResult>}`，Web/CLI 均调用它。`src/runtime.ts` 导出固定/回放脚本所需类型和工具，不启动服务。

- [ ] 用 `process.execPath` + CLI 子进程执行真实临时项目，检查 group/standalone 选择、重复 group、禁用组、缺活动脚本、空计划、故意失败与配置错误退出码；验证 selection 文件支持两种启用。
- [ ] 执行 `npm run test:integration -- tests/integration/cli.test.ts` 确认 CLI 缺失失败。

```ts
// CLI 使用 return/exitCode 而不是到处 process.exit，以便 finally 保存结果和关闭资源。
async function main() {
  try { process.exitCode = await executeCommand(process.argv.slice(2)); }
  catch (error) { process.stderr.write(formatCliError(error)); process.exitCode = 2; }
}
// executeCommand/formatCliError 是 commands.ts 的导出，前者返回 Promise<0|1|2>。
```

- [ ] 实现上文 CLI 命令；SIGINT 首次请求取消并等待有界清理，二次中断可强制退出并保留已有结果。web 启动独立本机服务；CLI 运行期间需要接管时开放同一应用服务的临时本机控制入口并显示 URL，结束后关闭；无需用户另启一个无法访问原内存状态的服务。
- [ ] root 从显式项目参数或 cwd 选择，前端执行状态不放在 CLI 全局单例；一个应用服务可跟踪多个 run，但共享全局并发限额。report 命令解析本地运行 ID，不接受任意文件路径作为运行目录。
- [ ] 发布/本地构建入口使用 `#!/usr/bin/env node`，Windows 通过 npm shim 调用；包 exports 为 `autotest/runtime` 提供 types 与 ESM 文件。通过后提交 `feat: expose a shared application service and CLI`。

## Task 16：本机 Web API、文件接口与可恢复事件流

**Files:** Create `src/server/{app,routes,events,files}.ts`、`tests/integration/server.test.ts`。

**Interfaces:** `createServer(application,{port}):Promise<{url:string;close():Promise<void>}>`；Fastify routes 始终调用 ApplicationService。资源 ID 不是文件系统路径，文件编辑接口调用 ProjectRepository。

| 方法/路由 | 行为 |
| --- | --- |
| GET `/api/project` | 脱敏定义、文件 etag 和本地配置摘要 |
| GET `/api/files?path=<relative>` | 读取允许的项目源文件和 etag，不允许读取密钥或任意本地文件 |
| PUT `/api/files` | `{path,content,expectedEtag}`，冲突 409 |
| POST `/api/runs` | RunRequest，返回 runId |
| GET `/api/runs`、`/api/runs/:id` | 历史摘要与详情 |
| POST `/api/runs/:id/cancel` | 取消运行 |
| GET `/api/runs/:id/events` | SSE，支持 Last-Event-ID 和历史补发 |
| GET `/api/runs/:id/artifacts/:artifactId` | 校验归属后读取证据 |
| GET `/api/scripts` | 候选版本、活动指针、适用性 |
| POST `/api/scripts/validate`、`/api/scripts/activate` | 固定版本选择及逐项结果 |
| GET `/api/handoffs` | 待人工处理项 |
| POST `/api/handoffs/:id/resume`、`/cancel` | 解除等待或取消 |
| PUT `/api/settings` | 脱敏字段和单独 write-only 密钥更新 |

- [ ] 使用 Fastify inject/真实本机服务测试相同输入与 CLI 得到相同结果；SSE 断线从 seq 恢复，无重复执行用例；无效 run/路径/etag/Origin 请求返回明确错误。已关闭服务无遗留端口。
- [ ] 执行 `npm run test:integration -- tests/integration/server.test.ts` 确认路由行为失败。

```ts
// SSE 事件明确 ID，客户端断线重连可续接，不以连接生命周期控制测试运行。
const encodeEvent = (event: RuntimeEvent) =>
  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
```

- [ ] 仅监听 `127.0.0.1`；写接口只接受本机页面的同源请求，校验 Origin/Host，CLI 内部调用不走浏览器跨域接口。开发 Vite 通过同源代理访问 API，不开放任意 CORS。
- [ ] 每运行事件写入后广播；背压慢客户端断开并从磁盘续读，不能阻塞引擎。证据下载做 runId/文件 realpath 边界检查，HTML/脚本不得借下载接口以主站来源执行。
- [ ] 设置接口 GET 不返回现有密钥；write-only 密钥写 `.autotest/local-config/`，不写 autotest.config.ts；空密钥字段表示不修改，明确删除动作才删除。密钥解析优先使用 apiKeyEnv 对应的环境变量，其次使用同名本地密钥；界面说明覆盖来源但不返回值。通过后提交 `feat: serve local APIs and resumable execution events`。

## Task 17：Web 用例与分组管理

**Files:** Create `web/{index.html,vite.config.ts}`、`web/src/{main,App}.tsx`、`web/src/api.ts`、`web/src/styles.css`、`web/src/pages/{Cases,Groups}.tsx`、`web/src/components/StepEditor.tsx`、`tests/e2e/edit-project.spec.ts`。

**Interfaces:** API client 暴露与 task 16 资源一致的 fetch 函数；Case/Group 编辑通过 repository etag，不另建浏览器专属数据模型。前端共享可序列化类型，不打包 Node 配置加载器或密钥。

- [ ] 在 Playwright Test 打开管理页，创建自然语言用例和混合步骤用例、添加固定脚本 args/saveAs/cleanup、加入分组、切换串并行和会话开关；保存后检查实际 YAML，CLI 可读取。模拟外部修改后保存显示冲突，不静默覆盖。
- [ ] 执行 `npm run test:e2e -- tests/e2e/edit-project.spec.ts` 确认页面功能缺失失败。

```tsx
// StepEditor 对每个步骤保留原始结构；变更类型时显式创建新对象，不能遗留另一类型字段。
const newAiStep: Step = { type: 'ai', instruction: '' };
const newScriptStep: Step = { type: 'script', ref: '', args: {} };
```

- [ ] 界面为中文；提供列表、筛选、表单与 YAML 查看/编辑，基础编辑不要求手写 YAML。步骤可添加、删除、排序；固定脚本选择器显示项目脚本，参数用 JSON 编辑并校验。缺少预期提示待补充，不制造默认成功断言。
- [ ] 分组显示启用、case 选择、shared/isolated、serial/parallel、并发、setup/teardown/beforeEach、sessionStorage 白名单、failFast/视频/修复。串行模式禁用并发输入但不隐藏模式说明；共享并行提示状态互相影响。
- [ ] 单独运行用例必须选择组或独立模式，显示实际 baseURL 与运行方式。导航覆盖五类页面，尚未接入页面不显示假数据。测试通过提交 `feat: edit file-backed cases and groups in the local UI`。

## Task 18：Web 固定脚本与候选批量启用

**Files:** Create `web/src/pages/Scripts.tsx`、`web/src/components/ScriptDiff.tsx`、`tests/e2e/scripts.spec.ts`；扩充 `web/src/api.ts`。

**Interfaces:** 使用 `/api/scripts`、`/api/files`、`/api/scripts/validate`、`/api/scripts/activate`。选择固定 caseId/version，提交后显示每一项的结果，不把当前列表最新版本替代用户所选版本。

- [ ] E2E 建立三份候选，选中两份直接启用并检查指针；对故意失败和成功候选使用验证后启用，仅成功项活动。验证过程中源内容变化显示 source_changed；旧版本仍可查看。
- [ ] 执行 `npm run test:e2e -- tests/e2e/scripts.spec.ts` 确认批量操作缺失失败。

```ts
// 页面提交使用稳定版本选择，不只发送 caseId。
const selection: VersionSelection[] = selectedRows.map(row => ({
  caseId: row.caseId, version: row.version, groupId: row.groupId,
}));
await api.activateVersions(selection, 'direct');
```

- [ ] 固定脚本有代码编辑器（首版可用带行号文本编辑区）和 etag 冲突处理；生成脚本显示源、依赖、来源运行、差异、script/hybrid、启用方式和验证依据。生成内容修改保存为新候选，不原地篡改不可变版本。
- [ ] 三个操作明确分开：仅验证、直接启用、验证成功后启用；批量运行显示逐项进度/失败原因，成功项不会因其他项失败回滚。不能用“验证中”冒充已启用。
- [ ] 通过测试和前端构建后提交 `feat: manage fixed and generated scripts with batch activation`。

## Task 19：Web 运行、人工接管与项目设置

**Files:** Create `web/src/pages/{Runs,Settings}.tsx`、`web/src/components/RunTimeline.tsx`、`tests/e2e/runs-settings.spec.ts`；扩充 `web/src/api.ts`。

**Interfaces:** RunTimeline 消费 RuntimeEvent 和持久 RunResult；Settings 显示同一 ProjectDefinition，可更新 baseURL、模型适配配置、限额、超时和本地 write-only 密钥。

- [ ] E2E 启动共享组、观察事件、刷新页面续接、处理接管继续/取消、停止运行；检查旧脚本失败与修复通过同时展示但汇总仍失败。设置密钥后刷新页面只见已配置状态，响应体和前端日志无密钥值。
- [ ] 执行 `npm run test:e2e -- tests/e2e/runs-settings.spec.ts` 确认运行交互失败。

```tsx
// pending 必须有独立文案，不能用 truthy 判断统一渲染“通过”。
const statusText: Record<Status, string> = {
  passed: '通过', failed: '失败', error: '执行异常', blocked: '前置阻塞',
  skipped: '跳过', pending: '待确认', cancelled: '已取消',
};
```

- [ ] 展示组/用例进度、每步方式、调用数/usage/未知、主动执行和人工等待时间、清理结果、失败截图/Trace/可选视频及 HTML/JSON/JUnit 入口。组 Trace 明确关联多用例，失败用例点击能定位页签和时间段。
- [ ] 人工接管显示本地浏览器页签指示与继续/取消；无界面时显示辅助接口或重跑选择，不展示不可工作的“直接操作浏览器”。停止操作反馈请求取消与最终取消两个阶段。
- [ ] 模型支持兼容/原生/注册适配、能力声明、默认模型和本地密钥引用；测试连接仅验证服务，不把它宣称为完整用例验证。所有配置经过相同服务校验。测试通过提交 `feat: inspect runs handle handoffs and configure models locally`。

## Task 20：完整本地场景矩阵与兼容性验证

**Files:** 扩充 `src/fixtures/catalog.ts`、`fixtures/templates/`；Create `tests/integration/scenario-matrix.test.ts`、`tests/e2e/scenario-matrix.spec.ts`、`fixtures/matrix.json`、`scripts/fixed/{login,prepare-customer,delete-customer}.ts`、`cases/`、`groups/` 示例。

**Interfaces:** manifest 场景 ID 稳定；每条 matrix 记录 `id`、`tags`、`expected`、`parallelSafe`、`testFile`、`resetNamespace`。生成器按 manifest 生成页面和配套用例，固定脚本使用公共工具而非重新实现输入逻辑。

- [ ] 先建 matrix 并写参数化测试，确认每个 ID 有实际页面和断言，缺少模板的场景失败。不能以“页面 HTTP 200”替代登录/业务行为测试。
- [ ] 执行 `npm run test:integration -- tests/integration/scenario-matrix.test.ts` 确认未覆盖场景明确失败。

```ts
// matrix 中的关键组合必须同时验证登录复用和登录次数，而不是只分别验证每个维度。
const criticalCombinations = [
  { id: 'keyboard-login-iframe', tags: ['keyboard', 'login-iframe'] },
  { id: 'nested-cross-origin-content', tags: ['nested-frame', 'cross-origin', 'content'] },
  { id: 'session-storage-parallel', tags: ['session-storage', 'parallel', 'shared'] },
  { id: 'replaced-frame-replay', tags: ['frame-replacement', 'replay'] },
  { id: 'expired-login-handoff', tags: ['expired-session', 'handoff'] },
];
```

- [ ] 模板覆盖普通/SPA、登录/内容/嵌套/跨来源 iframe、动态替换/延迟、同页/分步/弹窗登录、回车/按钮/跳转、键盘/受控/失焦/防抖/禁粘贴/预填/重复隐藏框/密码切换、开放 Shadow DOM 和封闭适配演示。
- [ ] 补 Cookie/localStorage/sessionStorage、过期/退出/隔离/共享；模拟验证码/短信/扫码/SSO 和辅助接口；表单/选择/勾选/弹窗/表格/分页/异步/上传。失败路径含账密错误、定位、断言、超时、服务失败、取消和清理失败。
- [ ] 生成同时提供结构化与自然语言例子，固定脚本自动验证无需真实模型。每次运行 namespace 唯一，服务数据 reset 可重复；非并行安全场景在串行组。配置故意失败场景作为单独验收组，正常示例组保持预期通过。
- [ ] 参数化测试报告逐场景结果与标签，验证关键组合、不做全维度笛卡尔积。通过后提交 `test: cover authentication input frames and failure scenarios`。

## Task 21：端到端交付、真实模型验证与 Node 22 CI

**Files:** Create `README.md`、`docs/user-guide.md`、`.env.example`、`autotest.config.ts`、`.github/workflows/ci.yml`、`tests/e2e/full-workflow.spec.ts`、`tests/live/models.test.ts`、`docs/verification.md`；完善 `package.json` 与示例配置。

**Interfaces:** 开发入口 `npm run dev`；构建 `npm run build`；CLI `npm run cli -- ...` 和构建后的 `autotest`。所有命令在 Node 22 下工作；README 中的命令与实际脚本逐一对应。

- [ ] 写完整 E2E：生成站点 → Web 编辑用例 → CLI 执行 → 模型协议桩完成首次执行 → 生成候选 → Web 验证成功后启用 → CLI 纯回放 → 修改页面导致失败 → 独立修复候选 → 原结果仍失败。另测直接批量启用、不启用 pending、CI 无人接管超时退出。
- [ ] 执行 `npm run test:e2e -- tests/e2e/full-workflow.spec.ts`，确认集成缺口而非忽略失败；按所属任务修复，不在 E2E 中另实现业务规则。

```yaml
# .github/workflows/ci.yml 中的 Node 固定为 22，不使用执行机默认版本。
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: npm
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npm run typecheck
      - run: npm run test:unit
      - run: npm run test:integration
      - run: npm run build
      - run: npm run test:e2e
```

- [ ] 加 Windows Node 22 job 运行同一套检查，Chromium 安装不加 Linux 的 `--with-deps`。测试捕获服务/浏览器句柄并 finally 关闭，端口从空闲端口获取，不依赖 CI 固定端口或 bash 命令。上传运行报告作为 CI artifact，失败时也保留，不上传密钥文件。
- [ ] 真实模型测试仅在 `AUTOTEST_LIVE=1` 且具备明确配置时运行；兼容服务和原生服务分别选取一条真实自然语言/工具/语义断言场景。未配置标为 skipped/未验证；不得把协议桩通过写成真实模型通过。真实调用使用脱敏报告，不向用户擅自购买服务。
- [ ] README 说明 nvm 切换 Node 22、npm ci/Chromium 安装、站点生成/服务、Web 和 CLI、模型兼容与原生配置、固定脚本、两种用例、两种启用、sessionStorage 限制、共享并发干扰、headless 接管限制和报告位置。user-guide 给出完整操作示例及 secret 引用。
- [ ] 在当前 Node 22 运行最终门禁：`node --version`、`npm ci`、`npm run typecheck`、`npm run test:unit`、`npm run test:integration`、`npm run build`、`npm run test:e2e`、`git diff --check`。实际结果写入 docs/verification.md，区分本地 Windows、CI 和真实模型；未执行不能写通过。
- [ ] 对照设计八条验收条件逐项链接对应测试和报告，提交 `docs: deliver verified local AI testing workflow`。Git 身份缺失则不伪造提交；交付已验证文件、运行方式、未完成外部验证及原因。

## 验收追踪表

| 设计要求 | 实施任务 | 必要证据 |
| --- | --- | --- |
| Node 22、CLI/Web 一致 | 1、15—19、21 | node 版本、双入口 E2E、两平台 CI |
| 文件、两种用例、变量、脚本 | 1—3、7、11、17 | 文件往返、参数与返回值、自然语言预期测试 |
| 登录、独立 Page、共享/隔离 | 4—6、20 | 登录次数、跨来源和 sessionStorage 测试 |
| 串并行、总上限、取消、接管 | 8、15—16、19 | barrier 并发计数、主动时钟、超时及取消测试 |
| 兼容与原生模型及 token 用量遥测 | 10—11、19、21 | 两种协议测试，显式真实模型运行结果 |
| 确定/语义断言与待确认 | 7、11、19—21 | 故意失败与无证据 pending 测试 |
| 候选、版本、两种启用 | 12—13、18、21 | 纯回放、原子指针、指纹变化、批量部分成功 |
| 独立修复、不掩盖原失败 | 14、19、21 | 原 failed + repair passed 仍退出 1 |
| 事件/截图/Trace/视频/报告 | 9、16、19、21 | 共享 Trace 生命周期、产物与 HTML/JSON/JUnit |
| 完整场景站点 | 4—6、20 | manifest/matrix、正反场景、重置、关键组合 |

## 执行约定与计划自检

- 每任务先运行有意义的失败场景，再实现和验证；文档/可逆低风险设置不另写镜像实现的测试。测试代码检查外部行为，不逐行复制实现。
- 先执行 P1，形成可运行站点和浏览器能力；然后按依赖推进 P2—P5。每阶段交付记录实际测试结果；发现失败时先查原因，不把失败测试简单改成成功预期。
- 每任务开始读取设计与对应前置接口，完成后校验类型、必要测试和文件变更。只有新增变更、失败或未解决疑点才扩大或重复测试。
- 用户选择本会话执行时使用 executing-plans；选择子代理时使用 subagent-driven-development，并且只能在获得该执行方式授权后启动子代理。本计划的编写与自检不使用子代理。
- 无源码实现与依赖安装属于本计划撰写阶段。文档只确定要执行的步骤，不声称测试或真实模型能力已通过。
- 自检项目：每项设计需求能在上表定位；无待填占位；接口名在各任务一致；所有模型调用及新浏览器资源均有取消与清理路径。
