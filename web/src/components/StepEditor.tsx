import { useState } from 'react';
import type { Step } from '../../../src/domain/definitions.js';
import { Field, JsonField } from './Fields.js';

type NewStepType = Step['type'];

const stepTypes: Record<NewStepType, string> = {
  script: '固定脚本', ai: 'AI 操作', assert: '断言', case: '执行用例', foreach: '遍历数据',
};

function newStep(type: NewStepType, scripts: string[]): Step {
  switch (type) {
    case 'ai': return { type, instruction: '' };
    case 'assert': return { type, kind: 'text', text: '', state: 'visible' };
    case 'case': return { type, ref: '', args: {} };
    case 'foreach': return { type, items: [], as: 'item', steps: [] };
    case 'script': return { type, ref: scripts[0] ?? '', args: {} };
  }
}

const options = Object.entries(stepTypes).map(([value, label]) => <option value={value} key={value}>{label}</option>);

export function StepEditor({ steps, scripts, onChange }: { steps: Step[]; scripts: string[]; onChange(steps: Step[]): void }) {
  const [newType, setNewType] = useState<NewStepType>('script');
  const update = (index: number, step: Step) => onChange(steps.map((item, i) => i === index ? step : item));
  const move = (index: number, delta: number) => {
    const copy = [...steps];
    [copy[index], copy[index + delta]] = [copy[index + delta]!, copy[index]!];
    onChange(copy);
  };
  const add = () => onChange([...steps, newStep(newType, scripts)]);

  return <fieldset className="step-editor">
    <legend>执行步骤</legend>
    {!steps.length && <p className="hint">从第一个步骤开始描述这条用例如何执行。</p>}
    {steps.map((step, index) => <section className="step" key={index}>
      <div className="step-heading">
        <strong>步骤 {index + 1}</strong>
        <select aria-label={`步骤 ${index + 1} 类型`} value={step.type} onChange={(event) => update(index, newStep(event.target.value as NewStepType, scripts))}>
          {options}
        </select>
        <button type="button" disabled={!index} onClick={() => move(index, -1)}>上移</button>
        <button type="button" disabled={index === steps.length - 1} onClick={() => move(index, 1)}>下移</button>
        <button type="button" className="danger" onClick={() => onChange(steps.filter((_, i) => i !== index))}>删除</button>
      </div>
      {step.type === 'ai' ? <Field label={`步骤 ${index + 1} 指令`}><textarea value={step.instruction} onChange={(event) => update(index, { ...step, instruction: event.target.value })}/></Field>
        : step.type === 'script' ? <>
          <Field label={`步骤 ${index + 1} 脚本`}><select value={step.ref} onChange={(event) => update(index, { ...step, ref: event.target.value })}><option value="">选择脚本</option>{scripts.map((path) => <option key={path}>{path}</option>)}</select></Field>
          <JsonField label={`步骤 ${index + 1} 参数`} value={step.args ?? {}} onChange={(args) => update(index, { ...step, args: args as typeof step.args })}/>
          <Field label={`步骤 ${index + 1} 返回变量`}><input value={step.saveAs ?? ''} onChange={(event) => update(index, { ...step, saveAs: event.target.value || undefined })}/></Field>
        </> : step.type === 'case' ? <>
          <Field label="引用用例 ID"><input value={step.ref} onChange={event => update(index, { ...step, ref: event.target.value })}/></Field>
          <JsonField label="子用例参数" value={step.args ?? {}} onChange={args => update(index, { ...step, args: args as typeof step.args })}/>
        </> : step.type === 'foreach' ? <>
          <JsonField label="遍历数据或数组引用" value={step.items} onChange={items => update(index, { ...step, items: items as typeof step.items })}/>
          <Field label="迭代变量"><input value={step.as} onChange={event => update(index, { ...step, as: event.target.value })}/></Field>
          <Field label="失败时"><select value={step.onError ?? 'stop'} onChange={event => update(index, { ...step, onError: event.target.value as 'stop' | 'continue' })}><option value="stop">停止</option><option value="continue">继续下一项</option></select></Field>
          <StepEditor steps={step.steps} scripts={scripts} onChange={steps => update(index, { ...step, steps })}/>
        </> : <>
          <Field label={`步骤 ${index + 1} 断言方式`}><select value={step.kind} onChange={(event) => update(index, event.target.value === 'url' ? { type: 'assert', kind: 'url', matches: '' } : event.target.value === 'semantic' ? { type: 'assert', kind: 'semantic', expected: '' } : { type: 'assert', kind: 'text', text: '', state: 'visible' })}>
            <option value="text">文本可见</option><option value="url">网址匹配</option><option value="semantic">语义判断</option>
            {!['text', 'url', 'semantic'].includes(step.kind) && <option value={step.kind}>{step.kind}</option>}
          </select></Field>
          {step.kind === 'text' ? <Field label={`步骤 ${index + 1} 预期文本`}><input value={step.text} onChange={(event) => update(index, { ...step, text: event.target.value })}/></Field>
            : step.kind === 'url' ? <Field label={`步骤 ${index + 1} 网址正则`}><input value={step.matches} onChange={(event) => update(index, { ...step, matches: event.target.value })}/></Field>
              : step.kind === 'semantic' ? <Field label={`步骤 ${index + 1} 语义预期`}><textarea value={step.expected} onChange={(event) => update(index, { ...step, expected: event.target.value })}/></Field>
                : <JsonField label={`步骤 ${index + 1} 断言内容`} value={step} onChange={(value) => update(index, value as Step)}/>}
        </>}
    </section>)}
    <div className="step-add">
      <Field label="添加步骤类型"><select value={newType} onChange={(event) => setNewType(event.target.value as NewStepType)}>{options}</select></Field>
      <button type="button" className="subtle" onClick={add}>添加步骤</button>
    </div>
  </fieldset>;
}
