# 使用指南

## 项目文件

`autotest.config.ts` 默认导出配置，或使用 `autotest.yaml`。用例在 `cases/`，分组在 `groups/`，固定脚本在 `scripts/fixed/`，不可变候选版本在 `scripts/generated/`。

```yaml
baseURL: http://127.0.0.1:5000
cases: [cases/*.yaml]
groups: [groups/*.yaml]
maxGroups: 2 # Maximum groups executing concurrently while keeping browser resource use manageable.
maxCases: 4 # Maximum cases executing concurrently across groups to provide useful parallelism.
timeouts:
  operation: 60000 # Maximum wait for a browser action or navigation, allowing slow pages to settle.
  case: 600000 # Maximum wall-clock time for one case, allowing configured agent turns and cleanup.
  model: 180000 # Maximum time for each model request, accommodating slower hosted models.
  assertion: 30000 # Maximum wait for deterministic page assertions on slower applications.
  handoff: 600000 # Maximum wait for a human to complete a manual handoff.
  cleanup: 60000 # Maximum time reserved for case and group cleanup, including remote teardown.
execution:
  agent:
    maxTurns: 60 # Maximum model decision turns for each natural-language or AI step.
    maxOutputTokens: 4096 # Maximum response length for each Agent decision, allowing complete tool plans and arguments.
  model:
    assertionOutputTokens: 1200 # Maximum response length for semantic assertion reasoning and evidence.
    diagnosisOutputTokens: 1600 # Maximum response length for repair diagnosis and failure analysis.
    retryAttempts: 10 # Total transient failure attempts, including the first request.
    retryInitialDelayMs: 250 # Initial retry delay; later retries use exponential backoff.
  observation:
    maxElements: 500 # Maximum page controls included in each model observation before truncation.
    maxFrames: 100 # Maximum page frames included in each model observation before truncation.
```

结构化用例可以混合固定脚本、AI 步骤与确定性/语义断言。固定脚本返回 JSON，通过 `saveAs` 在后续步骤引用。

```yaml
id: customer
name: 新建客户
mode: steps
logging:
  success: false
  failure: true
beforeEach:
  - ref: scripts/fixed/login.ts
steps:
  - type: script
    ref: scripts/fixed/prepare-customer.ts
    args: {name: 测试客户}
    saveAs: customer
  - type: ai
    instruction: 打开客户列表，查找刚创建的测试客户。
  - type: assert
    kind: text
    text: 测试客户
    state: visible
cleanup:
  - ref: scripts/fixed/delete-customer.ts
```

自然语言用例使用 `mode: natural`、`description` 和 `expected`；缺少预期时结果为待确认，不能自动通过。用例日志开关成功默认关闭、失败默认开启；摘要显示步骤、目的、结果，失败附原因及修复建议，摘要不会改变测试结论。

## 固定脚本与变量

```typescript
import type { CaseContext, Json } from 'autotest/runtime';

export default async function (ctx: CaseContext, args: Record<string, Json>) {
  await ctx.tools.execute({ op: 'navigate', url: String(args.url) });
  return { id: `${ctx.executionId}-customer` };
}
```

模型操作和固定脚本共用受控工具。敏感输入使用 `{op:'type', target, valueRef:'password', secret:true}`，在可信脚本中将秘密放入当前 `ctx.vars`；生成脚本保存引用，不固化值。配置中变量支持 `${customer.id}` 与 `${env.PASSWORD}`，不执行表达式。固定 TypeScript 是可信本地代码，不能把未知脚本当成安全沙箱执行。

## 分组与登录复用

`session: shared` 为组内用例共享 BrowserContext，但每案例有独立 Page；组 `setup` 执行一次。`isolated` 为案例创建独立 Context。使用组 `beforeEach` 初始化每页内存状态。Cookie/localStorage 共享以浏览器规则为准；sessionStorage 仅同步显式的 `origin` 与 `keys` 白名单，不假定完整内存状态可复制。

`execution` 默认 `serial`；选择 `parallel` 后设置 `concurrency`。共享登录和并行会互相影响服务端状态，数据应使用唯一命名空间。`maxGroups`、`maxCases` 是项目并发限制。视频按组显式开启；失败保留截图与 Context Trace，组 Trace 可关联多个用例。

## 候选脚本

模型执行会产生候选版本，候选不会自动成为活动脚本。界面提供仅验证、直接启用、验证成功后启用三个操作。CLI 使用固定版本的选择文件：

```json
[{"caseId":"customer","groupId":"smoke","version":"完整64位版本hash"}]
```

```powershell
npm run cli -- scripts validate --selection selected.json
npm run cli -- scripts enable --selection selected.json --strategy direct
npm run cli -- scripts enable --selection selected.json --strategy validated
npm run cli -- run --group smoke --mode replay
```

验证运行禁用修复；失败、待确认、取消、清理失败或依赖改变均不能作为验证成功依据。`auto` 在活动版本不适用时使用模型；`replay` 会明确失败。修改生成内容保存为新候选，旧版本仍可查看。

## 诊断、取消与报告

独立修复结果与原回归结果分开。原用例失败，即使修复通过，原回归仍返回非零退出码。执行修复需项目/组策略启用、允许副作用，并由用例 `allowReplaySideEffects` 再次明确允许；否则只诊断证据。修复使用新 Context，候选不会自动启用。

首个 Ctrl+C 请求取消并等待清理，第二次中断可以强制退出。人工接管在运行页继续或取消；headless 模式无法直接操作可见浏览器，需辅助接口或 `--headed` 重跑。无人响应会超时，不能默认为成功。

报告在 `.autotest/runs/<runId>/`：`result.json`、`report.html`、`junit.xml`、`events.ndjson`、`artifacts/` 和快照。CLI `report <runId>` 返回报告位置。退出码 `0` 表示全部通过，`1` 表示存在未通过结果，`2` 表示配置/启动错误或空执行计划。

## 模型

兼容协议使用 `adapter: compatible` 和 API 根；原生 Anthropic 使用 `adapter: anthropic`。配置声明 `tools`、`vision` 能力；不支持视觉时不能承担截图断言。适配器可通过 `registerAdapter` 扩展。只记录服务返回 token usage；未知值保留 `null`，不换算金额、不设置模型请求/动作/token 预算。固定 Agent 轮次、请求/案例超时和有限传输重试仍保留。

本地密钥存储于 `.autotest/local-config/`，设置页只显示配置状态。空密钥输入表示保留，删除使用明确删除操作；项目定义、快照与报告不包含秘密值。

## 数据驱动用例与脚本版本

用例的 `inputs` 支持 `string`、`number`、`boolean`、`object` 和 `array`。数组可用 `items` 指定元素类型。运行覆盖值优先于参数集，参数集优先于默认值。完整引用 `${inputs.records}` 会保留数组类型。

```yaml
inputProfiles:
  qa:
    file: data/qa.json
    values:
      account: qa_user
    secrets:
      password: { local: qa_password }
```

在「项目设置 → 本地用例密钥」保存别名 `qa_password` 对应的值，也可写成 `{ env: AUTOTEST_QA_PASSWORD }`。用例声明 `password: { type: string, required: true, secret: true }`。自然语言步骤通过 `inputs.password` 引用凭据，浏览器输入操作用 `valueRef: 'inputs.password'`。固定脚本通过 `args` 接收普通参数，可用 `ctx.tools.execute` 的 `valueRef` 输入密钥。

```yaml
inputs:
  records: { type: array, items: object, required: true }
steps:
  - type: foreach
    items: ${inputs.records}
    as: record
    key: id
    onError: continue
    steps:
      - type: case
        ref: check-record
        args:
          recordId: ${record.id}
```

子用例声明自己的 `recordId` 输入。每次调用复用父用例页签，执行子用例自己的前置、主体、断言和清理。`onError` 默认为 `stop`。使用 `allowEmpty: true` 可允许零次迭代。若每行数据都需要独立登录，可在「运行测试 → 独立用例」选择按数据行执行，或使用 CLI 的 `--rows`。该文件的格式为 `{"用例ID":[{"account":"qa_user"}]}`。CLI 用 `--profile qa` 选择参数集，用 `--inputs` 传入形如 `{"用例ID":{"account":"qa_user"}}` 的覆盖文件。

在「脚本与版本」选择用例、执行范围和参数集。先检查密钥缺项，再选择「仅验证」或「验证成功后启用」。旧版本若保留了敏感输入的定位器，可通过「更多操作 → 从原始录制迁移」生成新候选。缺少定位器时，可在源码中补齐并保存为新候选，或重新录制。
