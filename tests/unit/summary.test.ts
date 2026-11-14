import { describe, expect, it } from 'vitest';
import { describeAction, localizeFailure, localizeStatus } from '../../src/reports/summary.js';

describe('Chinese execution summaries', () => {
  it('describes navigation and input targets without exposing entered values', () => {
    expect(describeAction({ op: 'navigate', url: 'https://example.test/login?token=private' })).toBe('访问页面：https://example.test/login?token=%5BREDACTED%5D');
    expect(describeAction({
      op: 'type',
      target: { element: { by: 'css', value: 'input[type=email]' } },
      valueSource: { literal: 'private@example.test' },
    })).toBe('在邮箱输入框中输入（内容已隐藏）');
    expect(describeAction({
      op: 'unsupported', actionName: 'type', reason: 'secret input has no safe variable reference',
      target: { element: { by: 'css', value: 'input[type=password]' } },
    })).toBe('在密码输入框中输入（内容已隐藏；此步骤无法安全回放）');
  });

  it('uses Chinese statuses and actionable vision failure guidance', () => {
    expect(localizeStatus('passed')).toBe('通过');
    expect(localizeFailure('Model does not support vision screenshots')).toContain('当前模型不支持截图视觉分析');
    expect(localizeFailure('Case timeout exceeded')).toBe('用例执行超时');
  });
});
