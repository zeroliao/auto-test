import type { Assertion } from '../domain/definitions.js';
import type { Target } from '../domain/definitions.js';
import type { RecordedAction } from '../domain/recording.js';

const statusLabels: Record<string, string> = {
  passed: '通过', failed: '失败', error: '错误', blocked: '阻塞', skipped: '已跳过', pending: '待确认', cancelled: '已取消',
};

const eventLabels: Record<string, string> = {
  'run.started': '运行开始', 'run.completed': '运行完成', 'case.started': '用例开始', 'case.completed': '用例完成',
  'group.started': '分组开始', 'group.completed': '分组完成', 'step.started': '步骤开始', 'step.completed': '步骤完成',
  'handoff.waiting': '等待人工接管', 'handoff.resumed': '人工接管后继续', 'handoff.cancelled': '人工接管已取消',
  step: '步骤', action: '操作', assertion: '断言', handoff: '人工接管', log: '日志',
  'repair.started': '修复开始', 'repair.completed': '修复完成', 'candidate.unavailable': '候选版本不可用', 'artifact.error': '产物生成失败',
};

export function localizeStatus(status: string): string { return statusLabels[status] ?? status; }
export function localizeEventType(type: string): string { return eventLabels[type] ?? type; }
export function localizeEventData(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(localizeEventData);
  if (data && typeof data === 'object') return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, key === 'status' && typeof value === 'string' ? localizeStatus(value) : key === 'message' || key === 'reason' ? localizeFailure(value) : localizeEventData(value)]));
  return data;
}

export function localizeFailure(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value);
  if (/model does not support vision screenshots/i.test(message)) {
    return '当前模型不支持截图视觉分析。模型在执行页面操作时请求了截图观察，因此该步骤失败。请关闭截图观察，或在模型配置中启用视觉能力并换用支持截图的模型。';
  }
  if (/case timeout exceeded/i.test(message)) return '用例执行超时';
  if (/^human handoff is unavailable for this case/i.test(message)) return message.replace(/^human handoff is unavailable for this case:?\s*/i, '用例需要人工操作，已结束。');
  if (/cleanup deadline exceeded/i.test(message)) return '清理步骤超时';
  if (/AI runner is not configured/i.test(message)) return 'AI 执行器尚未配置，请检查模型配置。';
  if (/semantic assertion must use its configured provider/i.test(message)) return '语义断言未配置模型提供方，请检查模型配置。';
  if (/case assertion failed/i.test(message)) return '用例断言未通过，请查看断言证据。';
  if (/case assertion pending/i.test(message)) return '用例断言缺少足够证据，当前结果待确认。';
  if (/target has no match|no visible match/i.test(message)) return '未找到目标控件，请检查控件定位方式及页面状态。';
  if (/target is ambiguous/i.test(message)) return '目标控件匹配到多个元素，请缩小定位范围。';
  if (/secret input has no safe variable reference/i.test(message)) return '敏感输入缺少安全变量引用，无法安全回放。';
  if (/[\u3400-\u9fff]/.test(message)) return message;
  if (/^执行失败：/.test(message)) return message;
  return `执行失败（${message}）`;
}

export function failureSuggestion(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value);
  if (/model does not support vision screenshots/i.test(message)) return '关闭截图观察或截图断言，或配置支持视觉能力的模型。';
  if (/target has no match|no visible match|target is ambiguous/i.test(message)) return '检查页面是否已加载，并确认目标控件的名称或定位条件唯一。';
  if (/secret input has no safe variable reference/i.test(message)) return '将敏感值存入安全变量，并通过变量引用输入。';
  if (/case assertion (failed|pending)/i.test(message)) return '检查断言证据，并确认用例的预期结果与页面状态一致。';
  return '查看失败原因、断言证据和页面状态后调整用例。';
}

export function describeAction(action: RecordedAction): string {
  if (action.op === 'unsupported') {
    const target = action.target ? describeTarget(action.target, action.actionName) : undefined;
    const base = describeNamedAction(action.actionName, target);
    return action.actionName === 'type'
      ? `${base}（内容已隐藏；此步骤无法安全回放）`
      : `${base}（此步骤无法安全回放）`;
  }
  switch (action.op) {
    case 'navigate': return `访问页面：${safeUrl(action.url)}`;
    case 'click': return `点击${describeTarget(action.target, action.op)}`;
    case 'type': return `在${describeTarget(action.target, action.op)}中输入（内容已隐藏）`;
    case 'press': return `在${describeTarget(action.target, action.op)}中按下“${action.key}”键`;
    case 'select': return `在${describeTarget(action.target, action.op)}中选择指定选项`;
    case 'check': return `${action.checked ? '勾选' : '取消勾选'}${describeTarget(action.target, action.op)}`;
    case 'upload': return `向${describeTarget(action.target, action.op)}上传 ${action.files.length} 个文件`;
    case 'wait': return `等待${describeTarget(action.target, action.op)}${({ visible: '显示', hidden: '隐藏', attached: '加载', detached: '移除' } as const)[action.state]}`;
    case 'assert': return describeAssertion(action.assertion);
    case 'observe': return action.screenshot ? '观察当前页面并分析截图' : '观察当前页面';
    case 'handoff': return '请求人工接管当前页面';
  }
}

function describeNamedAction(name: string, target?: string): string {
  switch (name) {
    case 'navigate': return '访问目标页面';
    case 'click': return `点击${target ?? '目标控件'}`;
    case 'type': return `在${target ?? '目标输入框'}中输入`;
    case 'press': return `在${target ?? '目标控件'}中按下按键`;
    case 'select': return `在${target ?? '目标控件'}中选择选项`;
    case 'check': return `勾选${target ?? '目标控件'}`;
    case 'upload': return `向${target ?? '目标控件'}上传文件`;
    case 'wait': return `等待${target ?? '目标控件'}就绪`;
    case 'observe': return '观察当前页面';
    case 'assert': return '检查页面是否符合预期';
    default: return `执行${name}操作`;
  }
}

function describeTarget(target: Target, op: string): string {
  const element = target.element;
  let label: string;
  if (element.by === 'role') {
    const role = ({ button: '按钮', link: '链接', textbox: '输入框', checkbox: '复选框', radio: '单选框', combobox: '下拉框', heading: '标题' } as Record<string, string>)[element.role.toLowerCase()] ?? '控件';
    label = `“${element.name}”${role}`;
  } else if (element.by === 'label') label = `“${element.value}”输入框`;
  else if (element.by === 'text') label = `“${element.value}”文本`;
  else if (element.by === 'testId') label = `测试标识“${element.value}”对应的控件`;
  else {
    const selector = element.value;
    const lower = selector.toLowerCase();
    if (/input\s*\[\s*type\s*=\s*["']?email/i.test(lower)) label = '邮箱输入框';
    else if (/input\s*\[\s*type\s*=\s*["']?password/i.test(lower)) label = '密码输入框';
    else if (/textarea/.test(lower)) label = '多行文本框';
    else if (/input/.test(lower)) label = '输入框';
    else label = `目标元素（${selector}）`;
  }
  if (op === 'click' && !/(按钮|链接|控件|文本)$/.test(label)) return label;
  return label;
}

function describeAssertion(assertion: Assertion): string {
  switch (assertion.kind) {
    case 'text': return `验证页面${assertion.state === 'visible' ? '显示' : '隐藏'}指定文本`;
    case 'url': return '验证当前页面地址符合预期';
    case 'value': return `验证${describeTarget(assertion.target, 'assert')}的输入值符合预期`;
    case 'count': return `验证${describeTarget(assertion.target, 'assert')}数量为 ${assertion.equals}`;
    case 'state': return `验证${describeTarget(assertion.target, 'assert')}处于${({ visible: '可见', hidden: '隐藏', enabled: '启用', disabled: '禁用', checked: '已勾选' } as const)[assertion.state]}状态`;
    case 'semantic': return `检查页面是否符合预期：${assertion.expected}`;
  }
}

function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) if (/password|secret|token|credential|api.?key|auth/i.test(key)) url.searchParams.set(key, '[REDACTED]');
    return url.toString();
  } catch { return value; }
}
