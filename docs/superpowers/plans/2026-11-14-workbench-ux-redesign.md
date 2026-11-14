# AutoTest 工作台交互重构实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Web 工作台重构为以“选择范围、配置、运行、检查结果”为核心的测试流程，并让用例、测试组、脚本审核和设置更易理解。

**Architecture:** 保持现有 React/Vite 页面和 API/领域契约。新增轻量共享工作台框架与运行配置组件，页面各自只负责其编辑/审查状态；通过 hash 路由把单用例快捷运行带入统一运行入口。样式使用 CSS token，窄屏采用列表/详情单视图。

**Tech Stack:** Node.js 22、TypeScript、React 19、Vite、Playwright Test、现有 YAML/项目 API。

**Spec:** `docs/superpowers/specs/2026-11-14-workbench-ux-design.md`

## Global Constraints

- Node.js 22；不升级或增加运行时依赖，除非现有能力无法满足明确交互。
- 不改变后端 API、项目 YAML/TypeScript schema、执行引擎或报告状态语义。
- 不回显、读取或写入 API 密钥；保持现有本机秘密与项目文件安全规则。
- 仅保留本次新增变更为未暂存状态；不改动原有 staged 内容，不创建 Git commit。
- 不使用 GPT‑6 Luna 子任务模型。

---

### Task 1: 工作台框架与导航

**Files:**
- Modify: `web/src/App.tsx`
- Modify: `web/src/styles.css`
- Test: `tests/e2e/responsive-ui.spec.ts`

**Interfaces:**
- `App` 将默认页面设为运行流程，并保持 `#runs/<runId>` 深链接兼容。
- 一级导航为运行测试、用例库、测试组、脚本与版本、项目设置。

- [ ] **Step 1: 写一个 E2E 断言，验证默认进入运行测试且五个区域有可访问名称。**
- [ ] **Step 2: 用本地 Playwright 直接运行该用例，确认当前默认用例页导致预期失败。**
- [ ] **Step 3: 实现工作台侧栏、顶栏项目目标信息、页面标题区和基础 CSS token。**
- [ ] **Step 4: 再运行该用例及 1440px/390px 无横向溢出断言。**

### Task 2: 统一运行创建与结果视图

**Files:**
- Modify: `web/src/pages/Runs.tsx`
- Modify: `web/src/pages/Cases.tsx`
- Test: `tests/e2e/runs-settings.spec.ts`
- Test: `tests/e2e/full-workflow.spec.ts`

**Interfaces:**
- `Runs` 接收 `selectedId?: string` 与 `initialCaseId?: string`；`#runs/new?caseId=<id>` 预选单个用例。
- `Cases` 快捷运行仅导航到统一创建流程，不维护第二份模式/浏览器配置。
- 创建运行仍调用现有 `api.start(RunRequest)`；详情页保留 SSE、取消和 handoff。

- [ ] **Step 1: 添加用例，验证可从组/用例选择范围、单用例预选和运行方式。**
- [ ] **Step 2: 运行新用例并确认当前运行页缺少“新建运行”流程而失败。**
- [ ] **Step 3: 实现范围选择、选中计数、统一运行配置与明确开始操作。**
- [ ] **Step 4: 将实时监控、运行历史和详情按视图层级整理，接入既有事件流。**
- [ ] **Step 5: 验证启动、取消、人工接管、完成结果和报告链接。**

### Task 3: 用例编辑与未保存保护

**Files:**
- Modify: `web/src/pages/Cases.tsx`
- Modify: `web/src/components/StepEditor.tsx`
- Modify: `web/src/components/Fields.tsx`
- Modify: `web/src/styles.css`
- Test: `tests/e2e/edit-project.spec.ts`

**Interfaces:**
- `Cases` 对 natural/steps 模式分别保留草稿，并在保存时仅提交当前 `CaseDefinition` 类型。
- 高级设置使用原生可访问折叠区；YAML 文本与当前草稿维持明确同步。
- 切换实体或离开页面时，对 dirty 状态提供保存、放弃、留在页面三种选择。

- [ ] **Step 1: 添加测试，先填自然语言字段、切换步骤模式再切回，断言原描述/预期仍在。**
- [ ] **Step 2: 添加未保存切换的 E2E，断言取消离开仍保留编辑值。**
- [ ] **Step 3: 验证上述用例在当前实现中失败。**
- [ ] **Step 4: 实现类型草稿保留、统一“添加步骤”入口、折叠高级项和 dirty guard。**
- [ ] **Step 5: 运行编辑、etag 冲突、YAML 和单用例进入运行流程测试。**

### Task 4: 测试组编辑器

**Files:**
- Modify: `web/src/pages/Groups.tsx`
- Modify: `web/src/styles.css`
- Test: `tests/e2e/edit-project.spec.ts`

- [ ] **Step 1: 添加窄屏测试，验证组列表与详情可切换、关键设置可见且无横向溢出。**
- [ ] **Step 2: 运行用例确认当前窄屏单页堆叠布局不满足返回列表行为。**
- [ ] **Step 3: 将成员选择、共享会话和并发设置分成易扫描区段，并给高级 setup/teardown 显示保存态。**
- [ ] **Step 4: 验证保存、etag 冲突/重载、组运行导航和手机布局。**

### Task 5: 脚本候选审查与项目设置

**Files:**
- Modify: `web/src/pages/Scripts.tsx`
- Modify: `web/src/pages/Settings.tsx`
- Modify: `web/src/components/ScriptDiff.tsx`
- Modify: `web/src/styles.css`
- Test: `tests/e2e/scripts.spec.ts`
- Test: `tests/e2e/settings-model-routes.spec.ts`

- [ ] **Step 1: 添加候选审查断言，验证选择版本后能在启用前看到差异、验证结果和作用范围。**
- [ ] **Step 2: 将模型连接/目标地址与高级执行限制分区，并保持密钥仅显示配置状态。**
- [ ] **Step 3: 用 E2E 确认验证成功后启用和直接启用两种策略都调用既有 API 且结果可见。**
- [ ] **Step 4: 验证脚本编辑保存、模型路由、YAML/TS 配置来源和窄屏适配。**

### Task 6: 跨页面验收与视觉复核

**Files:**
- Test: `tests/e2e/responsive-ui.spec.ts`
- Test: `tests/e2e/full-workflow.spec.ts`
- Verify: `web/src/styles.css`, all modified `web/src` pages

- [ ] **Step 1: 扩展响应式验收至用例、运行、脚本和设置视图，检查 `scrollWidth <= innerWidth`。**
- [ ] **Step 2: 跑完整创建用例、配置组、启动/检查运行、审查候选、设置保存流程。**
- [ ] **Step 3: 在真实桌面和 390px 视口截图复核标题、长标签、字段、操作按钮、状态与焦点是否重叠或裁切。**
- [ ] **Step 4: 运行 typecheck、unit、integration、build 和全量 E2E，检查新增 diff 的空白与暂存状态。**

---
