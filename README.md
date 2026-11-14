# autoTest

本机运行的 Node.js 22 + Playwright 自动化测试工作台。自然语言用例与固定 TypeScript 步骤使用同一执行引擎；候选脚本经过人工直接启用或验证成功后启用。

```powershell
nvm install 22
nvm use 22
node --version
npm ci
npx playwright install chromium
npm run build
```

生成场景站点并启动服务：

```powershell
npm run cli -- fixtures generate
npm run cli -- fixtures serve --port 4174
```

完整启动工作台和本地场景站点：

```powershell
npm start
```

命令会先构建工作台，再启动 `http://127.0.0.1:4173` 和 `http://127.0.0.1:4174`。场景清单缺失时会生成到 `.autotest/fixtures/`，已有场景清单会直接复用。按 `Ctrl+C` 可同时停止两个服务。

场景站点使用 `http://127.0.0.1:4174`，与生成脚本的默认目标一致。场景默认生成到 `.autotest/fixtures/`，其中包含独立项目定义；通过 `--root .autotest/fixtures` 运行它。若更换端口，需同时更新生成项目配置与步骤参数中的 `baseURL`；程序接口也可用 `generateFixtures(out, {includeMatrix:true, baseURL})` 指定目标。

```powershell
npm run cli -- web --root .autotest/fixtures
npm run cli -- run --root .autotest/fixtures --group matrix-normal
npm run cli -- run --root .autotest/fixtures --case input-behaviors --standalone --headed
```

Web 默认地址为 `http://127.0.0.1:4173`。开发界面使用 `npm run dev`；API 由 `npm run cli -- web` 启动。构建后 CLI 入口为 `node dist/cli/main.js`。

默认模型为 SiliconFlow `deepseek-ai/DeepSeek-V4.1-Flash`，API 根为 `https://api.siliconflow.cn/v1`。调用时读取项目根 `key.json` 的 `apiKey`，也可设置模型的 `apiKeyEnv` 或在设置页保存本地密钥。密钥优先级为环境变量、本地设置、SiliconFlow 根目录文件后备。密钥文件不进入 Git、快照、报告或页面回包。无需模型的固定步骤和回放无需配置密钥。

详细示例见 [使用指南](docs/user-guide.md)，实际验证状态见 [验证记录](docs/verification.md)。

```powershell
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npm run test:e2e
```

真实服务测试独立开启：设置 `AUTOTEST_LIVE=1` 后运行 `npm run test:live`。协议模拟测试不代表真实模型能力已验证。
