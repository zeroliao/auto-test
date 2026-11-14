// c365d06e90cf06f3ca07f72105020ad42da00db4
import { test, expect } from './support.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ProjectRepository } from './support.js';
test('starts a scoped run from the unified test flow', async ({
  page,
  uiURL,
  projectRoot
}) => {
  await mkdir(join(projectRoot, 'cases'), {
    recursive: true
  });
  await mkdir(join(projectRoot, 'groups'), {
    recursive: true
  });
  await writeFile(join(projectRoot, 'cases/customer.yaml'), 'id: customer\nname: 创建客户\nmode: natural\ndescription: 创建客户\nexpected: 客户出现在列表\n');
  await writeFile(join(projectRoot, 'cases/orders.yaml'), 'id: orders\nname: 查看订单\nmode: natural\ndescription: 查看订单\nexpected: 订单列表显示\n');
  await writeFile(join(projectRoot, 'groups/regression.yaml'), 'id: regression\nname: 客户回归\ncases: [customer, orders]\n');
  await writeFile(join(projectRoot, 'autotest.yaml'), 'baseURL: http://127.0.0.1:9999\nmodels:\n  local:\n    adapter: compatible\n    baseURL: http://127.0.0.1:9998/v1\n    model: local\ncases: [cases/*.yaml]\ngroups: [groups/*.yaml]\n');
  let submitted;
  const run = {
    runId: 'flow-run',
    cases: [],
    errors: [],
    groupIssues: []
  };
  await page.route('**/api/runs', async route => {
    if (route.request().method() === 'POST') {
      submitted = route.request().postDataJSON();
      await route.fulfill({
        json: {
          runId: 'flow-run'
        }
      });
      return;
    }
    await route.fulfill({
      json: []
    });
  });
  await page.route('**/api/runs/flow-run', route => route.fulfill({
    json: run
  }));
  await page.route('**/api/runs/flow-run/events?*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: ''
  }));
  await page.route('**/api/handoffs', route => route.fulfill({
    json: {
      handoffs: []
    }
  }));
  await page.goto(uiURL);
  await expect(page.getByRole('heading', {
    name: '运行测试'
  })).toBeVisible();
  await page.getByLabel('选择测试组 客户回归').check();
  await page.getByLabel('选择用例 查看订单').uncheck();
  await page.getByRole('button', {
    name: '仅回放',
    exact: true
  }).click();
  await page.getByLabel('显示浏览器').check();
  await page.getByRole('button', {
    name: '开始运行',
    exact: true
  }).click();
  await expect.poll(() => submitted).toMatchObject({
    groupIds: ['regression'],
    caseIds: ['customer'],
    mode: 'replay',
    headed: true
  });
});
test('preselects a standalone case from its quick-run route', async ({
  page,
  uiURL,
  projectRoot
}) => {
  await mkdir(join(projectRoot, 'cases'), {
    recursive: true
  });
  await writeFile(join(projectRoot, 'cases/customer.yaml'), 'id: customer\nname: 创建客户\nmode: natural\ndescription: 创建客户\nexpected: 客户出现在列表\n');
  let submitted;
  await page.route('**/api/runs', async route => {
    if (route.request().method() === 'POST') {
      submitted = route.request().postDataJSON();
      await route.fulfill({
        json: {
          runId: 'standalone-run'
        }
      });
      return;
    }
    await route.fulfill({
      json: []
    });
  });
  await page.route('**/api/handoffs', route => route.fulfill({
    json: {
      handoffs: []
    }
  }));
  await page.route('**/api/runs/standalone-run', route => route.fulfill({
    json: {
      runId: 'standalone-run',
      cases: [],
      errors: [],
      groupIssues: []
    }
  }));
  await page.route('**/api/runs/standalone-run/events?*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: ''
  }));
  await page.goto(`${uiURL}#runs/new?caseId=customer`);
  await expect(page.getByRole('heading', {
    name: '运行测试'
  })).toBeVisible();
  await expect(page.getByLabel('选择独立用例 创建客户')).toBeChecked();
  await page.getByRole('button', {
    name: '开始运行',
    exact: true
  }).click();
  await expect.poll(() => submitted).toMatchObject({
    caseIds: ['customer'],
    standalone: true,
    mode: 'auto',
    headed: false
  });
});
test('opens a completed run from the history view', async ({
  page,
  uiURL
}) => {
  const run = {
    runId: 'history-run',
    cases: [],
    errors: [],
    groupIssues: []
  };
  await page.route('**/api/runs', route => route.fulfill({
    json: [{
      runId: 'history-run',
      status: 'completed',
      result: run
    }]
  }));
  await page.route('**/api/runs/history-run', route => route.fulfill({
    json: run
  }));
  await page.route('**/api/runs/history-run/events?*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: ''
  }));
  await page.route('**/api/handoffs', route => route.fulfill({
    json: {
      handoffs: []
    }
  }));
  await page.goto(`${uiURL}#runs/history`);
  await expect(page.getByRole('heading', {
    name: '运行记录'
  })).toBeVisible();
  await page.getByRole('button', {
    name: /history-run/
  }).click();
  await expect(page.getByRole('link', {
    name: 'HTML 报告'
  })).toHaveAttribute('href', '/api/runs/history-run/reports/html');
});
test('keeps regression failure separate from repair, resumes handoffs, and restores the run after refresh', async ({
  page,
  uiURL
}) => {
  const failed = {
    executionId: 'original',
    groupId: 'g',
    caseId: 'c',
    mode: 'replay',
    status: 'failed',
    reason: '旧定位失效',
    cleanup: {
      status: 'passed',
      errors: []
    },
    assertions: [{
      status: 'failed',
      evidence: '按钮未找到'
    }],
    artifacts: ['artifacts/failure.png'],
    usage: {
      inputTokens: null,
      outputTokens: null
    },
    modelCalls: 0,
    startedAt: '2026-11-14T00:00:00Z',
    endedAt: '2026-11-14T00:00:01Z',
    activeMs: 1000,
    handoffMs: 0,
    executionSummary: [{
      seq: 1,
      purpose: '点击保存',
      result: 'failed',
      reason: '旧定位失效',
      fixSuggestion: '检查按钮名称'
    }]
  };
  const run = {
    runId: 'run-ui',
    cases: [failed],
    repairs: [{
      originalExecutionId: 'original',
      groupId: 'g',
      caseId: 'c',
      diagnosis: '按钮名称变化',
      attempt: {
        ...failed,
        executionId: 'repair',
        parentExecutionId: 'original',
        mode: 'model',
        status: 'passed',
        artifacts: []
      }
    }],
    errors: [],
    groupIssues: []
  };
  let handoffWaiting = true;
  await page.route('**/api/runs', route => route.fulfill({
    json: [{
      runId: 'run-ui',
      status: 'completed',
      result: run
    }]
  }));
  await page.route('**/api/runs/run-ui', route => route.fulfill({
    json: run
  }));
  await page.route('**/api/runs/run-ui/events?*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'id: 1\nevent: run.completed\ndata: {"seq":1,"runId":"run-ui","at":"2026-11-14T00:00:01Z","type":"run.completed","data":null}\n\nid: 2\nevent: candidate.unavailable\ndata: {"seq":2,"runId":"run-ui","at":"2026-11-14T00:00:02Z","type":"candidate.unavailable","data":{"reason":"Compilation unavailable"}}\n\n'
  }));
  await page.route('**/api/handoffs', route => route.fulfill({
    json: {
      handoffs: handoffWaiting ? [{
        id: 'handoff-1',
        runId: 'run-ui',
        executionId: 'original',
        pageId: 'page-local',
        reason: '完成辅助认证',
        status: 'waiting',
        timeoutMs: 300000,
        createdAt: '2026-11-14T00:00:00Z'
      }] : []
    }
  }));
  await page.route('**/api/handoffs/handoff-1/resume', route => {
    handoffWaiting = false;
    return route.fulfill({
      json: {
        resumed: true
      }
    });
  });
  await page.goto(`${uiURL}#runs/run-ui`);
  await expect(page.getByText('原始回归：失败', {
    exact: true
  })).toBeVisible();
  await expect(page.getByText('候选版本不可用', {
    exact: true
  })).toBeVisible();
  await expect(page.getByText('独立修复尝试', {
    exact: true
  })).toBeVisible();
  await expect(page.getByText('旧定位失效', {
    exact: true
  }).first()).toBeVisible();
  await expect(page.getByText('page-local', {
    exact: false
  })).toBeVisible();
  await page.getByRole('button', {
    name: '继续执行'
  }).click();
  await expect(page.getByRole('status')).toContainText('已请求继续');
  await page.reload();
  await expect(page.getByText('原始回归：失败', {
    exact: true
  })).toBeVisible();
  await expect(page.getByRole('link', {
    name: 'HTML 报告'
  })).toHaveAttribute('href', '/api/runs/run-ui/reports/html');
  await expect(page.getByRole('link', {
    name: 'artifacts/failure.png'
  })).toHaveAttribute('href', '/api/runs/run-ui/artifacts/failure');
});
test('saves settings while preserving file-backed entity ownership', async ({
  page,
  uiURL,
  projectRoot
}) => {
  var _await$ProjectReposit;
  await mkdir(join(projectRoot, 'cases'), {
    recursive: true
  });
  await mkdir(join(projectRoot, 'groups'), {
    recursive: true
  });
  await writeFile(join(projectRoot, 'cases/one.yaml'), 'id: one\nname: Original\nmode: natural\ndescription: Inspect\nexpected: Visible\n');
  await writeFile(join(projectRoot, 'groups/suite.yaml'), 'id: suite\nname: Suite\ncases: [one]\n');
  const configPath = join(projectRoot, 'autotest.yaml');
  await writeFile(configPath, `${await readFile(configPath, 'utf8')}cases: [cases/*.yaml]\ngroups: [groups/*.yaml]\n`);
  await page.goto(`${uiURL}#settings`);
  await page.getByRole('button', {
    name: '重新载入'
  }).click();
  await expect(page.getByLabel('目标地址')).toHaveValue('http://127.0.0.1:9999');
  await page.getByLabel('目标地址').fill('http://127.0.0.1:9876');
  await page.getByRole('button', {
    name: 'YAML 查看与编辑'
  }).click();
  await expect(page.getByLabel('项目配置 YAML')).toHaveValue(/cases:/);
  await page.getByRole('button', {
    name: '保存项目设置',
    exact: true
  }).click();
  await expect(page.getByRole('status')).toContainText('项目设置已保存');
  expect(parse(await readFile(configPath, 'utf8'))).toMatchObject({
    baseURL: 'http://127.0.0.1:9876',
    cases: ['cases/*.yaml'],
    groups: ['groups/*.yaml']
  });
  await writeFile(join(projectRoot, 'cases/one.yaml'), 'id: one\nname: External change\nmode: natural\ndescription: Inspect\nexpected: Visible\n');
  expect((_await$ProjectReposit = (await new ProjectRepository(projectRoot).load()).cases.one) === null || _await$ProjectReposit === void 0 ? void 0 : _await$ProjectReposit.name).toBe('External change');
});
test('edits the authoritative TypeScript config without creating ignored YAML settings', async ({
  page,
  uiURL,
  projectRoot
}) => {
  const configPath = join(projectRoot, 'autotest.config.ts');
  await writeFile(configPath, "export default { baseURL: 'http://127.0.0.1:1234' };\n");
  await page.goto(`${uiURL}#settings`);
  await expect(page.getByText('TypeScript 配置使用源码编辑，保存会更新当前配置文件。')).toBeVisible();
  await page.getByLabel('项目配置源代码').fill("export default { baseURL: 'http://127.0.0.1:5678' };\n");
  await page.getByRole('button', {
    name: '保存项目设置',
    exact: true
  }).click();
  await expect(page.getByRole('status')).toContainText('项目设置已保存');
  expect((await new ProjectRepository(projectRoot).load()).baseURL).toBe('http://127.0.0.1:5678');
  expect(await readFile(configPath, 'utf8')).toContain('5678');
  expect(await readFile(join(projectRoot, 'autotest.yaml'), 'utf8')).not.toContain('5678');
});
test('writes local model keys without returning them to the UI or keeping the input after save', async ({
  page,
  uiURL
}) => {
  await page.goto(`${uiURL}#settings`);
  const responses = [];
  page.on('response', response => {
    if (response.url().includes('/api/')) void response.text().then(body => responses.push(body)).catch(() => {});
  });
  await page.getByLabel('密钥所属模型').selectOption('local');
  await page.getByLabel('新 API 密钥').fill('test-only-ui-value');
  await page.getByRole('button', {
    name: '保存密钥',
    exact: true
  }).click();
  await expect(page.getByRole('status')).toContainText('密钥已更新');
  await expect(page.getByLabel('新 API 密钥')).toHaveValue('');
  await page.reload();
  await page.getByLabel('密钥所属模型').selectOption('local');
  await expect(page.getByText('已配置', {
    exact: true
  })).toBeVisible();
  await expect(page.getByLabel('新 API 密钥')).toHaveValue('');
  expect(responses.join('\n')).not.toContain('test-only-ui-value');
});
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJ0ZXN0IiwiZXhwZWN0IiwibWtkaXIiLCJyZWFkRmlsZSIsIndyaXRlRmlsZSIsImpvaW4iLCJwYXJzZSIsIlByb2plY3RSZXBvc2l0b3J5IiwicGFnZSIsInVpVVJMIiwicHJvamVjdFJvb3QiLCJyZWN1cnNpdmUiLCJzdWJtaXR0ZWQiLCJydW4iLCJydW5JZCIsImNhc2VzIiwiZXJyb3JzIiwiZ3JvdXBJc3N1ZXMiLCJyb3V0ZSIsInJlcXVlc3QiLCJtZXRob2QiLCJwb3N0RGF0YUpTT04iLCJmdWxmaWxsIiwianNvbiIsImNvbnRlbnRUeXBlIiwiYm9keSIsImhhbmRvZmZzIiwiZ290byIsImdldEJ5Um9sZSIsIm5hbWUiLCJ0b0JlVmlzaWJsZSIsImdldEJ5TGFiZWwiLCJjaGVjayIsInVuY2hlY2siLCJleGFjdCIsImNsaWNrIiwicG9sbCIsInRvTWF0Y2hPYmplY3QiLCJncm91cElkcyIsImNhc2VJZHMiLCJtb2RlIiwiaGVhZGVkIiwidG9CZUNoZWNrZWQiLCJzdGFuZGFsb25lIiwic3RhdHVzIiwicmVzdWx0IiwidG9IYXZlQXR0cmlidXRlIiwiZmFpbGVkIiwiZXhlY3V0aW9uSWQiLCJncm91cElkIiwiY2FzZUlkIiwicmVhc29uIiwiY2xlYW51cCIsImFzc2VydGlvbnMiLCJldmlkZW5jZSIsImFydGlmYWN0cyIsInVzYWdlIiwiaW5wdXRUb2tlbnMiLCJvdXRwdXRUb2tlbnMiLCJtb2RlbENhbGxzIiwic3RhcnRlZEF0IiwiZW5kZWRBdCIsImFjdGl2ZU1zIiwiaGFuZG9mZk1zIiwiZXhlY3V0aW9uU3VtbWFyeSIsInNlcSIsInB1cnBvc2UiLCJmaXhTdWdnZXN0aW9uIiwicmVwYWlycyIsIm9yaWdpbmFsRXhlY3V0aW9uSWQiLCJkaWFnbm9zaXMiLCJhdHRlbXB0IiwicGFyZW50RXhlY3V0aW9uSWQiLCJoYW5kb2ZmV2FpdGluZyIsImlkIiwicGFnZUlkIiwidGltZW91dE1zIiwiY3JlYXRlZEF0IiwicmVzdW1lZCIsImdldEJ5VGV4dCIsImZpcnN0IiwidG9Db250YWluVGV4dCIsInJlbG9hZCIsIl9hd2FpdCRQcm9qZWN0UmVwb3NpdCIsImNvbmZpZ1BhdGgiLCJ0b0hhdmVWYWx1ZSIsImZpbGwiLCJiYXNlVVJMIiwiZ3JvdXBzIiwibG9hZCIsIm9uZSIsInRvQmUiLCJ0b0NvbnRhaW4iLCJub3QiLCJyZXNwb25zZXMiLCJvbiIsInJlc3BvbnNlIiwidXJsIiwiaW5jbHVkZXMiLCJ0ZXh0IiwidGhlbiIsInB1c2giLCJjYXRjaCIsInNlbGVjdE9wdGlvbiJdLCJzb3VyY2VzIjpbInJ1bnMtc2V0dGluZ3Muc3BlYy50cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyB0ZXN0LCBleHBlY3QgfSBmcm9tICcuL3N1cHBvcnQuanMnO1xuaW1wb3J0IHR5cGUgeyBDYXNlUmVzdWx0IH0gZnJvbSAnLi4vLi4vc3JjL2RvbWFpbi9leGVjdXRpb24uanMnO1xuaW1wb3J0IHsgbWtkaXIsIHJlYWRGaWxlLCB3cml0ZUZpbGUgfSBmcm9tICdub2RlOmZzL3Byb21pc2VzJztcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnO1xuaW1wb3J0IHsgcGFyc2UgfSBmcm9tICd5YW1sJztcbmltcG9ydCB7IFByb2plY3RSZXBvc2l0b3J5IH0gZnJvbSAnLi9zdXBwb3J0LmpzJztcblxudGVzdCgnc3RhcnRzIGEgc2NvcGVkIHJ1biBmcm9tIHRoZSB1bmlmaWVkIHRlc3QgZmxvdycsIGFzeW5jICh7IHBhZ2UsIHVpVVJMLCBwcm9qZWN0Um9vdCB9KSA9PiB7XG4gIGF3YWl0IG1rZGlyKGpvaW4ocHJvamVjdFJvb3QsICdjYXNlcycpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgYXdhaXQgbWtkaXIoam9pbihwcm9qZWN0Um9vdCwgJ2dyb3VwcycpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgYXdhaXQgd3JpdGVGaWxlKGpvaW4ocHJvamVjdFJvb3QsICdjYXNlcy9jdXN0b21lci55YW1sJyksICdpZDogY3VzdG9tZXJcXG5uYW1lOiDliJvlu7rlrqLmiLdcXG5tb2RlOiBuYXR1cmFsXFxuZGVzY3JpcHRpb246IOWIm+W7uuWuouaIt1xcbmV4cGVjdGVkOiDlrqLmiLflh7rnjrDlnKjliJfooahcXG4nKTtcbiAgYXdhaXQgd3JpdGVGaWxlKGpvaW4ocHJvamVjdFJvb3QsICdjYXNlcy9vcmRlcnMueWFtbCcpLCAnaWQ6IG9yZGVyc1xcbm5hbWU6IOafpeeci+iuouWNlVxcbm1vZGU6IG5hdHVyYWxcXG5kZXNjcmlwdGlvbjog5p+l55yL6K6i5Y2VXFxuZXhwZWN0ZWQ6IOiuouWNleWIl+ihqOaYvuekulxcbicpO1xuICBhd2FpdCB3cml0ZUZpbGUoam9pbihwcm9qZWN0Um9vdCwgJ2dyb3Vwcy9yZWdyZXNzaW9uLnlhbWwnKSwgJ2lkOiByZWdyZXNzaW9uXFxubmFtZTog5a6i5oi35Zue5b2SXFxuY2FzZXM6IFtjdXN0b21lciwgb3JkZXJzXVxcbicpO1xuICBhd2FpdCB3cml0ZUZpbGUoam9pbihwcm9qZWN0Um9vdCwgJ2F1dG90ZXN0LnlhbWwnKSwgJ2Jhc2VVUkw6IGh0dHA6Ly8xMjcuMC4wLjE6OTk5OVxcbm1vZGVsczpcXG4gIGxvY2FsOlxcbiAgICBhZGFwdGVyOiBjb21wYXRpYmxlXFxuICAgIGJhc2VVUkw6IGh0dHA6Ly8xMjcuMC4wLjE6OTk5OC92MVxcbiAgICBtb2RlbDogbG9jYWxcXG5jYXNlczogW2Nhc2VzLyoueWFtbF1cXG5ncm91cHM6IFtncm91cHMvKi55YW1sXVxcbicpO1xuXG4gIGxldCBzdWJtaXR0ZWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5kZWZpbmVkO1xuICBjb25zdCBydW4gPSB7IHJ1bklkOiAnZmxvdy1ydW4nLCBjYXNlczogW10sIGVycm9yczogW10sIGdyb3VwSXNzdWVzOiBbXSB9O1xuICBhd2FpdCBwYWdlLnJvdXRlKCcqKi9hcGkvcnVucycsIGFzeW5jIChyb3V0ZSkgPT4ge1xuICAgIGlmIChyb3V0ZS5yZXF1ZXN0KCkubWV0aG9kKCkgPT09ICdQT1NUJykge1xuICAgICAgc3VibWl0dGVkID0gcm91dGUucmVxdWVzdCgpLnBvc3REYXRhSlNPTigpIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xuICAgICAgYXdhaXQgcm91dGUuZnVsZmlsbCh7IGpzb246IHsgcnVuSWQ6ICdmbG93LXJ1bicgfSB9KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgYXdhaXQgcm91dGUuZnVsZmlsbCh7IGpzb246IFtdIH0pO1xuICB9KTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL3J1bnMvZmxvdy1ydW4nLCAocm91dGUpID0+IHJvdXRlLmZ1bGZpbGwoeyBqc29uOiBydW4gfSkpO1xuICBhd2FpdCBwYWdlLnJvdXRlKCcqKi9hcGkvcnVucy9mbG93LXJ1bi9ldmVudHM/KicsIChyb3V0ZSkgPT4gcm91dGUuZnVsZmlsbCh7IGNvbnRlbnRUeXBlOiAndGV4dC9ldmVudC1zdHJlYW0nLCBib2R5OiAnJyB9KSk7XG4gIGF3YWl0IHBhZ2Uucm91dGUoJyoqL2FwaS9oYW5kb2ZmcycsIChyb3V0ZSkgPT4gcm91dGUuZnVsZmlsbCh7IGpzb246IHsgaGFuZG9mZnM6IFtdIH0gfSkpO1xuXG4gIGF3YWl0IHBhZ2UuZ290byh1aVVSTCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnaGVhZGluZycsIHsgbmFtZTogJ+i/kOihjOa1i+ivlScgfSkpLnRvQmVWaXNpYmxlKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlMYWJlbCgn6YCJ5oup5rWL6K+V57uEIOWuouaIt+WbnuW9kicpLmNoZWNrKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlMYWJlbCgn6YCJ5oup55So5L6LIOafpeeci+iuouWNlScpLnVuY2hlY2soKTtcbiAgYXdhaXQgcGFnZS5nZXRCeVJvbGUoJ2J1dHRvbicsIHsgbmFtZTogJ+S7heWbnuaUvicsIGV4YWN0OiB0cnVlIH0pLmNsaWNrKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlMYWJlbCgn5pi+56S65rWP6KeI5ZmoJykuY2hlY2soKTtcbiAgYXdhaXQgcGFnZS5nZXRCeVJvbGUoJ2J1dHRvbicsIHsgbmFtZTogJ+W8gOWni+i/kOihjCcsIGV4YWN0OiB0cnVlIH0pLmNsaWNrKCk7XG4gIGF3YWl0IGV4cGVjdC5wb2xsKCgpID0+IHN1Ym1pdHRlZCkudG9NYXRjaE9iamVjdCh7XG4gICAgZ3JvdXBJZHM6IFsncmVncmVzc2lvbiddLFxuICAgIGNhc2VJZHM6IFsnY3VzdG9tZXInXSxcbiAgICBtb2RlOiAncmVwbGF5JyxcbiAgICBoZWFkZWQ6IHRydWUsXG4gIH0pO1xufSk7XG5cbnRlc3QoJ3ByZXNlbGVjdHMgYSBzdGFuZGFsb25lIGNhc2UgZnJvbSBpdHMgcXVpY2stcnVuIHJvdXRlJywgYXN5bmMgKHsgcGFnZSwgdWlVUkwsIHByb2plY3RSb290IH0pID0+IHtcbiAgYXdhaXQgbWtkaXIoam9pbihwcm9qZWN0Um9vdCwgJ2Nhc2VzJyksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICBhd2FpdCB3cml0ZUZpbGUoam9pbihwcm9qZWN0Um9vdCwgJ2Nhc2VzL2N1c3RvbWVyLnlhbWwnKSwgJ2lkOiBjdXN0b21lclxcbm5hbWU6IOWIm+W7uuWuouaIt1xcbm1vZGU6IG5hdHVyYWxcXG5kZXNjcmlwdGlvbjog5Yib5bu65a6i5oi3XFxuZXhwZWN0ZWQ6IOWuouaIt+WHuueOsOWcqOWIl+ihqFxcbicpO1xuXG4gIGxldCBzdWJtaXR0ZWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5kZWZpbmVkO1xuICBhd2FpdCBwYWdlLnJvdXRlKCcqKi9hcGkvcnVucycsIGFzeW5jIChyb3V0ZSkgPT4ge1xuICAgIGlmIChyb3V0ZS5yZXF1ZXN0KCkubWV0aG9kKCkgPT09ICdQT1NUJykge1xuICAgICAgc3VibWl0dGVkID0gcm91dGUucmVxdWVzdCgpLnBvc3REYXRhSlNPTigpIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xuICAgICAgYXdhaXQgcm91dGUuZnVsZmlsbCh7IGpzb246IHsgcnVuSWQ6ICdzdGFuZGFsb25lLXJ1bicgfSB9KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgYXdhaXQgcm91dGUuZnVsZmlsbCh7IGpzb246IFtdIH0pO1xuICB9KTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL2hhbmRvZmZzJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsganNvbjogeyBoYW5kb2ZmczogW10gfSB9KSk7XG4gIGF3YWl0IHBhZ2Uucm91dGUoJyoqL2FwaS9ydW5zL3N0YW5kYWxvbmUtcnVuJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsganNvbjogeyBydW5JZDogJ3N0YW5kYWxvbmUtcnVuJywgY2FzZXM6IFtdLCBlcnJvcnM6IFtdLCBncm91cElzc3VlczogW10gfSB9KSk7XG4gIGF3YWl0IHBhZ2Uucm91dGUoJyoqL2FwaS9ydW5zL3N0YW5kYWxvbmUtcnVuL2V2ZW50cz8qJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsgY29udGVudFR5cGU6ICd0ZXh0L2V2ZW50LXN0cmVhbScsIGJvZHk6ICcnIH0pKTtcblxuICBhd2FpdCBwYWdlLmdvdG8oYCR7dWlVUkx9I3J1bnMvbmV3P2Nhc2VJZD1jdXN0b21lcmApO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVJvbGUoJ2hlYWRpbmcnLCB7IG5hbWU6ICfov5DooYzmtYvor5UnIH0pKS50b0JlVmlzaWJsZSgpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeUxhYmVsKCfpgInmi6nni6znq4vnlKjkvosg5Yib5bu65a6i5oi3JykpLnRvQmVDaGVja2VkKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlSb2xlKCdidXR0b24nLCB7IG5hbWU6ICflvIDlp4vov5DooYwnLCBleGFjdDogdHJ1ZSB9KS5jbGljaygpO1xuICBhd2FpdCBleHBlY3QucG9sbCgoKSA9PiBzdWJtaXR0ZWQpLnRvTWF0Y2hPYmplY3QoeyBjYXNlSWRzOiBbJ2N1c3RvbWVyJ10sIHN0YW5kYWxvbmU6IHRydWUsIG1vZGU6ICdhdXRvJywgaGVhZGVkOiBmYWxzZSB9KTtcbn0pO1xuXG50ZXN0KCdvcGVucyBhIGNvbXBsZXRlZCBydW4gZnJvbSB0aGUgaGlzdG9yeSB2aWV3JywgYXN5bmMgKHsgcGFnZSwgdWlVUkwgfSkgPT4ge1xuICBjb25zdCBydW4gPSB7IHJ1bklkOiAnaGlzdG9yeS1ydW4nLCBjYXNlczogW10sIGVycm9yczogW10sIGdyb3VwSXNzdWVzOiBbXSB9O1xuICBhd2FpdCBwYWdlLnJvdXRlKCcqKi9hcGkvcnVucycsIChyb3V0ZSkgPT4gcm91dGUuZnVsZmlsbCh7IGpzb246IFt7IHJ1bklkOiAnaGlzdG9yeS1ydW4nLCBzdGF0dXM6ICdjb21wbGV0ZWQnLCByZXN1bHQ6IHJ1biB9XSB9KSk7XG4gIGF3YWl0IHBhZ2Uucm91dGUoJyoqL2FwaS9ydW5zL2hpc3RvcnktcnVuJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsganNvbjogcnVuIH0pKTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL3J1bnMvaGlzdG9yeS1ydW4vZXZlbnRzPyonLCAocm91dGUpID0+IHJvdXRlLmZ1bGZpbGwoeyBjb250ZW50VHlwZTogJ3RleHQvZXZlbnQtc3RyZWFtJywgYm9keTogJycgfSkpO1xuICBhd2FpdCBwYWdlLnJvdXRlKCcqKi9hcGkvaGFuZG9mZnMnLCAocm91dGUpID0+IHJvdXRlLmZ1bGZpbGwoeyBqc29uOiB7IGhhbmRvZmZzOiBbXSB9IH0pKTtcblxuICBhd2FpdCBwYWdlLmdvdG8oYCR7dWlVUkx9I3J1bnMvaGlzdG9yeWApO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVJvbGUoJ2hlYWRpbmcnLCB7IG5hbWU6ICfov5DooYzorrDlvZUnIH0pKS50b0JlVmlzaWJsZSgpO1xuICBhd2FpdCBwYWdlLmdldEJ5Um9sZSgnYnV0dG9uJywgeyBuYW1lOiAvaGlzdG9yeS1ydW4vIH0pLmNsaWNrKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnbGluaycsIHsgbmFtZTogJ0hUTUwg5oql5ZGKJyB9KSkudG9IYXZlQXR0cmlidXRlKCdocmVmJywgJy9hcGkvcnVucy9oaXN0b3J5LXJ1bi9yZXBvcnRzL2h0bWwnKTtcbn0pO1xuXG50ZXN0KCdrZWVwcyByZWdyZXNzaW9uIGZhaWx1cmUgc2VwYXJhdGUgZnJvbSByZXBhaXIsIHJlc3VtZXMgaGFuZG9mZnMsIGFuZCByZXN0b3JlcyB0aGUgcnVuIGFmdGVyIHJlZnJlc2gnLCBhc3luYyAoeyBwYWdlLCB1aVVSTCB9KSA9PiB7XG4gIGNvbnN0IGZhaWxlZDogQ2FzZVJlc3VsdCA9IHsgZXhlY3V0aW9uSWQ6ICdvcmlnaW5hbCcsIGdyb3VwSWQ6ICdnJywgY2FzZUlkOiAnYycsIG1vZGU6ICdyZXBsYXknLCBzdGF0dXM6ICdmYWlsZWQnLCByZWFzb246ICfml6flrprkvY3lpLHmlYgnLCBjbGVhbnVwOiB7IHN0YXR1czogJ3Bhc3NlZCcsIGVycm9yczogW10gfSwgYXNzZXJ0aW9uczogW3sgc3RhdHVzOiAnZmFpbGVkJywgZXZpZGVuY2U6ICfmjInpkq7mnKrmib7liLAnIH1dLCBhcnRpZmFjdHM6IFsnYXJ0aWZhY3RzL2ZhaWx1cmUucG5nJ10sIHVzYWdlOiB7IGlucHV0VG9rZW5zOiBudWxsLCBvdXRwdXRUb2tlbnM6IG51bGwgfSwgbW9kZWxDYWxsczogMCwgc3RhcnRlZEF0OiAnMjAyNi0xMS0xNFQwMDowMDowMFonLCBlbmRlZEF0OiAnMjAyNi0xMS0xNFQwMDowMDowMVonLCBhY3RpdmVNczogMTAwMCwgaGFuZG9mZk1zOiAwLCBleGVjdXRpb25TdW1tYXJ5OiBbeyBzZXE6IDEsIHB1cnBvc2U6ICfngrnlh7vkv53lrZgnLCByZXN1bHQ6ICdmYWlsZWQnLCByZWFzb246ICfml6flrprkvY3lpLHmlYgnLCBmaXhTdWdnZXN0aW9uOiAn5qOA5p+l5oyJ6ZKu5ZCN56ewJyB9XSB9O1xuICBjb25zdCBydW4gPSB7IHJ1bklkOiAncnVuLXVpJywgY2FzZXM6IFtmYWlsZWRdLCByZXBhaXJzOiBbeyBvcmlnaW5hbEV4ZWN1dGlvbklkOiAnb3JpZ2luYWwnLCBncm91cElkOiAnZycsIGNhc2VJZDogJ2MnLCBkaWFnbm9zaXM6ICfmjInpkq7lkI3np7Dlj5jljJYnLCBhdHRlbXB0OiB7IC4uLmZhaWxlZCwgZXhlY3V0aW9uSWQ6ICdyZXBhaXInLCBwYXJlbnRFeGVjdXRpb25JZDogJ29yaWdpbmFsJywgbW9kZTogJ21vZGVsJywgc3RhdHVzOiAncGFzc2VkJywgYXJ0aWZhY3RzOiBbXSB9IH1dLCBlcnJvcnM6IFtdLCBncm91cElzc3VlczogW10gfTtcbiAgbGV0IGhhbmRvZmZXYWl0aW5nID0gdHJ1ZTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL3J1bnMnLCAocm91dGUpID0+IHJvdXRlLmZ1bGZpbGwoeyBqc29uOiBbeyBydW5JZDogJ3J1bi11aScsIHN0YXR1czogJ2NvbXBsZXRlZCcsIHJlc3VsdDogcnVuIH1dIH0pKTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL3J1bnMvcnVuLXVpJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsganNvbjogcnVuIH0pKTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL3J1bnMvcnVuLXVpL2V2ZW50cz8qJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsgY29udGVudFR5cGU6ICd0ZXh0L2V2ZW50LXN0cmVhbScsIGJvZHk6ICdpZDogMVxcbmV2ZW50OiBydW4uY29tcGxldGVkXFxuZGF0YToge1wic2VxXCI6MSxcInJ1bklkXCI6XCJydW4tdWlcIixcImF0XCI6XCIyMDI2LTExLTE0VDAwOjAwOjAxWlwiLFwidHlwZVwiOlwicnVuLmNvbXBsZXRlZFwiLFwiZGF0YVwiOm51bGx9XFxuXFxuaWQ6IDJcXG5ldmVudDogY2FuZGlkYXRlLnVuYXZhaWxhYmxlXFxuZGF0YToge1wic2VxXCI6MixcInJ1bklkXCI6XCJydW4tdWlcIixcImF0XCI6XCIyMDI2LTExLTE0VDAwOjAwOjAyWlwiLFwidHlwZVwiOlwiY2FuZGlkYXRlLnVuYXZhaWxhYmxlXCIsXCJkYXRhXCI6e1wicmVhc29uXCI6XCJDb21waWxhdGlvbiB1bmF2YWlsYWJsZVwifX1cXG5cXG4nIH0pKTtcbiAgYXdhaXQgcGFnZS5yb3V0ZSgnKiovYXBpL2hhbmRvZmZzJywgKHJvdXRlKSA9PiByb3V0ZS5mdWxmaWxsKHsganNvbjogeyBoYW5kb2ZmczogaGFuZG9mZldhaXRpbmcgPyBbeyBpZDogJ2hhbmRvZmYtMScsIHJ1bklkOiAncnVuLXVpJywgZXhlY3V0aW9uSWQ6ICdvcmlnaW5hbCcsIHBhZ2VJZDogJ3BhZ2UtbG9jYWwnLCByZWFzb246ICflrozmiJDovoXliqnorqTor4EnLCBzdGF0dXM6ICd3YWl0aW5nJywgdGltZW91dE1zOiAzMDAwMDAsIGNyZWF0ZWRBdDogJzIwMjYtMTEtMTRUMDA6MDA6MDBaJyB9XSA6IFtdIH0gfSkpO1xuICBhd2FpdCBwYWdlLnJvdXRlKCcqKi9hcGkvaGFuZG9mZnMvaGFuZG9mZi0xL3Jlc3VtZScsIChyb3V0ZSkgPT4geyBoYW5kb2ZmV2FpdGluZyA9IGZhbHNlOyByZXR1cm4gcm91dGUuZnVsZmlsbCh7IGpzb246IHsgcmVzdW1lZDogdHJ1ZSB9IH0pOyB9KTtcbiAgYXdhaXQgcGFnZS5nb3RvKGAke3VpVVJMfSNydW5zL3J1bi11aWApO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVRleHQoJ+WOn+Wni+WbnuW9ku+8muWksei0pScsIHsgZXhhY3Q6IHRydWUgfSkpLnRvQmVWaXNpYmxlKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5VGV4dCgn5YCZ6YCJ54mI5pys5LiN5Y+v55SoJywgeyBleGFjdDogdHJ1ZSB9KSkudG9CZVZpc2libGUoKTtcbiAgYXdhaXQgZXhwZWN0KHBhZ2UuZ2V0QnlUZXh0KCfni6znq4vkv67lpI3lsJ3or5UnLCB7IGV4YWN0OiB0cnVlIH0pKS50b0JlVmlzaWJsZSgpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVRleHQoJ+aXp+WumuS9jeWkseaViCcsIHsgZXhhY3Q6IHRydWUgfSkuZmlyc3QoKSkudG9CZVZpc2libGUoKTtcbiAgYXdhaXQgZXhwZWN0KHBhZ2UuZ2V0QnlUZXh0KCdwYWdlLWxvY2FsJywgeyBleGFjdDogZmFsc2UgfSkpLnRvQmVWaXNpYmxlKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlSb2xlKCdidXR0b24nLCB7IG5hbWU6ICfnu6fnu63miafooYwnIH0pLmNsaWNrKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnc3RhdHVzJykpLnRvQ29udGFpblRleHQoJ+W3suivt+axgue7p+e7rScpO1xuICBhd2FpdCBwYWdlLnJlbG9hZCgpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVRleHQoJ+WOn+Wni+WbnuW9ku+8muWksei0pScsIHsgZXhhY3Q6IHRydWUgfSkpLnRvQmVWaXNpYmxlKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnbGluaycsIHsgbmFtZTogJ0hUTUwg5oql5ZGKJyB9KSkudG9IYXZlQXR0cmlidXRlKCdocmVmJywgJy9hcGkvcnVucy9ydW4tdWkvcmVwb3J0cy9odG1sJyk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnbGluaycsIHsgbmFtZTogJ2FydGlmYWN0cy9mYWlsdXJlLnBuZycgfSkpLnRvSGF2ZUF0dHJpYnV0ZSgnaHJlZicsICcvYXBpL3J1bnMvcnVuLXVpL2FydGlmYWN0cy9mYWlsdXJlJyk7XG59KTtcblxudGVzdCgnc2F2ZXMgc2V0dGluZ3Mgd2hpbGUgcHJlc2VydmluZyBmaWxlLWJhY2tlZCBlbnRpdHkgb3duZXJzaGlwJywgYXN5bmMgKHsgcGFnZSwgdWlVUkwsIHByb2plY3RSb290IH0pID0+IHtcbiAgYXdhaXQgbWtkaXIoam9pbihwcm9qZWN0Um9vdCwgJ2Nhc2VzJyksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICBhd2FpdCBta2Rpcihqb2luKHByb2plY3RSb290LCAnZ3JvdXBzJyksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICBhd2FpdCB3cml0ZUZpbGUoam9pbihwcm9qZWN0Um9vdCwgJ2Nhc2VzL29uZS55YW1sJyksICdpZDogb25lXFxubmFtZTogT3JpZ2luYWxcXG5tb2RlOiBuYXR1cmFsXFxuZGVzY3JpcHRpb246IEluc3BlY3RcXG5leHBlY3RlZDogVmlzaWJsZVxcbicpO1xuICBhd2FpdCB3cml0ZUZpbGUoam9pbihwcm9qZWN0Um9vdCwgJ2dyb3Vwcy9zdWl0ZS55YW1sJyksICdpZDogc3VpdGVcXG5uYW1lOiBTdWl0ZVxcbmNhc2VzOiBbb25lXVxcbicpO1xuICBjb25zdCBjb25maWdQYXRoID0gam9pbihwcm9qZWN0Um9vdCwgJ2F1dG90ZXN0LnlhbWwnKTtcbiAgYXdhaXQgd3JpdGVGaWxlKGNvbmZpZ1BhdGgsIGAke2F3YWl0IHJlYWRGaWxlKGNvbmZpZ1BhdGgsICd1dGY4Jyl9Y2FzZXM6IFtjYXNlcy8qLnlhbWxdXFxuZ3JvdXBzOiBbZ3JvdXBzLyoueWFtbF1cXG5gKTtcbiAgYXdhaXQgcGFnZS5nb3RvKGAke3VpVVJMfSNzZXR0aW5nc2ApO1xuICBhd2FpdCBwYWdlLmdldEJ5Um9sZSgnYnV0dG9uJywgeyBuYW1lOiAn6YeN5paw6L295YWlJyB9KS5jbGljaygpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeUxhYmVsKCfnm67moIflnLDlnYAnKSkudG9IYXZlVmFsdWUoJ2h0dHA6Ly8xMjcuMC4wLjE6OTk5OScpO1xuICBhd2FpdCBwYWdlLmdldEJ5TGFiZWwoJ+ebruagh+WcsOWdgCcpLmZpbGwoJ2h0dHA6Ly8xMjcuMC4wLjE6OTg3NicpO1xuICBhd2FpdCBwYWdlLmdldEJ5Um9sZSgnYnV0dG9uJywgeyBuYW1lOiAnWUFNTCDmn6XnnIvkuI7nvJbovpEnIH0pLmNsaWNrKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5TGFiZWwoJ+mhueebrumFjee9riBZQU1MJykpLnRvSGF2ZVZhbHVlKC9jYXNlczovKTtcbiAgYXdhaXQgcGFnZS5nZXRCeVJvbGUoJ2J1dHRvbicsIHsgbmFtZTogJ+S/neWtmOmhueebruiuvue9ricsIGV4YWN0OiB0cnVlIH0pLmNsaWNrKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnc3RhdHVzJykpLnRvQ29udGFpblRleHQoJ+mhueebruiuvue9ruW3suS/neWtmCcpO1xuICBleHBlY3QocGFyc2UoYXdhaXQgcmVhZEZpbGUoY29uZmlnUGF0aCwgJ3V0ZjgnKSkpLnRvTWF0Y2hPYmplY3QoeyBiYXNlVVJMOiAnaHR0cDovLzEyNy4wLjAuMTo5ODc2JywgY2FzZXM6IFsnY2FzZXMvKi55YW1sJ10sIGdyb3VwczogWydncm91cHMvKi55YW1sJ10gfSk7XG4gIGF3YWl0IHdyaXRlRmlsZShqb2luKHByb2plY3RSb290LCAnY2FzZXMvb25lLnlhbWwnKSwgJ2lkOiBvbmVcXG5uYW1lOiBFeHRlcm5hbCBjaGFuZ2VcXG5tb2RlOiBuYXR1cmFsXFxuZGVzY3JpcHRpb246IEluc3BlY3RcXG5leHBlY3RlZDogVmlzaWJsZVxcbicpO1xuICBleHBlY3QoKGF3YWl0IG5ldyBQcm9qZWN0UmVwb3NpdG9yeShwcm9qZWN0Um9vdCkubG9hZCgpKS5jYXNlcy5vbmU/Lm5hbWUpLnRvQmUoJ0V4dGVybmFsIGNoYW5nZScpO1xufSk7XG5cbnRlc3QoJ2VkaXRzIHRoZSBhdXRob3JpdGF0aXZlIFR5cGVTY3JpcHQgY29uZmlnIHdpdGhvdXQgY3JlYXRpbmcgaWdub3JlZCBZQU1MIHNldHRpbmdzJywgYXN5bmMgKHsgcGFnZSwgdWlVUkwsIHByb2plY3RSb290IH0pID0+IHtcbiAgY29uc3QgY29uZmlnUGF0aCA9IGpvaW4ocHJvamVjdFJvb3QsICdhdXRvdGVzdC5jb25maWcudHMnKTtcbiAgYXdhaXQgd3JpdGVGaWxlKGNvbmZpZ1BhdGgsIFwiZXhwb3J0IGRlZmF1bHQgeyBiYXNlVVJMOiAnaHR0cDovLzEyNy4wLjAuMToxMjM0JyB9O1xcblwiKTtcbiAgYXdhaXQgcGFnZS5nb3RvKGAke3VpVVJMfSNzZXR0aW5nc2ApO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVRleHQoJ1R5cGVTY3JpcHQg6YWN572u5L2/55So5rqQ56CB57yW6L6R77yM5L+d5a2Y5Lya5pu05paw5b2T5YmN6YWN572u5paH5Lu244CCJykpLnRvQmVWaXNpYmxlKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlMYWJlbCgn6aG555uu6YWN572u5rqQ5Luj56CBJykuZmlsbChcImV4cG9ydCBkZWZhdWx0IHsgYmFzZVVSTDogJ2h0dHA6Ly8xMjcuMC4wLjE6NTY3OCcgfTtcXG5cIik7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlSb2xlKCdidXR0b24nLCB7IG5hbWU6ICfkv53lrZjpobnnm67orr7nva4nLCBleGFjdDogdHJ1ZSB9KS5jbGljaygpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVJvbGUoJ3N0YXR1cycpKS50b0NvbnRhaW5UZXh0KCfpobnnm67orr7nva7lt7Lkv53lrZgnKTtcbiAgZXhwZWN0KChhd2FpdCBuZXcgUHJvamVjdFJlcG9zaXRvcnkocHJvamVjdFJvb3QpLmxvYWQoKSkuYmFzZVVSTCkudG9CZSgnaHR0cDovLzEyNy4wLjAuMTo1Njc4Jyk7XG4gIGV4cGVjdChhd2FpdCByZWFkRmlsZShjb25maWdQYXRoLCAndXRmOCcpKS50b0NvbnRhaW4oJzU2NzgnKTtcbiAgZXhwZWN0KGF3YWl0IHJlYWRGaWxlKGpvaW4ocHJvamVjdFJvb3QsICdhdXRvdGVzdC55YW1sJyksICd1dGY4JykpLm5vdC50b0NvbnRhaW4oJzU2NzgnKTtcbn0pO1xuXG50ZXN0KCd3cml0ZXMgbG9jYWwgbW9kZWwga2V5cyB3aXRob3V0IHJldHVybmluZyB0aGVtIHRvIHRoZSBVSSBvciBrZWVwaW5nIHRoZSBpbnB1dCBhZnRlciBzYXZlJywgYXN5bmMgKHsgcGFnZSwgdWlVUkwgfSkgPT4ge1xuICBhd2FpdCBwYWdlLmdvdG8oYCR7dWlVUkx9I3NldHRpbmdzYCk7XG4gIGNvbnN0IHJlc3BvbnNlczogc3RyaW5nW10gPSBbXTtcbiAgcGFnZS5vbigncmVzcG9uc2UnLCAocmVzcG9uc2UpID0+IHsgaWYgKHJlc3BvbnNlLnVybCgpLmluY2x1ZGVzKCcvYXBpLycpKSB2b2lkIHJlc3BvbnNlLnRleHQoKS50aGVuKChib2R5KSA9PiByZXNwb25zZXMucHVzaChib2R5KSkuY2F0Y2goKCkgPT4ge30pOyB9KTtcbiAgYXdhaXQgcGFnZS5nZXRCeUxhYmVsKCflr4bpkqXmiYDlsZ7mqKHlnosnKS5zZWxlY3RPcHRpb24oJ2xvY2FsJyk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlMYWJlbCgn5pawIEFQSSDlr4bpkqUnKS5maWxsKCd0ZXN0LW9ubHktdWktdmFsdWUnKTtcbiAgYXdhaXQgcGFnZS5nZXRCeVJvbGUoJ2J1dHRvbicsIHsgbmFtZTogJ+S/neWtmOWvhumSpScsIGV4YWN0OiB0cnVlIH0pLmNsaWNrKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5Um9sZSgnc3RhdHVzJykpLnRvQ29udGFpblRleHQoJ+WvhumSpeW3suabtOaWsCcpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeUxhYmVsKCfmlrAgQVBJIOWvhumSpScpKS50b0hhdmVWYWx1ZSgnJyk7XG4gIGF3YWl0IHBhZ2UucmVsb2FkKCk7XG4gIGF3YWl0IHBhZ2UuZ2V0QnlMYWJlbCgn5a+G6ZKl5omA5bGe5qih5Z6LJykuc2VsZWN0T3B0aW9uKCdsb2NhbCcpO1xuICBhd2FpdCBleHBlY3QocGFnZS5nZXRCeVRleHQoJ+W3sumFjee9ricsIHsgZXhhY3Q6IHRydWUgfSkpLnRvQmVWaXNpYmxlKCk7XG4gIGF3YWl0IGV4cGVjdChwYWdlLmdldEJ5TGFiZWwoJ+aWsCBBUEkg5a+G6ZKlJykpLnRvSGF2ZVZhbHVlKCcnKTtcbiAgZXhwZWN0KHJlc3BvbnNlcy5qb2luKCdcXG4nKSkubm90LnRvQ29udGFpbigndGVzdC1vbmx5LXVpLXZhbHVlJyk7XG59KTtcbiJdLCJtYXBwaW5ncyI6IkFBQUEsU0FBU0EsSUFBSSxFQUFFQyxNQUFNLFFBQVEsY0FBYztBQUUzQyxTQUFTQyxLQUFLLEVBQUVDLFFBQVEsRUFBRUMsU0FBUyxRQUFRLGtCQUFrQjtBQUM3RCxTQUFTQyxJQUFJLFFBQVEsV0FBVztBQUNoQyxTQUFTQyxLQUFLLFFBQVEsTUFBTTtBQUM1QixTQUFTQyxpQkFBaUIsUUFBUSxjQUFjO0FBRWhEUCxJQUFJLENBQUMsZ0RBQWdELEVBQUUsT0FBTztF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