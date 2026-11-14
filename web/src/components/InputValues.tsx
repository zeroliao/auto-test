import { useState } from 'react';
import type { InputDefinition, InputType, Json, ManagedVariables } from '../../../src/domain/definitions.js';
import { variableMatchesInput } from '../../../src/domain/input-contract.js';
import { Field } from './Fields.js';

export const inputTypes: Record<InputType, string> = {
  string: '文本', number: '数字', boolean: '布尔值', array: '数组', object: '对象',
};

export function initialValue(type: InputType): Json {
  switch (type) {
    case 'string': return '';
    case 'number': return 0;
    case 'boolean': return false;
    case 'array': return [];
    case 'object': return {};
  }
}

export function TypeSelect({ label, value, onChange }: { label: string; value: InputType; onChange(type: InputType): void }) {
  return <Field label={label}><select aria-label={label} value={value} onChange={event => onChange(event.target.value as InputType)}>
    {Object.entries(inputTypes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select></Field>;
}

function typeOf(value: Json): InputType | 'null' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value as Exclude<InputType, 'array'>;
}

export function TypedValue({ label, type, items, value, onChange }: {
  label: string; type: InputType; items?: InputType; value: Json; onChange(value: Json): void;
}) {
  if (type === 'string') return <Field label={label}><input aria-label={label} value={typeof value === 'string' ? value : ''} onChange={event => onChange(event.target.value)}/></Field>;
  if (type === 'number') return <Field label={label}><input aria-label={label} type="number" step="any" value={typeof value === 'number' ? value : ''} onChange={event => {
    onChange(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : '');
  }}/></Field>;
  if (type === 'boolean') return <Field label={label}><select aria-label={label} value={value === true ? 'true' : 'false'} onChange={event => onChange(event.target.value === 'true')}>
    <option value="true">是（true）</option><option value="false">否（false）</option>
  </select></Field>;
  if (type === 'array') {
    const rows = Array.isArray(value) ? value : [];
    return <fieldset className="value-collection"><legend>{label}</legend>
      {rows.map((item, index) => <div className="value-entry" key={index}>
        <EntryValue label={`第 ${index + 1} 项`} value={item} items={items} onChange={next => onChange(rows.map((entry, i) => i === index ? next : entry))}/>
        <button type="button" className="subtle" onClick={() => onChange(rows.filter((_, i) => i !== index))}>移除此项</button>
      </div>)}
      <button type="button" className="subtle" onClick={() => onChange([...rows, initialValue(items ?? 'string')])}>添加一项</button>
    </fieldset>;
  }
  return <ObjectValue label={label} value={value && typeof value === 'object' && !Array.isArray(value) ? value : {}} onChange={onChange}/>;
}

function EntryValue({ label, value, items, onChange }: { label: string; value: Json; items?: InputType; onChange(value: Json): void }) {
  const type = items ?? typeOf(value);
  return <div className="value-entry-editor">
    {!items && <Field label={`${label}类型`}><select value={type} onChange={event => onChange(event.target.value === 'null' ? null : initialValue(event.target.value as InputType))}>
      {Object.entries(inputTypes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}<option value="null">空值</option>
    </select></Field>}
    {type !== 'null' && <TypedValue label={label} type={type} value={value} onChange={onChange}/>}
  </div>;
}

function ObjectValue({ label, value, onChange }: { label: string; value: Record<string, Json>; onChange(value: Json): void }) {
  const [key, setKey] = useState('');
  const entries = Object.entries(value);
  const name = key.trim();
  return <fieldset className="value-collection"><legend>{label}</legend>
    {entries.map(([name, item]) => <div className="value-entry" key={name}>
      <EntryValue label={name} value={item} onChange={next => onChange({ ...value, [name]: next })}/>
      <button type="button" className="subtle" onClick={() => onChange(Object.fromEntries(entries.filter(([entry]) => entry !== name)))}>移除字段</button>
    </div>)}
    <div className="value-tools">
      <Field label="字段名"><input value={key} onChange={event => setKey(event.target.value)}/></Field>
      <button type="button" className="subtle" disabled={!name || Object.hasOwn(value, name)} onClick={() => { onChange({ ...value, [name]: '' }); setKey(''); }}>添加字段</button>
    </div>
  </fieldset>;
}

export function declaredParameters(inputs: Record<string, InputDefinition> | undefined, requiredSecrets: readonly string[] = []): Record<string, InputDefinition> {
  return { ...inputs, ...Object.fromEntries(requiredSecrets.map(name => [name, { ...inputs?.[name], type: 'string', secret: true, required: true } satisfies InputDefinition])) };
}

export type ValueChoice = { source: 'inherit' } | { source: 'literal'; value: Json } | { source: 'variable'; name: string };
export function ValueSource({ field, variables, choice, onChange, label, inheritedLabel, hideInherit = false }: {
  field: InputDefinition; variables: ManagedVariables; choice: ValueChoice; onChange(choice: ValueChoice): void; label: string; inheritedLabel: string; hideInherit?: boolean;
}) {
  const choices = Object.entries(variables).filter(([, variable]) => variableMatchesInput(variable, field)).map(([name]) => name).sort();
  return <div className="parameter-source">
    <Field label={`${label}来源`}><select aria-label={`${label}来源`} value={choice.source} onChange={event => {
      if (event.target.value === 'literal') onChange({ source: 'literal', value: initialValue(field.type) });
      else if (event.target.value === 'variable') onChange({ source: 'variable', name: choices[0] ?? '' });
      else onChange({ source: 'inherit' });
    }}>
      {!hideInherit && <option value="inherit">{inheritedLabel}</option>}
      {!field.secret && <option value="literal">手动填写</option>}
      <option value="variable">选择管理变量</option>
    </select></Field>
    {choice.source === 'literal' && <TypedValue label={label} type={field.type} items={field.items} value={choice.value} onChange={value => onChange({ source: 'literal', value })}/>}
    {choice.source === 'variable' && <Field label={`${label}变量`}><select aria-label={`${label}变量`} value={choice.name} onChange={event => onChange({ source: 'variable', name: event.target.value })}>
      <option value="">{choices.length ? '选择变量' : '变量库中暂无匹配项'}</option>
      {choice.name && !choices.includes(choice.name) && <option value={choice.name}>{choice.name}（不可用）</option>}
      {choices.map(name => <option key={name} value={name}>{name}</option>)}
    </select></Field>}
  </div>;
}

export function defaultChoice(field: InputDefinition): ValueChoice {
  if (field.defaultVariable !== undefined) return { source: 'variable', name: field.defaultVariable };
  if (field.default !== undefined) return { source: 'literal', value: field.default };
  return { source: 'inherit' };
}
