import { useEffect, useRef, useState } from 'react';
import { InputNameSchema, type ManagedVariables } from '../../../src/domain/definitions.js';
import { valueMatchesInput } from '../../../src/domain/input-contract.js';
import { api, type VariableData } from '../api.js';
import { Field, Message } from '../components/Fields.js';
import { initialValue, inputTypes, TypeSelect, TypedValue } from '../components/InputValues.js';

type Variable = ManagedVariables[string];

export function Variables({ data, onChange, onDirtyChange }: {
  data: VariableData; onChange(data: VariableData): void; onDirtyChange(dirty: boolean, save?: () => Promise<boolean>): void;
}) {
  const [entries, setEntries] = useState(data.variables);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string>();
  const [name, setName] = useState('');
  const [draft, setDraft] = useState<Variable>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const saveLatest = useRef<() => Promise<boolean>>(async () => false);
  const dirty = Boolean(draft) && (selected !== name || JSON.stringify(draft) !== JSON.stringify(selected ? entries[selected] : undefined));

  useEffect(() => { onDirtyChange(dirty, () => saveLatest.current()); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => { if (deleteOpen) dialog.current?.showModal(); }, [deleteOpen]);

  function open(key?: string) {
    if (dirty && !window.confirm('放弃当前变量的未保存更改？')) return;
    setSelected(key);
    setName(key ?? '');
    setDraft(key ? entries[key] : { type: 'string', value: '' });
    setError('');
    setNotice('');
  }

  async function persist(next: ManagedVariables) {
    const { etag } = await api.saveVariables(next, data.etag);
    setEntries(next);
    onChange({ variables: next, etag });
    onDirtyChange(false);
  }
  async function save() {
    if (!draft) return false;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (!InputNameSchema.safeParse(name).success) throw new Error('变量名可使用英文字母、数字和下划线，首字符需为字母或下划线。');
      if (!selected && Object.hasOwn(entries, name)) throw new Error('该变量名已存在。');
      if (!draft.secret && !valueMatchesInput(draft.value, draft)) throw new Error(`请输入${inputTypes[draft.type]}类型的值。`);
      if (draft.secret && !InputNameSchema.safeParse('local' in draft.binding ? draft.binding.local : draft.binding.env).success) throw new Error('请填写有效的密钥别名或环境变量名。');
      await persist({ ...entries, [name]: draft });
      setSelected(name);
      setNotice('变量已保存');
      return true;
    } catch (cause) { setError((cause as Error).message); return false; }
    finally { setBusy(false); }
  }
  saveLatest.current = save;

  async function remove() {
    if (!selected) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await persist(Object.fromEntries(Object.entries(entries).filter(([key]) => key !== selected)));
      setSelected(undefined);
      setDraft(undefined);
      setDeleteOpen(false);
      setNotice('变量已删除');
    } catch (cause) { setDeleteOpen(false); setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  const names = Object.keys(entries).filter(key => key.toLowerCase().includes(filter.trim().toLowerCase())).sort();
  return <>
    <div className="page-heading"><div><h1>变量管理</h1><p>将账号、测试数据和凭据绑定保存为可复用的变量。</p></div>
      <button type="button" className="primary" disabled={busy} onClick={() => open()}>新建变量</button></div>
    <Message error={error} success={notice}/>
    <div className="version-layout">
      <aside className="list-panel version-nav" aria-label="变量列表">
        <Field label="搜索变量"><input type="search" value={filter} onChange={event => setFilter(event.target.value)}/></Field>
        {names.map(key => <button type="button" key={key} className={`list-row ${selected === key ? 'selected' : ''}`} disabled={busy} onClick={() => open(key)}>
          <strong>{key}</strong><span>{entries[key]?.secret ? '敏感文本' : inputTypes[entries[key]!.type]}</span>
        </button>)}
        {!names.length && <p className="empty">{filter ? '没有匹配的变量' : '暂无变量'}</p>}
      </aside>
      <section className="editor-panel variable-editor" aria-label="变量编辑区">
        {draft ? <>
          <h2>{selected ?? '新建变量'}</h2>
          <div className="parameter-grid">
            <Field label="变量名"><input value={name} readOnly={Boolean(selected)} onChange={event => setName(event.target.value)}/></Field>
            <TypeSelect label="变量类型" value={draft.type} onChange={type => setDraft({ type, value: initialValue(type) })}/>
          </div>
          {draft.type === 'string' && <div className="checks"><label><input type="checkbox" checked={draft.secret ?? false}
            onChange={event => setDraft(event.target.checked ? { type: 'string', secret: true, binding: { local: '' } } : { type: 'string', value: '' })}/>敏感变量</label></div>}
          {draft.secret ? <div className="parameter-grid">
            <Field label="绑定方式"><select aria-label="绑定方式" value={'local' in draft.binding ? 'local' : 'env'} onChange={event => setDraft({ ...draft, binding: event.target.value === 'env' ? { env: '' } : { local: '' } })}>
              <option value="local">本地用例密钥</option><option value="env">环境变量</option>
            </select></Field>
            {'local' in draft.binding
              ? <Field label="本地密钥别名"><input value={draft.binding.local} onChange={event => setDraft({ ...draft, binding: { local: event.target.value } })}/></Field>
              : <Field label="环境变量名"><input value={draft.binding.env} onChange={event => setDraft({ ...draft, binding: { env: event.target.value } })}/></Field>}
            {'local' in draft.binding && <p className="hint">可在「项目设置 → 本地用例密钥」添加或更新此别名。</p>}
          </div> : <TypedValue label="变量值" type={draft.type} value={draft.value} onChange={value => setDraft({ ...draft, value })}/>}
          <div className="save-bar">
            {selected && <button type="button" className="danger" disabled={busy} onClick={() => setDeleteOpen(true)}>删除变量</button>}
            <button type="button" className="primary" disabled={busy || !dirty} onClick={() => void save()}>保存变量</button>
          </div>
        </> : <p className="empty">选择一个变量，或新建变量。</p>}
      </section>
    </div>
    {deleteOpen && <dialog className="confirm-dialog case-delete-dialog" ref={dialog} aria-labelledby="delete-variable-title"
      onCancel={event => { event.preventDefault(); if (!busy) setDeleteOpen(false); }}>
      <h2 id="delete-variable-title">删除变量 {selected}</h2>
      <div className="actions">
        <button type="button" autoFocus disabled={busy} onClick={() => setDeleteOpen(false)}>取消</button>
        <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>确认删除</button>
      </div>
    </dialog>}
  </>;
}
