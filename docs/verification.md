# 验证记录

记录日期：2026-11-14。环境为 Windows、Node.js `v22.23.5`、npm `10.9.9`。

## 本机检查

| 检查 | 结果 |
| --- | --- |
| `npm ci` | 通过；安装 100 个包，npm audit 报告 0 个漏洞 |
| `npm run typecheck` | 通过 |
| `npm run test:unit` | 通过；10 个文件，96 个测试 |
| `npm run test:integration` | 通过；15 个文件，129 个测试 |
| `npm run build` | 通过；TypeScript 服务与 Vite Web 产物均构建成功 |
| `npm run smoke:production` | 通过；打包后使用 `--omit=dev` 安装，验证 runtime 导入、CLI help 和 matrix fixture 生成/加载 |
| `npm run test:e2e` | 通过；13 个 Playwright 测试，包含桌面/移动布局、Cases/Groups、Scripts、Runs/Settings、场景矩阵与完整 Web-to-CLI 工作流 |
| `git diff --check` | 通过；Git 仅提示现有 LF 文件在 Windows 工作区会规范为 CRLF |
| `npm run test:live` | 按设计未启用；输出提示需显式设置 `AUTOTEST_LIVE=1` |

完整工作流在真实临时项目中通过 Web 表单保存用例，CLI 调用兼容协议桩并生成候选，Web 验证后启用，CLI 不调用模型完成纯回放；页面变化后原回归失败，独立修复通过并生成新候选，活动指针保持不变。另验证无人接管时 handoff 超时以失败退出。

## 场景与界面

- `tests/integration/scenario-matrix.test.ts` 覆盖 18 个声明场景、实际浏览器断言与五个关键组合；固定脚本执行不需要模型。
- `tests/e2e/scenario-matrix.spec.ts` 的 3 个浏览器场景通过。
- 桌面和窄屏移动视口检查通过，截图为 `test-results/workspace-desktop.png` 与 `test-results/workspace-mobile.png`。

## 尚未执行

- `.github/workflows/ci.yml` 的 Linux/Windows GitHub Actions job 尚未远程运行；本次本机结果来自 Windows Node 22。
- 没有运行真实兼容或 Anthropic 模型调用。本次模型流程使用协议桩，不应视为真实服务兼容性验证。
- 没有 staging 新增文档，也没有创建 Git commit；工作区原有 staged 内容保留。

## 验收对应

- Node 22、CLI/Web 与发布包运行：`tests/integration/cli.test.ts`、`tests/e2e/full-workflow.spec.ts`、`scripts/production-install-smoke.mjs`。
- 文件和项目编辑、etag 冲突、配置来源保留：`tests/e2e/edit-project.spec.ts`、`tests/e2e/runs-settings.spec.ts`、`tests/integration/server.test.ts`。
- 浏览器、登录、frame、storage、场景矩阵：`tests/integration/browser-tools.test.ts`、`tests/integration/session.test.ts`、`tests/integration/scenario-matrix.test.ts`、`tests/e2e/scenario-matrix.spec.ts`。
- 候选、固定版本、验证启用和回放：`tests/integration/activation.test.ts`、`tests/integration/replay.test.ts`、`tests/e2e/scripts.spec.ts`、`tests/e2e/full-workflow.spec.ts`。
- 独立修复和原回归结果：`tests/integration/repair.test.ts`、`tests/e2e/runs-settings.spec.ts`、`tests/e2e/full-workflow.spec.ts`。
- API、事件恢复、人工接管、密钥写入：`tests/integration/server.test.ts`、`tests/integration/control.test.ts`、`tests/e2e/runs-settings.spec.ts`。
