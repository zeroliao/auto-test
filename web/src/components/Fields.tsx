import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { ScriptRef } from '../../../src/domain/definitions.js';
export function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}</label>; }
export function JsonField({ label, value, onChange }: { label: string; value: unknown; onChange(value: unknown): void }) {
  const [text, setText] = useState(JSON.stringify(value, null, 2)); const [error, setError] = useState('');
  useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return <Field label={label}><textarea className="code" value={text} onChange={(event) => { setText(event.target.value); try { const parsed = JSON.parse(event.target.value); onChange(parsed); setError(''); } catch { setError('JSON 格式无效'); } }} aria-invalid={!!error} />{error && <small className="error">{error}</small>}</Field>;
}
export function ScriptRefs({ label, value, scripts, onChange }: { label: string; value: ScriptRef[]; scripts: string[]; onChange(value: ScriptRef[]): void }) {
  return <fieldset><legend>{label}</legend>{value.map((ref, index) => <div className="script-ref" key={index}><Field label={`${label} ${index + 1} 脚本`}><select value={ref.ref} onChange={(event) => onChange(value.map((item, i) => i === index ? { ...item, ref: event.target.value } : item))}><option value="">选择固定脚本</option>{scripts.map((path) => <option key={path}>{path}</option>)}</select></Field><JsonField label={`${label} ${index + 1} 参数`} value={ref.args ?? {}} onChange={(args) => onChange(value.map((item, i) => i === index ? { ...item, args: args as ScriptRef['args'] } : item))} /><Field label={`${label} ${index + 1} 返回变量`}><input value={ref.saveAs ?? ''} onChange={(event) => onChange(value.map((item, i) => i === index ? { ...item, saveAs: event.target.value || undefined } : item))}/></Field><button type="button" onClick={() => onChange(value.filter((_, i) => i !== index))}>删除脚本</button></div>)}<button type="button" className="subtle" onClick={() => onChange([...value, { ref: scripts[0] ?? '', args: {} }])}>添加{label}脚本</button></fieldset>;
}
export function Message({ error, success }: { error?: string; success?: string }) { return <>{error && <div className="notice error" role="alert">{error}</div>}{success && <div className="notice success" role="status">{success}</div>}</>; }

export function UnsavedChangesDialog({ title, description, saveLabel, discardLabel, busyLabel, busy = false, error, onSave, onDiscard, onStay }: {
  title: string;
  description: string;
  saveLabel: string;
  discardLabel: string;
  busyLabel: string;
  busy?: boolean;
  error?: string;
  onSave(): void;
  onDiscard(): void;
  onStay(): void;
}) {
  return <div className="modal-backdrop">
    <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="unsaved-title" onKeyDown={(event) => { if (event.key === 'Escape') onStay(); }}>
      <h2 id="unsaved-title">{title}</h2>
      <p>{description}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" type="button" disabled={busy} onClick={onSave}>{busy ? busyLabel : saveLabel}</button>
        <button type="button" disabled={busy} onClick={onDiscard}>{discardLabel}</button>
        <button className="subtle" type="button" disabled={busy} autoFocus onClick={onStay}>继续编辑</button>
      </div>
    </section>
  </div>;
}
