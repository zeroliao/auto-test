import { useEffect, useRef, useState } from 'react';
import { parse, stringify } from 'yaml';
import { CaseSchema, type CaseDefinition, type ManagedVariables } from '../../../src/domain/definitions.js';
import { api, entitySource, entityText, type EntitySource, type ProjectData } from '../api.js';
import { caseInputIssues, ensureDescriptionInputs } from '../../../src/domain/input-contract.js';
import { CaseParameters } from '../components/CaseParameters.js';
import { Field, Message, ScriptRefs, UnsavedChangesDialog } from '../components/Fields.js';
import { StepEditor } from '../components/StepEditor.js';

type CaseMode = 'natural' | 'steps';
type DirtyModes = Record<CaseMode, boolean>;
type PendingTarget = { kind: 'new' } | { kind: 'open'; value: CaseDefinition };
type SaveAction = () => Promise<boolean>;

function blankCase(): CaseDefinition {
  return { id: '', name: '', enabled: true, beforeEach: [], cleanup: [], allowReplaySideEffects: false, logging: { success: false, failure: true }, mode: 'natural', description: '' };
}

function changeMode(value: CaseDefinition, mode: CaseMode): CaseDefinition {
  if (value.mode === mode) return value;
  if (mode === 'natural' && value.mode === 'steps') {
    const { steps: _steps, ...common } = value;
    return { ...common, mode: 'natural', description: '' };
  }
  if (mode === 'steps' && value.mode === 'natural') {
    const { description: _description, expected: _expected, ...common } = value;
    return { ...common, mode: 'steps', steps: [] };
  }
  return value;
}

export function Cases({ data, variables, refresh, goNewRun, onDirtyChange }: {
  data: ProjectData;
  variables: ManagedVariables;
  refresh(): Promise<void>;
  goNewRun(caseId: string): void;
  onDirtyChange?(dirty: boolean, save?: SaveAction): void;
}) {
  const [draft, setDraft] = useState<CaseDefinition>();
  const [source, setSource] = useState<EntitySource>();
  const [savedId, setSavedId] = useState<string>();
  const [modeDrafts, setModeDrafts] = useState<Partial<Record<CaseMode, CaseDefinition>>>({});
  const [dirtyModes, setDirtyModes] = useState<DirtyModes>({ natural: false, steps: false });
  const [yamlDirty, setYamlDirty] = useState(false);
  const [filter, setFilter] = useState('');
  const [yamlMode, setYamlMode] = useState(false);
  const [yaml, setYaml] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<PendingTarget>();
  const [dialogError, setDialogError] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletion, setDeletion] = useState<{ cases: { id: string; name: string }[]; revision?: string; names?: Record<string, string>; error?: string }>();
  const [deleting, setDeleting] = useState(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const selectionControl = useRef<HTMLInputElement>(null);
  const isDirty = yamlDirty || dirtyModes.natural || dirtyModes.steps;
  const dirtyRef = useRef(isDirty);
  const saveRef = useRef<SaveAction>(async () => false);
  dirtyRef.current = isDirty;
  const scripts = data.files.filter((file) => /^scripts\/fixed\/.*\.(ts|js)$/.test(file.path)).map((file) => file.path);

  useEffect(() => onDirtyChange?.(isDirty, () => saveRef.current()), [isDirty, onDirtyChange]);

  const change = (value: CaseDefinition) => {
    const next = value.mode === 'natural' ? { ...value, inputs: ensureDescriptionInputs(value.description, value.inputs) } : value;
    setDraft(next);
    setModeDrafts((prior) => ({ ...prior, [next.mode]: next }));
    setDirtyModes((prior) => ({ ...prior, [next.mode]: true }));
    setSuccess('');
  };
  const loadCase = async (value: CaseDefinition) => {
    setError('');
    try {
      const nextSource = await entitySource(data, 'cases', value.id);
      const parsed = nextSource.content ? parse(nextSource.content) as Record<string, unknown> : undefined;
      const fresh = (nextSource.inline && parsed ? (parsed.cases as Record<string, CaseDefinition>)[value.id] : parsed) as CaseDefinition | undefined;
      const nextDraft = CaseSchema.parse(fresh ?? value);
      setDraft(nextDraft);
      setSource(nextSource);
      setSavedId(nextDraft.id);
      setModeDrafts({ [nextDraft.mode]: nextDraft });
      setDirtyModes({ natural: false, steps: false });
      setYamlDirty(false);
      setYaml(stringify(nextDraft));
      setYamlMode(false);
      setSuccess('');
      setShowDetail(true);
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const createNow = () => {
    const value = blankCase();
    setDraft(value);
    setSource(undefined);
    setSavedId(undefined);
    setModeDrafts({ natural: value });
    setDirtyModes({ natural: false, steps: false });
    setYamlDirty(false);
    setYaml(stringify(value));
    setYamlMode(false);
    setError('');
    setSuccess('');
    setShowDetail(true);
  };
  const requestCreate = () => {
    if (dirtyRef.current) { setPendingTarget({ kind: 'new' }); setDialogError(''); }
    else createNow();
  };
  const requestOpen = (value: CaseDefinition) => {
    if (draft?.id === value.id) return;
    if (dirtyRef.current) { setPendingTarget({ kind: 'open', value }); setDialogError(''); }
    else void loadCase(value);
  };
  const switchMode = (mode: CaseMode) => {
    if (!draft || draft.mode === mode) return;
    setModeDrafts((prior) => ({ ...prior, [draft.mode]: draft }));
    const next = modeDrafts[mode] ?? changeMode(draft, mode);
    setDraft(next);
    setYaml(stringify(next));
    setYamlDirty(false);
  };
  const save = async (): Promise<boolean> => {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      if (document.querySelector('[aria-invalid="true"]')) throw new Error('请先修正 JSON 格式。');
      const parsed = CaseSchema.parse(yamlMode ? parse(yaml) : draft);
      const value = parsed.mode === 'natural'
        ? { ...(({ expected: _legacyExpected, ...item }) => item)(parsed), inputs: ensureDescriptionInputs(parsed.description, parsed.inputs) }
        : parsed;
      const inherited = Object.values(data.project.groups).filter(group => group.cases.includes(value.id)).flatMap(group =>
        [...group.setup, ...group.beforeEach].flatMap(ref => ref.saveAs ? [ref.saveAs] : []));
      const issues = caseInputIssues(value, variables, inherited);
      if (issues.length) throw new Error(issues.join('\n'));
      if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(value.id)) throw new Error('用例 ID 只能使用字母、数字、点、下划线和短横线。');
      const target = source ?? await entitySource(data, 'cases', value.id);
      const content = entityText(target, value);
      const result = await api.saveFile(target.path, content, target.etag);
      setSource({ ...target, etag: result.etag, content });
      setSavedId(value.id);
      setDraft(value);
      setModeDrafts((prior) => ({ ...prior, [value.mode]: value }));
      const remaining: DirtyModes = { ...dirtyModes, [value.mode]: false };
      setDirtyModes(remaining);
      setYamlDirty(false);
      setYaml(stringify(value));
      await refresh();
      setSuccess('用例已保存');
      return !remaining.natural && !remaining.steps;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败');
      return false;
    } finally {
      setBusy(false);
    }
  };
  saveRef.current = save;
  const performPending = async () => {
    const pending = pendingTarget;
    setPendingTarget(undefined);
    setDialogError('');
    if (pending?.kind === 'new') createNow();
    else if (pending?.kind === 'open') await loadCase(pending.value);
  };
  const saveAndSwitch = async () => {
    const saved = await saveRef.current();
    if (saved && !dirtyRef.current) await performPending();
    else setDialogError('当前模式已保存；另一种编写方式仍有草稿，请切换并保存，或放弃更改。');
  };
  const discardAndSwitch = () => {
    setDirtyModes({ natural: false, steps: false });
    setYamlDirty(false);
    onDirtyChange?.(false);
    void performPending();
  };
  const toggleYaml = () => {
    if (!draft) return;
    if (!yamlMode) {
      setYaml(stringify(draft));
      setYamlDirty(false);
      setYamlMode(true);
      return;
    }
    try {
      const value = CaseSchema.parse(parse(yaml));
      const next = value.mode === 'natural' ? { ...value, inputs: ensureDescriptionInputs(value.description, value.inputs) } : value;
      setDraft(next);
      setModeDrafts((prior) => ({ ...prior, [next.mode]: next }));
      if (yamlDirty) setDirtyModes((prior) => ({ ...prior, [next.mode]: true }));
      setYamlDirty(false);
      setYamlMode(false);
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const allCases = Object.values(data.project.cases);
  const cases = allCases.filter((item) => `${item.id} ${item.name}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  const selectedCases = allCases.filter(item => selectedIds.includes(item.id));
  const visibleSelected = cases.filter(item => selectedIds.includes(item.id)).length;
  const deletionCases = deletion?.cases;

  useEffect(() => {
    if (selectionControl.current) selectionControl.current.indeterminate = visibleSelected > 0 && visibleSelected < cases.length;
  }, [visibleSelected, cases.length, batchMode]);

  useEffect(() => {
    if (!deletionCases) return;
    deleteDialog.current?.showModal();
    let active = true;
    void api.previewCaseDeletion(deletionCases.map(item => item.id)).then(({ revision, cases }) => {
      if (active) setDeletion({ cases: deletionCases, revision, names: Object.fromEntries(cases.map(item => [item.id, item.name])) });
    }).catch((cause: Error) => {
      if (active) setDeletion({ cases: deletionCases, error: cause.message });
    });
    return () => { active = false; };
  }, [deletionCases]);

  function toggleSelection(ids: string[], checked: boolean) {
    setSelectedIds(current => checked ? [...new Set([...current, ...ids])] : current.filter(id => !ids.includes(id)));
  }

  async function confirmDeletion() {
    if (!deletion?.revision || deleting) return;
    const ids = deletion.cases.map(item => item.id);
    setDeleting(true);
    setError('');
    setSuccess('');
    try {
      await api.deleteCases(ids, deletion.revision);
      if (savedId && ids.includes(savedId)) {
        setDraft(undefined);
        setSource(undefined);
        setSavedId(undefined);
        setShowDetail(false);
        setModeDrafts({});
        setDirtyModes({ natural: false, steps: false });
        setYamlDirty(false);
        onDirtyChange?.(false);
      }
      setSelectedIds(current => current.filter(id => !ids.includes(id)));
      setBatchMode(false);
      setDeletion(undefined);
      setSuccess(`已删除 ${ids.length} 个用例`);
      await refresh().catch((cause: Error) => setError(cause.message));
    } catch (cause) {
      setDeletion({ cases: deletion.cases, error: (cause as Error).message });
    } finally { setDeleting(false); }
  }

  return <>
    <div className="page-heading">
      <div><h1>用例</h1><p>编写操作与预期，再从统一运行流程启动测试。</p></div>
      <div className="actions">
        {allCases.length > 0 && <button type="button" aria-pressed={batchMode} disabled={busy} onClick={() => {
          if (batchMode) setSelectedIds([]);
          else setShowDetail(false);
          setBatchMode(!batchMode);
        }}>{batchMode ? '退出批量选择' : '批量删除'}</button>}
        <button className="primary" type="button" disabled={busy} onClick={requestCreate}>新建用例</button>
      </div>
    </div>
    <Message error={error} success={success}/>
    <div className="entity-workspace" data-detail={showDetail && draft ? 'true' : 'false'}>
      <aside className="entity-list-column" aria-label="用例列表">
        <div className="entity-list-header">
          <Field label="筛选用例"><input aria-label="筛选用例" placeholder="名称或 ID" value={filter} onChange={(event) => setFilter(event.target.value)}/></Field>
          <span className="entity-count">{cases.length} 个用例</span>
        </div>
        {batchMode && <div className="case-batch-bar">
          <label><input ref={selectionControl} type="checkbox" checked={cases.length > 0 && visibleSelected === cases.length} disabled={!cases.length} onChange={event => toggleSelection(cases.map(item => item.id), event.target.checked)}/>全选当前结果</label>
          <button type="button" className="danger" disabled={busy || !selectedCases.length} onClick={() => setDeletion({ cases: selectedCases })}>删除所选（{selectedCases.length}）</button>
        </div>}
        <div className="entity-list">
          {cases.map((item) => <div key={item.id} className={batchMode ? 'case-batch-row' : undefined}>
            {batchMode && <input type="checkbox" aria-label={`选择用例 ${item.name}（${item.id}）`} checked={selectedIds.includes(item.id)} onChange={event => toggleSelection([item.id], event.target.checked)}/>}
            <button className={`entity-row ${draft?.id === item.id ? 'selected' : ''}`} type="button" onClick={() => requestOpen(item)} aria-current={draft?.id === item.id ? 'true' : undefined}>
            <strong>{item.name}</strong><span>{item.id}</span>
            <small>{item.enabled ? '已启用' : '已停用'} / {item.mode === 'natural' ? '自然语言' : '结构化步骤'}</small>
            </button>
          </div>)}
          {!cases.length && <p className="empty">{filter ? '没有匹配的用例。' : '还没有用例。点击“新建用例”开始。'}</p>}
        </div>
      </aside>
      <section className="entity-editor" aria-label="用例编辑区">
        {draft ? <>
          <div className="entity-editor-head">
            <button className="entity-back" type="button" onClick={() => setShowDetail(false)}>返回用例列表</button>
            <div className="entity-title-row"><h2>{draft.name || '新用例'}</h2><span className={`edit-state ${isDirty ? 'dirty' : ''}`}>{isDirty ? '有未保存更改' : '已保存'}</span></div>
            <div className="toolbar-actions">
              {source && <button type="button" onClick={() => void loadCase(data.project.cases[draft.id] ?? draft)}>重新载入</button>}
              <button type="button" onClick={toggleYaml}>{yamlMode ? '表单编辑' : 'YAML 查看与编辑'}</button>
            </div>
          </div>
          {yamlMode ? <Field label="用例 YAML"><textarea className="code tall" value={yaml} onChange={(event) => { setYaml(event.target.value); setYamlDirty(true); }}/></Field> : <>
            <section className="editor-section">
              <h3>基本信息</h3>
              <div className="form-grid">
                <Field label="用例 ID"><input disabled={!!source} value={draft.id} onChange={(event) => change({ ...draft, id: event.target.value })}/></Field>
                <Field label="用例名称"><input value={draft.name} onChange={(event) => change({ ...draft, name: event.target.value })}/></Field>
                <Field label="编写方式"><select value={draft.mode} onChange={(event) => switchMode(event.target.value as CaseMode)}><option value="natural">自然语言</option><option value="steps">结构化步骤</option></select></Field>
              </div>
              {draft.mode === 'natural' ? <div className="case-authoring">
                <Field label="操作描述"><textarea value={draft.description} onChange={(event) => change({ ...draft, description: event.target.value })}/></Field>
              </div> : <StepEditor steps={draft.steps} scripts={scripts} onChange={(steps) => change({ ...draft, steps })}/>}

            </section>
            <CaseParameters fields={draft.inputs ?? {}} variables={variables} onChange={inputs => change({ ...draft, inputs })}/>
            <details className="advanced-section">
              <summary>高级设置</summary>
              <div className="form-grid advanced-grid">
                <Field label="用例超时（毫秒）"><input type="number" min="1" value={draft.timeoutMs ?? ''} placeholder="使用项目默认" onChange={(event) => change({ ...draft, timeoutMs: event.target.value ? Number(event.target.value) : undefined })}/></Field>
              </div>
              <div className="checks">
                <label><input type="checkbox" checked={draft.enabled} onChange={(event) => change({ ...draft, enabled: event.target.checked })}/>启用用例</label>
                <label><input type="checkbox" checked={draft.allowReplaySideEffects} onChange={(event) => change({ ...draft, allowReplaySideEffects: event.target.checked })}/>允许诊断修复重新执行操作</label>
                <label><input type="checkbox" checked={draft.logging?.success ?? false} onChange={(event) => change({ ...draft, logging: { success: event.target.checked, failure: draft.logging?.failure ?? true } })}/>记录成功摘要</label>
                <label><input type="checkbox" checked={draft.logging?.failure ?? true} onChange={(event) => change({ ...draft, logging: { success: draft.logging?.success ?? false, failure: event.target.checked } })}/>记录失败摘要</label>
              </div>
              <ScriptRefs label="前置" value={draft.beforeEach} scripts={scripts} onChange={(beforeEach) => change({ ...draft, beforeEach })}/>
              <ScriptRefs label="清理" value={draft.cleanup} scripts={scripts} onChange={(cleanup) => change({ ...draft, cleanup })}/>
            </details>
          </>}
          {isDirty && <p className="draft-note">{dirtyModes.natural && dirtyModes.steps ? '两种编写方式都有未保存草稿；保存当前方式后，需切换并保存另一种方式。' : yamlDirty ? 'YAML 有未保存更改。' : '当前内容已修改，保存后才能运行。'}</p>}
          <div className="editor-footer">
            <span className="path">{source?.path ?? `cases/${draft.id || 'id'}.yaml`}</span>
            <div className="actions">
              {savedId && data.project.cases[savedId] && <button type="button" className="danger" disabled={busy} onClick={() => setDeletion({ cases: [data.project.cases[savedId]!] })}>删除用例</button>}
              <button type="button" disabled={!source || !draft.enabled || isDirty || busy} onClick={() => goNewRun(draft.id)}>运行此用例</button>
              <button className="primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? '正在保存' : '保存用例'}</button>
            </div>
          </div>
        </> : <div className="empty large">选择一个用例，或新建用例。</div>}
      </section>
    </div>
    {deletion && <dialog className="confirm-dialog case-delete-dialog" ref={deleteDialog} aria-labelledby="case-delete-title"
      onCancel={event => { event.preventDefault(); if (!deleting) setDeletion(undefined); }}>
      <h2 id="case-delete-title">删除 {deletion.cases.length} 个用例</h2>
      <ul>{deletion.cases.map(item => <li key={item.id}>{deletion.names?.[item.id] ?? item.name} <small>{item.id}</small></li>)}</ul>
      {isDirty && savedId && deletion.cases.some(item => item.id === savedId) && <p>当前用例的未保存更改也会丢弃。</p>}
      {deletion.error ? <p className="error" role="alert">{deletion.error}</p>
        : !deletion.revision && <p role="status">正在检查用例引用…</p>}
      <div className="actions">
        <button type="button" autoFocus disabled={deleting} onClick={() => setDeletion(undefined)}>取消</button>
        <button type="button" className="danger" disabled={deleting || !deletion.revision || !!deletion.error} onClick={() => void confirmDeletion()}>{deleting ? '正在删除…' : '确认删除'}</button>
      </div>
    </dialog>}
    {pendingTarget && <UnsavedChangesDialog
      title="切换用例前先处理草稿"
      description="当前编辑内容还没有写入项目文件。"
      saveLabel="保存并切换"
      discardLabel="放弃并切换"
      busyLabel="正在保存"
      busy={busy}
      error={dialogError}
      onSave={() => void saveAndSwitch()}
      onDiscard={discardAndSwitch}
      onStay={() => { setPendingTarget(undefined); setDialogError(''); }}
    />}
  </>;
}
