import { useEffect, useRef, useState } from 'react';
import { parse, stringify } from 'yaml';
import { GroupSchema, type GroupDefinition } from '../../../src/domain/definitions.js';
import { api, entitySource, entityText, type EntitySource, type ProjectData } from '../api.js';
import { Field, JsonField, Message, ScriptRefs, UnsavedChangesDialog } from '../components/Fields.js';

type PendingTarget = { kind: 'new' } | { kind: 'open'; value: GroupDefinition };
type SaveAction = () => Promise<boolean>;

function blankGroup(): GroupDefinition {
  return { ...GroupSchema.parse({ id: 'new', name: '新分组', cases: [] }), id: '' };
}

export function Groups({ data, refresh, goNewRun, onDirtyChange }: {
  data: ProjectData;
  refresh(): Promise<void>;
  goNewRun(groupId: string): void;
  onDirtyChange?(dirty: boolean, save?: SaveAction): void;
}) {
  const [draft, setDraft] = useState<GroupDefinition>();
  const [source, setSource] = useState<EntitySource>();
  const [yamlMode, setYamlMode] = useState(false);
  const [yaml, setYaml] = useState('');
  const [dirty, setDirty] = useState(false);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<PendingTarget>();
  const [dialogError, setDialogError] = useState('');
  const [deletion, setDeletion] = useState<{ group: { id: string; name: string }; revision?: string; error?: string }>();
  const dirtyRef = useRef(dirty);
  const saveRef = useRef<SaveAction>(async () => false);
  dirtyRef.current = dirty;
  const scripts = data.files.filter((file) => /^scripts\/fixed\/.*\.(ts|js)$/.test(file.path)).map((file) => file.path);

  useEffect(() => onDirtyChange?.(dirty, () => saveRef.current()), [dirty, onDirtyChange]);

  const change = (value: GroupDefinition) => {
    setDraft(value);
    setDirty(true);
    setSuccess('');
  };
  const loadGroup = async (value: GroupDefinition) => {
    setError('');
    try {
      const nextSource = await entitySource(data, 'groups', value.id);
      const parsed = nextSource.content ? parse(nextSource.content) as Record<string, unknown> : undefined;
      const fresh = (nextSource.inline && parsed ? (parsed.groups as Record<string, GroupDefinition>)[value.id] : parsed) as GroupDefinition | undefined;
      const nextDraft = GroupSchema.parse(fresh ?? value);
      setDraft(nextDraft);
      setSource(nextSource);
      setYaml(stringify(nextDraft));
      setYamlMode(false);
      setDirty(false);
      setSuccess('');
      setShowDetail(true);
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const createNow = () => {
    const value = blankGroup();
    setDraft(value);
    setSource(undefined);
    setYaml(stringify(value));
    setYamlMode(false);
    setDirty(false);
    setError('');
    setSuccess('');
    setShowDetail(true);
  };
  const requestCreate = () => {
    if (dirtyRef.current) { setPendingTarget({ kind: 'new' }); setDialogError(''); }
    else createNow();
  };
  const requestOpen = (value: GroupDefinition) => {
    if (draft?.id === value.id) return;
    if (dirtyRef.current) { setPendingTarget({ kind: 'open', value }); setDialogError(''); }
    else void loadGroup(value);
  };
  const reload = () => {
    if (draft?.id) void loadGroup(data.project.groups[draft.id] ?? draft);
  };
  const save = async (): Promise<boolean> => {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      if (document.querySelector('[aria-invalid="true"]')) throw new Error('请先修正 JSON 格式。');
      const value = GroupSchema.parse(yamlMode ? parse(yaml) : draft);
      if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(value.id)) throw new Error('分组 ID 只能使用字母、数字、点、下划线和短横线。');
      const target = source ?? await entitySource(data, 'groups', value.id);
      const content = entityText(target, value);
      const result = await api.saveFile(target.path, content, target.etag);
      setSource({ ...target, etag: result.etag, content });
      setDraft(value);
      setYaml(stringify(value));
      setDirty(false);
      await refresh();
      setSuccess('分组已保存');
      return true;
    } catch (cause) {
      setError((cause as Error).message);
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
    else if (pending?.kind === 'open') await loadGroup(pending.value);
  };
  const saveAndSwitch = async () => {
    const saved = await saveRef.current();
    if (saved && !dirtyRef.current) await performPending();
    else setDialogError('保存失败，请检查错误信息后重试，或放弃更改。');
  };
  const discardAndSwitch = () => {
    setDirty(false);
    onDirtyChange?.(false);
    void performPending();
  };
  const requestDeleteGroup = async () => {
    if (!draft || !source || busy) return;
    setBusy(true);
    setError('');
    try {
      const preview = await api.previewGroupDeletion(draft.id);
      setDeletion(preview);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirmDeleteGroup = async () => {
    if (!deletion?.revision || busy) return;
    setBusy(true);
    try {
      await api.deleteGroup(deletion.group.id, deletion.revision);
      setDeletion(undefined);
      setDraft(undefined);
      setSource(undefined);
      setDirty(false);
      setShowDetail(false);
      onDirtyChange?.(false);
      setSuccess(`已删除分组「${deletion.group.name}」`);
      await refresh();
    } catch (cause) {
      setDeletion({ ...deletion, error: (cause as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const toggleYaml = () => {
    if (!draft) return;
    if (!yamlMode) {
      setYaml(stringify(draft));
      setYamlMode(true);
      return;
    }
    try {
      change(GroupSchema.parse(parse(yaml)));
      setYamlMode(false);
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const groups = Object.values(data.project.groups).filter((item) => `${item.name} ${item.id}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));

  return <>
    <div className="page-heading">
      <div><h1>分组</h1><p>组合用例并控制会话、顺序与并发。</p></div>
      <button className="primary" type="button" onClick={requestCreate}>新建分组</button>
    </div>
    <Message error={error} success={success}/>
    <div className="entity-workspace" data-detail={showDetail && draft ? 'true' : 'false'}>
      <aside className="entity-list-column" aria-label="测试组列表">
        <div className="entity-list-header">
          <Field label="筛选分组"><input aria-label="筛选分组" placeholder="名称或 ID" value={filter} onChange={(event) => setFilter(event.target.value)}/></Field>
          <span className="entity-count">{groups.length} 个分组</span>
        </div>
        <div className="entity-list">
          {groups.map((item) => <button className={`entity-row ${draft?.id === item.id ? 'selected' : ''}`} type="button" key={item.id} onClick={() => requestOpen(item)} aria-current={draft?.id === item.id ? 'true' : undefined}>
            <strong>{item.name}</strong><span>{item.id}</span>
            <small>{item.cases.length} 个用例 / {item.execution === 'serial' ? '串行执行' : `并行，${item.concurrency} 路`}</small>
          </button>)}
          {!groups.length && <p className="empty">{filter ? '没有匹配的分组。' : '还没有分组。先创建用例，再将它们加入分组。'}</p>}
        </div>
      </aside>
      <section className="entity-editor" aria-label="测试组编辑区">
        {draft ? <>
          <div className="entity-editor-head">
            <button className="entity-back" type="button" onClick={() => setShowDetail(false)}>返回分组列表</button>
            <div className="entity-title-row"><h2>{draft.name || '新分组'}</h2><span className={`edit-state ${dirty ? 'dirty' : ''}`}>{dirty ? '有未保存更改' : '已保存'}</span></div>
            <div className="toolbar-actions">
              {source && <button type="button" onClick={reload}>重新载入</button>}
              <button type="button" onClick={toggleYaml}>{yamlMode ? '表单编辑' : 'YAML 查看与编辑'}</button>
              {source && <button type="button" className="danger" disabled={busy} onClick={() => void requestDeleteGroup()}>删除分组</button>}
            </div>
          </div>
          {yamlMode ? <Field label="分组 YAML"><textarea className="code tall" value={yaml} onChange={(event) => { setYaml(event.target.value); setDirty(true); }}/></Field> : <>
            <section className="editor-section">
              <h3>基本信息</h3>
              <div className="form-grid">
                <Field label="分组 ID"><input disabled={!!source} value={draft.id} onChange={(event) => change({ ...draft, id: event.target.value })}/></Field>
                <Field label="分组名称"><input value={draft.name} onChange={(event) => change({ ...draft, name: event.target.value })}/></Field>
                <Field label="会话方式"><select value={draft.session} onChange={(event) => change({ ...draft, session: event.target.value as GroupDefinition['session'] })}><option value="shared">共享登录会话</option><option value="isolated">每个用例独立会话</option></select></Field>
                <Field label="执行顺序"><select value={draft.execution} onChange={(event) => change({ ...draft, execution: event.target.value as GroupDefinition['execution'], concurrency: event.target.value === 'serial' ? 1 : Math.max(2, draft.concurrency) })}><option value="serial">串行</option><option value="parallel">并行</option></select></Field>
                <Field label="组内并发"><input type="number" min="1" disabled={draft.execution === 'serial'} value={draft.concurrency} onChange={(event) => change({ ...draft, concurrency: Number(event.target.value) })}/></Field>
              </div>
              {draft.session === 'shared' && draft.execution === 'parallel' && <p className="warning-note">共享会话与并行用例会同时修改页面状态；确认这些用例可以安全并行。</p>}
              <label className="toggle-row"><input type="checkbox" checked={draft.enabled} onChange={(event) => change({ ...draft, enabled: event.target.checked })}/>启用分组</label>
            </section>
            <section className="editor-section">
              <h3>包含用例 <span className="section-count">{draft.cases.length} 项</span></h3>
              <div className="case-picker">
                {Object.values(data.project.cases).map((item) => <label key={item.id}>
                  <input type="checkbox" aria-label={`加入 ${item.name}`} checked={draft.cases.includes(item.id)} onChange={(event) => change({ ...draft, cases: event.target.checked ? [...draft.cases, item.id] : draft.cases.filter((id) => id !== item.id) })}/>
                  <span><strong>{item.name}</strong><small>{item.id}</small></span>
                </label>)}
                {!Object.keys(data.project.cases).length && <p className="empty">项目中没有可加入的用例。</p>}
              </div>
            </section>
            <details className="advanced-section">
              <summary>高级设置</summary>
              <p className="hint">初始化、每例前置与清理操作都保留在当前分组中。</p>
              <ScriptRefs label="组初始化" value={draft.setup} scripts={scripts} onChange={(setup) => change({ ...draft, setup })}/>
              <ScriptRefs label="每例前置" value={draft.beforeEach} scripts={scripts} onChange={(beforeEach) => change({ ...draft, beforeEach })}/>
              <ScriptRefs label="组收尾" value={draft.teardown} scripts={scripts} onChange={(teardown) => change({ ...draft, teardown })}/>
              <JsonField label="sessionStorage 白名单" value={draft.sessionStorage} onChange={(sessionStorage) => change({ ...draft, sessionStorage: sessionStorage as GroupDefinition['sessionStorage'] })}/>
              <fieldset className="repair-settings">
                <legend>独立诊断与修复</legend>
                <div className="checks">
                  <label><input type="checkbox" checked={draft.repair.enabled} onChange={(event) => change({ ...draft, repair: { ...draft.repair, enabled: event.target.checked } })}/>启用失败诊断与修复</label>
                  <label><input type="checkbox" checked={draft.repair.allowSideEffects} onChange={(event) => change({ ...draft, repair: { ...draft.repair, allowSideEffects: event.target.checked } })}/>允许重新执行原业务操作</label>
                  <label><input type="checkbox" checked={draft.failFast} onChange={(event) => change({ ...draft, failFast: event.target.checked })}/>失败后停止后续用例</label>
                  <label><input type="checkbox" checked={draft.video} onChange={(event) => change({ ...draft, video: event.target.checked })}/>录制视频</label>
                </div>
                <Field label="修复次数上限"><input type="number" min="0" value={draft.repair.maxAttempts} onChange={(event) => change({ ...draft, repair: { ...draft.repair, maxAttempts: Number(event.target.value) } })}/></Field>
                <p className="hint">修复结果独立保留；生成的候选版本仍需人工验证和启用。</p>
              </fieldset>
            </details>
          </>}
          {dirty && <p className="draft-note">分组更改尚未写入项目文件。</p>}
          <div className="editor-footer">
            <span className="path">{source?.path ?? `groups/${draft.id || 'id'}.yaml`}</span>
            <div className="actions">
              <button type="button" disabled={!source || !draft.enabled || dirty || busy} onClick={() => goNewRun(draft.id)}>运行分组</button>
              <button className="primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? '正在保存' : '保存分组'}</button>
            </div>
          </div>
        </> : <div className="empty large">选择一个分组，或新建分组。</div>}
      </section>
    </div>
    {pendingTarget && <UnsavedChangesDialog
      title="切换分组前先处理草稿"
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
    {deletion && <dialog open aria-labelledby="group-deletion-title">
      <h2 id="group-deletion-title">删除分组</h2>
      <p>确定删除分组「{deletion.group.name}」吗？分组内的用例不会被删除。</p>
      {dirty && <p className="hint">当前未保存的分组更改也会丢弃。</p>}
      {deletion.error && <div className="notice error" role="alert">{deletion.error}</div>}
      <div className="dialog-actions">
        <button type="button" disabled={busy} onClick={() => setDeletion(undefined)}>取消</button>
        <button type="button" className="danger" disabled={!deletion.revision || busy} onClick={() => void confirmDeleteGroup()}>{busy ? '正在删除' : '确认删除'}</button>
      </div>
    </dialog>}
  </>;
}
