# 按能力路由模型设计

日期：2026-11-14

状态：设计已获用户确认，等待用户审阅本文档；尚未开始实现。

## 1. 目标与范围

允许项目为文本请求和视觉请求分别选择模型，同时复用已有模型配置档案。当前 `DeepSeek-V4.1-Flash` 已通过 SiliconFlow 兼容接口的真实截图测试；项目默认让文本和视觉能力都使用该模型，并声明其支持视觉。

本次只增加文本和视觉两种路由。工具调用不是独立路由维度：含工具调用的请求由当前文本或视觉路由所选模型处理，该模型必须支持工具调用。模型供应商配置仍通过已有适配器、模型档案和本地密钥机制管理。

## 2. 配置格式

`models` 继续作为按 ID 命名、可复用的模型配置档案。新增可选的 `modelRoutes` 映射，字段 `text` 和 `vision` 分别引用档案 ID：

```ts
models: {
  siliconflow: {
    adapter: 'compatible',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V4.1-Flash',
    vision: true,
    tools: true,
  },
},
modelRoutes: {
  text: 'siliconflow',
  vision: 'siliconflow',
},
defaultModel: 'siliconflow',
```

文本和视觉路由可以引用同一个档案，也可以引用不同档案。一个档案可被多个能力复用，因此使用同一 API 密钥的场景不需要复制密钥配置。能力档案中的 `vision` 和 `tools` 仍用于声明所选模型具备的能力，不再承担模型选择职责。

`modelRoutes` 是可选字段以兼容旧项目。缺少 `text` 路由时依次回退到 `defaultModel` 和现有首个模型档案；缺少 `vision` 路由时回退到文本路由。显式指定但不存在的档案 ID 必须在项目校验阶段报错。仓库的 `autotest.config.ts` 会显式配置两条路由，并把默认 SiliconFlow 档案的 `vision` 设为 `true`。

## 3. 模型请求路由

执行层对外继续提供一个 `ModelAdapter`。路由适配器按每次请求所需的输入选择底层档案：请求消息包含图片时选择 `modelRoutes.vision`；否则选择 `modelRoutes.text`。因此模型请求观察网页并要求截图后，包含截图的后续请求会交给视觉模型。纯文本语义判断和失败诊断继续交给文本模型。

底层模型实例按档案 ID 延迟创建并缓存，密钥继续通过 `ApplicationService.resolveModelKey` 按档案 ID 读取。路由适配器对上层报告路由可用能力：视觉能力取决于视觉路由档案及其 `vision` 声明；工具调用在纯文本请求中检查文本档案，在带图片且含工具的请求中检查视觉档案。请求依赖某项能力而目标档案未声明该能力时，应在网络调用前以可诊断错误拒绝，不自动改走语义上不匹配的路由。

## 4. 设置界面与项目校验

模型配置区保留现有档案 JSON/YAML 编辑方式，并增加文本模型和视觉模型两个选择器。选项来自已配置的 `models` 档案；保存时通过项目 Schema 校验引用有效。密钥状态和保存仍以档案 ID 为单位。TypeScript 配置继续使用现有源码编辑流程。

项目 Schema 为 `modelRoutes` 增加严格结构校验；项目引用校验负责确认路由 ID 存在。旧的 `defaultModel` 校验及模型档案格式保持兼容。新项目默认配置以及服务端缺省模型使用同一个 SiliconFlow DeepSeek 档案同时服务文本和视觉，并将 `vision` 声明设为 `true`。

## 5. 失败处理

- 显式路由引用不存在的模型档案时，配置保存或项目加载失败，并指出能力名称和无效 ID。
- 图片请求没有可用视觉路由，或视觉档案未声明 `vision: true` 时，在请求模型前报出清晰的视觉能力配置错误。
- 请求包含工具而目标档案未声明 `tools: true` 时，在请求模型前说明需为对应路由配置支持工具的模型。
- 上游提供商拒绝图片格式或图片请求时保留适配器的 HTTP/协议错误，不将其误报为页面断言失败。
- 模型 API 密钥不进入项目配置、路由映射、运行快照、事件或报告。

## 6. 验证与验收

1. Schema 测试接受文本和视觉路由指向同一个模型档案，也接受指向不同档案；对不存在的路由 ID 返回明确校验错误。
2. 路由单元测试验证无图片请求走文本档案、含图片请求走视觉档案，并验证按路由声明拒绝不支持视觉或工具的请求。
3. 向后兼容测试验证未配置 `modelRoutes` 的旧项目仍按 `defaultModel` 执行。
4. 设置页测试验证两个路由选择器按档案 ID 保存，且密钥状态仍按档案显示。
5. 构建、类型检查和现有单元/集成测试通过。
6. 默认配置中 `text` 与 `vision` 均指向 `siliconflow`，模型名为 `deepseek-ai/DeepSeek-V4.1-Flash`，并声明 `vision: true`、`tools: true`。

## 7. 实现边界

预计改动范围：`src/domain/definitions.ts`、`src/project/schema.ts`、`src/app/composition.ts`、`src/app/service.ts`、`autotest.config.ts`、`web/src/pages/Settings.tsx`、配置与模型路由测试。除路由适配器和设置选择器所需内容外，不重构模型适配器协议，不增加新的供应商或密钥存储格式。
