import { InputNameSchema, type InputDefinition, type ManagedVariables } from '../../../src/domain/definitions.js';
import { Field } from './Fields.js';
import { defaultChoice, initialValue, inputTypes, TypeSelect, ValueSource } from './InputValues.js';

export function CaseParameters({ fields, variables, onChange }: {
  fields: Record<string, InputDefinition>; variables: ManagedVariables; onChange(fields: Record<string, InputDefinition>): void;
}) {
  const entries = Object.entries(fields);
  const update = (index: number, name: string, value: InputDefinition) => onChange(Object.fromEntries(entries.map((item, i) => i === index ? [name, value] : item)));
  return <section className="editor-section case-parameters" aria-label="用例参数">
    <div className="parameter-heading"><div><h3>用例参数</h3><p className="hint">用 {'${inputs.参数名}'} 引用已声明的参数。</p></div>
      <button type="button" onClick={() => {
        let index = 1;
        while (Object.hasOwn(fields, `param${index}`)) index++;
        onChange({ ...fields, [`param${index}`]: { type: 'string', default: '' } });
      }}>添加参数</button>
    </div>
    {entries.map(([name, field], index) => <fieldset key={index} className="parameter-card">
      <legend>{name || '新参数'}</legend>
      <div className="parameter-grid">
        <Field label={`参数 ${index + 1} 名称`}><input aria-label={`参数 ${index + 1} 名称`} aria-invalid={!InputNameSchema.safeParse(name).success} value={name} onChange={event => {
          const next = event.target.value;
          if (next === name || !Object.hasOwn(fields, next)) update(index, next, field);
        }}/></Field>
        <TypeSelect label={`参数 ${index + 1} 类型`} value={field.type} onChange={type => update(index, name, { type, required: field.required, ...(field.secret ? {} : { default: initialValue(type) }) })}/>
        {field.type === 'array' && <Field label="数组元素类型"><select value={field.items ?? ''} onChange={event => update(index, name, { ...field, items: event.target.value ? event.target.value as InputDefinition['items'] : undefined })}>
          <option value="">任意类型</option>{Object.entries(inputTypes).map(([type, title]) => <option key={type} value={type}>{title}</option>)}
        </select></Field>}
      </div>
      <div className="checks parameter-flags">
        <label><input type="checkbox" checked={field.required ?? false} onChange={event => update(index, name, { ...field, required: event.target.checked })}/>必填</label>
        {field.type === 'string' && <label><input type="checkbox" checked={field.secret ?? false} onChange={event => update(index, name, { ...field, secret: event.target.checked, default: undefined, defaultVariable: undefined })}/>敏感参数</label>}
        <button type="button" className="subtle" onClick={() => onChange(Object.fromEntries(entries.filter((_, i) => i !== index)))}>移除参数</button>
      </div>
      <ValueSource label={`${name} 默认值`} field={field} variables={variables} choice={defaultChoice(field.secret || field.default !== undefined || field.defaultVariable !== undefined ? field : { ...field, default: initialValue(field.type) })} inheritedLabel="无默认值" hideInherit={!field.secret}
        onChange={choice => update(index, name, { ...field, default: choice.source === 'literal' ? choice.value : undefined, defaultVariable: choice.source === 'variable' ? choice.name : undefined })}/>
    </fieldset>)}
  </section>;
}
