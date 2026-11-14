import { useEffect, useState } from 'react';
import type { CandidateVersion } from '../../../src/domain/recording.js';
import type { VersionSelection } from '../../../src/scripts/versions.js';
import type { Json, ManagedVariables } from '../../../src/domain/definitions.js';
import type { RunResult } from '../../../src/domain/execution.js';
import { api, statusText, type ProjectData, type ScriptRow } from '../api.js';
import { declaredParameters, ValueSource, type ValueChoice } from '../components/InputValues.js';
import { CodeEditor, ScriptDiff } from '../components/ScriptDiff.js';
import { Field, Message } from '../components/Fields.js';

type Operation = 'validate' | 'direct' | 'validated';
type Outcome = { selection: VersionSelection; message: string; runId?: string };
type Draft = { original: string; value: string };
const short = (version: string) => version.slice(0, 16);
const scopeApplies = (row: ScriptRow | undefined, group: string) => group ? row?.activeForGroups.includes(group) : row?.activeStandalone;
const outcomeText = (run: RunResult) => run.errors.join('，') || run.cases.map(item => [statusText[item.status], item.reason].filter(Boolean).join(' · ')).join('，') || '没有可验证结果';

export function Scripts({ data, variables, refresh, initialCase, initialGroup, onDirtyChange }: {
  data: ProjectData;
  variables: ManagedVariables;
  refresh(): Promise<void>;
  initialCase?: string;
  initialGroup?: string;
  onDirtyChange?(dirty: boolean, save?: () => Promise<boolean>): void;
}) {
  const [tab, setTab] = useState<'generated' | 'fixed'>('generated');
  const [rows, setRows] = useState<ScriptRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState('');
  const [caseId, setCaseId] = useState(initialCase ?? '');
  const [group, setGroup] = useState(initialGroup ?? '');
  const [profile, setProfile] = useState('');
  const [overrides, setOverrides] = useState<Record<string, Record<string, ValueChoice>>>({});
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState(false);
  const [batchPicked, setBatchPicked] = useState<Record<string, string>>({});
  const [panel, setPanel] = useState<'details' | 'validation' | 'source'>('details');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [baseVersion, setBaseVersion] = useState('');
  const [baseSource, setBaseSource] = useState('');
  const [fixedFilter, setFixedFilter] = useState('');
  const [fixedPath, setFixedPath] = useState('');
  const [fixedDrafts, setFixedDrafts] = useState<Record<string, Draft & { etag: string | null }>>({});
  const [newPath, setNewPath] = useState('scripts/fixed/new-script.ts');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [savedRuns, setSavedRuns] = useState<Outcome[]>([]);
  const [bindingCheck, setBindingCheck] = useState<{ key: string; values: (string | null)[] }>();
  const [review, setReview] = useState<Exclude<Operation, 'validate'>>();
  const [more, setMore] = useState(false);

  const load = async () => {
    setRows((await api.scripts()).cases);
    setLoaded(true);
  };
  useEffect(() => { void load().catch(cause => setError(cause.message)); }, [data]);
  useEffect(() => {
    let live = true;
    void api.runs().then(runs => {
      if (live) setSavedRuns(runs.flatMap(({ result }) => result?.validation
        ? [{ selection: result.validation, message: outcomeText(result), runId: result.runId }]
        : []));
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  const visibleRows = rows.filter(row => [row.caseId, data.project.cases[row.caseId]?.name].some(value => value?.toLowerCase().includes(filter.trim().toLowerCase())));
  const row = rows.find(item => item.caseId === caseId) ?? visibleRows.find(item => item.versions.length) ?? visibleRows[0];
  const history = [...row?.versions ?? []].reverse();
  const version = history.find(item => item.version === picked[row?.caseId ?? '']) ?? history[0];
  const groupOptions = Object.values(data.project.groups).filter(item => item.enabled && (batch || item.cases.includes(row?.caseId ?? '')));
  const otherScope = group !== '' && !groupOptions.some(item => item.id === group);
  const effectiveGroup = otherScope ? '' : group;
  const fieldsFor = (item: CandidateVersion) => declaredParameters(data.project.cases[item.caseId]?.inputs, item.requiredSecrets);
  const fields = version ? Object.entries(fieldsFor(version)) : [];
  const selectionFor = (item: CandidateVersion): VersionSelection => {
    const input: Record<string, Json> = {};
    const refs: Record<string, string> = {};
    if (!batch) for (const name of Object.keys(fieldsFor(item))) {
      const choice = overrides[item.caseId]?.[name];
      if (choice?.source === 'literal') input[name] = choice.value;
      if (choice?.source === 'variable') refs[name] = choice.name;
    }
    return { caseId: item.caseId, version: item.version,
      ...(effectiveGroup ? { groupId: effectiveGroup } : {}), ...(profile ? { profile } : {}),
      ...(Object.keys(input).length ? { inputs: { [item.caseId]: input } } : {}),
      ...(Object.keys(refs).length ? { inputVariables: { [item.caseId]: refs } } : {}),
    };
  };
  const batchRows = rows.filter(item => !effectiveGroup || data.project.groups[effectiveGroup]?.cases.includes(item.caseId));
  const selections = batch
    ? batchRows.flatMap(item => item.versions.filter(candidate => candidate.version === batchPicked[item.caseId]).map(selectionFor))
    : version ? [selectionFor(version)] : [];
  const inputError = selections.some(item => Object.values(item.inputVariables?.[item.caseId] ?? {}).includes('')) ? '请选择要引用的变量。' : '';
  const bindingKey = JSON.stringify(inputError ? [] : selections);
  const bindings = bindingCheck?.key === bindingKey ? bindingCheck.values : undefined;
  const canRun = !inputError && selections.length > 0 && !!bindings && bindings.length === selections.length && bindings.every(issue => !issue) && !busy;
  const displayActive = scopeApplies(row, effectiveGroup) ? row?.active : undefined;
  const compare = baseVersion || displayActive?.selection.version || version?.version || '';
  const draft = version ? drafts[version.version] : undefined;
  const fixed = fixedDrafts[fixedPath];
  const originalSecrets = version?.requiredSecrets?.join(', ') ?? '';
  const secretText = version ? secretDrafts[version.version] ?? originalSecrets : '';
  const candidateDirty = (draft && draft.value !== draft.original) || secretText !== originalSecrets;
  const dirtyCandidates = new Set(Object.entries(drafts).filter(([, item]) => item.value !== item.original).map(([id]) => id));
  for (const [id, value] of Object.entries(secretDrafts)) {
    const existing = rows.flatMap(row => row.versions).find(candidate => candidate.version === id);
    if (value !== (existing?.requiredSecrets?.join(', ') ?? '')) dirtyCandidates.add(id);
  }
  const dirtyCount = dirtyCandidates.size + Object.values(fixedDrafts).filter(item => item.value !== item.original).length;
  const validationRuns = [...outcomes, ...savedRuns].filter((entry, index, all) =>
    (!version || entry.selection.version === version.version) && (!entry.runId || all.findIndex(item => item.runId === entry.runId) === index));
  const fixedFiles = data.files.filter(file => file.path.startsWith('scripts/fixed/') && file.path.toLowerCase().includes(fixedFilter.trim().toLowerCase()));
  const scopeName = (id?: string) => id ? data.project.groups[id]?.name ?? id : '独立用例';
  const clearMessages = () => { setError(''); setSuccess(''); setReview(undefined); setMore(false); };

  useEffect(() => {
    let live = true;
    const choices = JSON.parse(bindingKey) as VersionSelection[];
    if (choices.length) void api.bindings(choices).then(values => {
      if (live) setBindingCheck({ key: bindingKey, values });
    }).catch(cause => { if (live) setBindingCheck({ key: bindingKey, values: [cause.message] }); });
    return () => { live = false; };
  }, [bindingKey]);

  const sourcePath = version?.sourcePath;
  const comparePath = history.find(item => item.version === compare)?.sourcePath;
  useEffect(() => {
    if (panel !== 'source' || !sourcePath || !version || draft) return;
    let live = true;
    void api.file(sourcePath).then(file => {
      if (live) setDrafts(current => ({ ...current, [version.version]: { original: file.content, value: file.content } }));
    }).catch(cause => { if (live) setError(cause.message); });
    return () => { live = false; };
  }, [panel, sourcePath, version, draft]);
  useEffect(() => {
    if (panel !== 'source' || !comparePath) return;
    let live = true;
    setBaseSource('');
    void api.file(comparePath).then(file => { if (live) setBaseSource(file.content); })
      .catch(cause => { if (live) setError(cause.message); });
    return () => { live = false; };
  }, [panel, comparePath]);

  function selectVersion(item: CandidateVersion) {
    setPicked(current => ({ ...current, [item.caseId]: item.version }));
    setBaseVersion('');
    clearMessages();
  }
  async function operate(operation: Operation) {
    setBusy(true);
    clearMessages();
    try {
      if (operation === 'validate') {
        const results = await api.validate(selections);
        setOutcomes(results.map((run, index) => ({ selection: selections[index]!, message: outcomeText(run),
          ...(run.runId.startsWith('validation-error-') ? {} : { runId: run.runId }) })));
        setSuccess('验证已完成');
      } else {
        const results = await api.activate(selections, operation);
        setOutcomes(results.map(result => ({ selection: result.selection, runId: result.validationRunId,
          message: result.enabled ? '已启用' : result.reason === 'source_changed' ? '用例或脚本依赖已变化' : result.reason ?? '启用失败' })));
        setSuccess(`${results.filter(item => item.enabled).length} 项已启用`);
        await load();
      }
      if (!batch) setPanel('validation');
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function publish(migrate = false): Promise<boolean> {
    if (!version || (!migrate && !draft)) return false;
    setBusy(true);
    clearMessages();
    try {
      const created = migrate ? await api.migrate(selectionFor(version)) : await api.candidate({
        caseId: version.caseId, source: draft!.value, fingerprint: version.fingerprint,
        dependencies: version.dependencies, sourceRunId: version.sourceRunId, mode: version.mode,
        requiredSecrets: [...new Set(secretText.split(/[,，\\s]+/).filter(Boolean))],
      });
      if (!migrate) setDrafts(current => {
        const updated = { ...current, [created.version]: { value: draft!.value, original: draft!.value } };
        if (version.version !== created.version) delete updated[version.version];
        return updated;
      });
      if (!migrate) setSecretDrafts(current => {
        const updated = { ...current };
        delete updated[version.version];
        return updated;
      });
      await load();
      selectVersion(created);
      setSuccess('新候选已保存');
      return true;
    } catch (cause) { setError((cause as Error).message); return false; }
    finally { setBusy(false); }
  }
  async function openFixed(path: string, reload = false) {
    clearMessages();
    if (fixedDrafts[path] && !reload) { setFixedPath(path); return; }
    setBusy(true);
    try {
      const file = await api.file(path);
      setFixedDrafts(current => ({ ...current, [path]: { value: file.content, original: file.content, etag: file.etag } }));
      setFixedPath(path);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function saveFixed(): Promise<boolean> {
    if (!fixed) return false;
    setBusy(true);
    clearMessages();
    try {
      const path = fixed.etag === null ? newPath : fixedPath;
      const saved = await api.saveFile(path, fixed.value, fixed.etag);
      setFixedDrafts(current => {
        const updated = { ...current, [path]: { ...fixed, original: fixed.value, etag: saved.etag } };
        if (path !== fixedPath) delete updated[fixedPath];
        return updated;
      });
      setFixedPath(path);
      setSuccess('固定脚本已保存');
      await refresh();
      return true;
    } catch (cause) { setError((cause as Error).message); return false; }
    finally { setBusy(false); }
  }
  useEffect(() => {
    onDirtyChange?.(dirtyCount > 0, tab === 'fixed' ? saveFixed : () => publish());
  });
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const resultList = (items: Outcome[]) => <ul className="version-results">{items.map((item, index) => <li key={item.runId ?? index}>
    <strong>{item.selection.caseId} · {short(item.selection.version)}</strong>
    <span>{scopeName(item.selection.groupId)} · {item.selection.profile || '默认参数'}</span>
    <span>{item.message}</span>
    {item.runId && <a href={`#runs/${encodeURIComponent(item.runId)}`}>运行报告</a>}
  </li>)}</ul>;
  const actions = <div className="version-actions">
    <button type="button" className="primary" disabled={!canRun} onClick={() => setReview('validated')}>验证成功后启用</button>
    <button type="button" disabled={!canRun} onClick={() => void operate('validate')}>仅验证</button>
    <button type="button" disabled={busy} aria-expanded={more} onClick={() => setMore(!more)}>更多操作</button>
    {more && <div className="version-more">
      <button type="button" disabled={busy || !selections.length} onClick={() => setReview('direct')}>直接启用</button>
      {!batch && version && <button type="button" disabled={busy} onClick={() => void publish(true)}>从原始录制迁移</button>}
    </div>}
  </div>;

  return <div className="script-workbench">
    <div className="page-heading"><h1>脚本与版本</h1>
      <nav className="run-tabs" aria-label="脚本工作区">
        <button type="button" aria-pressed={tab === 'generated'} className={tab === 'generated' ? 'active' : ''} onClick={() => { setTab('generated'); clearMessages(); }}>用例版本</button>
        <button type="button" aria-pressed={tab === 'fixed'} className={tab === 'fixed' ? 'active' : ''} onClick={() => { setTab('fixed'); clearMessages(); }}>固定脚本</button>
      </nav>
    </div>
    <Message error={error} success={success}/>
    {dirtyCount > 0 && <p className="hint">有 {dirtyCount} 份未保存的草稿</p>}
    {tab === 'generated' ? <div className="version-layout">
      <aside className="list-panel version-nav" aria-label="用例列表">
        <Field label="搜索用例"><input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder="名称或 ID"/></Field>
        {visibleRows.map(item => <button type="button" className={`list-row ${row?.caseId === item.caseId ? 'selected' : ''}`} aria-pressed={row?.caseId === item.caseId} key={item.caseId} onClick={() => {
          setCaseId(item.caseId); setBatch(false); setBaseVersion(''); setPanel('details'); clearMessages();
        }}><strong>{data.project.cases[item.caseId]?.name ?? item.caseId}</strong><span>{item.caseId} · {item.versions.length} 个版本</span></button>)}
        {loaded && !visibleRows.length && <p className="empty">没有匹配的用例</p>}
      </aside>
      <div className="version-main">
        <section className="editor-panel version-overview" aria-label="当前版本">
          <div className="section-heading"><h2>{batch ? '批量处理版本' : row ? data.project.cases[row.caseId]?.name ?? row.caseId : '用例版本'}</h2>
            <button type="button" disabled={busy} aria-pressed={batch} onClick={() => { setBatch(!batch); clearMessages(); }}>{batch ? '返回单个用例' : '批量处理'}</button>
          </div>
          <div className="version-options">
            <Field label="执行范围"><select aria-label="执行范围" value={effectiveGroup} disabled={busy} onChange={event => { setGroup(event.target.value); clearMessages(); }}>
              <option value="">独立用例</option>
              {groupOptions.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select></Field>
            <Field label="参数集"><select aria-label="参数集" value={profile} disabled={busy} onChange={event => { setProfile(event.target.value); clearMessages(); }}>
              <option value="">默认参数</option>
              {Object.keys(data.project.inputProfiles ?? {}).map(name => <option key={name}>{name}</option>)}
            </select></Field>
          </div>
          {!batch && <div className={`active-version ${displayActive ? 'is-active' : ''}`}>
            <span>当前生效</span>
            <strong>{displayActive ? short(displayActive.selection.version) : '此范围暂无生效版本'}</strong>
            {displayActive && <span>{displayActive.strategy === 'validated' ? '已验证' : '直接启用'}</span>}
            {!displayActive && row?.active && <small>该用例的活动指针为 {short(row.active.selection.version)} · {scopeName(row.active.selection.groupId)}</small>}
          </div>}
        </section>
        {batch ? <section className="editor-panel version-history" aria-label="批量候选">
          <p className="meta">已选 {selections.length} 个用例</p>
          {batchRows.filter(item => item.versions.length).map(item => <Field key={item.caseId} label={`候选版本 ${item.caseId}`}>
            <select aria-label={`候选版本 ${item.caseId}`} value={batchPicked[item.caseId] ?? ''} disabled={busy} onChange={event => { setBatchPicked(current => ({ ...current, [item.caseId]: event.target.value })); clearMessages(); }}>
              <option value="">选择版本</option>
              {[...item.versions].reverse().map(candidate => <option value={candidate.version} key={candidate.version}>{short(candidate.version)} · {candidate.sourceRunId}</option>)}
            </select>
          </Field>)}
          {bindings?.map((issue, index) => issue && <p className="error meta" key={index}>{issue}</p>)}
          {actions}{resultList(outcomes)}
        </section> : <section className="editor-panel version-history" aria-label="版本历史">
          <h2>版本历史</h2>
          {history.length ? <ul className="version-timeline">{history.map(item => {
            const validation = outcomes.find(result => result.selection.version === item.version) ?? savedRuns.find(result => result.selection.version === item.version);
            return <li key={item.version}>
              <button type="button" className={version?.version === item.version ? 'selected' : ''} aria-pressed={version?.version === item.version} aria-label={`查看版本 ${item.version}`} disabled={busy} onClick={() => selectVersion(item)}>
                <span><strong>{short(item.version)}</strong><small>{item.sourceRunId}</small></span>
                <span>{item.mode === 'hybrid' ? '需要模型' : '纯脚本'}</span>
                <span>{displayActive?.selection.version === item.version ? '当前生效' : validation?.message === '通过' ? '已验证' : validation ? '有验证记录' : '待验证'}</span>
                {item.requiredSecrets?.length ? <small>{item.requiredSecrets.length} 个密钥参数</small> : null}
                <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('zh-CN')}</time>
              </button>
            </li>;
          })}</ul> : <p className="empty">{loaded ? '尚无候选版本。执行用例后可查看生成脚本。' : '正在读取版本…'}</p>}
          {version && <>
            {!!fields.length && <details className="run-case-parameters">
              <summary>覆盖验证参数</summary>
              {fields.map(([name, field]) => <ValueSource key={name} label={name} field={field} variables={variables}
                choice={overrides[version.caseId]?.[name] ?? { source: 'inherit' }} inheritedLabel="沿用参数集或用例默认值"
                onChange={choice => {
                  setOverrides(current => ({ ...current, [version.caseId]: { ...current[version.caseId], [name]: choice } }));
                  clearMessages();
                }}/>) }
            </details>}
            {inputError && <p className="error" role="alert">{inputError}</p>}
            {bindings?.[0] && <p className="version-binding error" role="status">{bindings[0]}</p>}
            {actions}
            <div className="selection-mode" role="group" aria-label="版本详情视图">
              <button type="button" aria-pressed={panel === 'details'} onClick={() => setPanel('details')}>详情</button>
              <button type="button" aria-pressed={panel === 'validation'} onClick={() => setPanel('validation')}>验证记录</button>
              <button type="button" aria-pressed={panel === 'source'} onClick={() => setPanel('source')}>源码与对比</button>
            </div>
            {panel === 'details' && <dl className="version-details">
              <dt>来源运行</dt><dd><a href={`#runs/${encodeURIComponent(version.sourceRunId)}`}>{version.sourceRunId}</a></dd>
              <dt>脚本路径</dt><dd>{version.sourcePath}</dd>
              <dt>依赖脚本</dt><dd>{version.dependencies.length ? version.dependencies.join('，') : '无'}</dd>
              <dt>密钥参数</dt><dd>{version.requiredSecrets?.join('，') || '无新增密钥参数'}</dd>
            </dl>}
            {panel === 'validation' && (validationRuns.length ? resultList(validationRuns) : <p className="empty">此版本还没有验证记录</p>)}
            {panel === 'source' && <section className="version-source" aria-label="候选版本源码与差异">
              <Field label="比较版本"><select aria-label="比较版本" value={compare} onChange={event => setBaseVersion(event.target.value)}>
                {history.map(item => <option value={item.version} key={item.version}>{short(item.version)} · {item.sourceRunId}</option>)}
              </select></Field>
              {draft ? <>
                <CodeEditor label="生成脚本源代码" value={draft.value} onChange={value => setDrafts(current => ({ ...current, [version.version]: { ...draft, value } }))}/>
                <Field label="候选密钥参数名"><input value={secretText} onChange={event => {
                  const value = event.target.value;
                  setSecretDrafts(current => ({ ...current, [version.version]: value }));
                }} placeholder="recordedSecret1, recordedSecret2"/></Field>
                <div className="save-bar"><span>{candidateDirty ? '草稿未保存' : '已读取版本源码'}</span><button type="button" className="primary" disabled={busy || !candidateDirty} onClick={() => void publish()}>保存为新候选</button></div>
                <ScriptDiff before={baseSource} after={draft.value}/>
              </> : <p className="empty">正在读取源码…</p>}
            </section>}
          </>}
        </section>}
        {review && <section className="editor-panel version-review" aria-label="确认启用范围">
          <h2>确认启用范围</h2>
          <ul className="version-results">{selections.map(item => {
            const entry = rows.find(row => row.caseId === item.caseId);
            const old = entry?.active;
            return <li key={item.caseId}><strong>{item.caseId} · {short(item.version)}</strong><span>{scopeName(item.groupId)}</span>
              {old && <span>替换 {short(old.selection.version)} · {[
                ...(entry?.activeStandalone ? [scopeName()] : []), ...(entry?.activeForGroups.map(scopeName) ?? []),
              ].join('、') || scopeName(old.selection.groupId)}</span>}</li>;
          })}</ul>
          <div className="actions"><button type="button" className="primary" disabled={busy || (review === 'validated' && !canRun)} onClick={() => void operate(review)}>{review === 'direct' ? '确认直接启用' : '确认验证并启用'}</button><button type="button" onClick={() => setReview(undefined)}>返回</button></div>
        </section>}
      </div>
    </div> : <div className="version-layout">
      <aside className="list-panel version-nav" aria-label="固定脚本列表">
        <Field label="搜索固定脚本"><input type="search" value={fixedFilter} onChange={event => setFixedFilter(event.target.value)} placeholder="文件名或路径"/></Field>
        {fixedFiles.map(file => <button type="button" className={`list-row ${fixedPath === file.path ? 'selected' : ''}`} aria-pressed={fixedPath === file.path} disabled={busy} key={file.path} onClick={() => void openFixed(file.path)}><strong>{file.path.split('/').at(-1)}</strong><span>{file.path}</span></button>)}
        <button type="button" className="subtle" disabled={busy} onClick={() => {
          const value = 'export default async (ctx, args) => {\n  return null;\n};\n';
          setFixedDrafts(current => ({ ...current, '': current[''] ?? { etag: null, value, original: '' } })); setFixedPath(''); clearMessages();
        }}>新建固定脚本</button>
      </aside>
      <section className="editor-panel version-source" aria-label="固定脚本编辑器">
        {fixed ? <>
          <Field label="固定脚本路径"><input value={fixed.etag === null ? newPath : fixedPath} readOnly={fixed.etag !== null} onChange={event => setNewPath(event.target.value)}/></Field>
          <p className="hint">步骤参数可用 <code>{'${inputs.account}'}</code> 引用输入，脚本通过 <code>args</code> 接收。</p>
          <CodeEditor label="固定脚本源代码" value={fixed.value} onChange={value => setFixedDrafts(current => ({ ...current, [fixedPath]: { ...fixed, value } }))}/>
          <div className="save-bar"><span>{fixed.value === fixed.original ? '已保存' : '草稿未保存'}</span>
            {fixed.etag !== null && <button type="button" disabled={busy} onClick={() => { if (fixed.value === fixed.original || window.confirm('重新载入会丢弃此文件的本地草稿。')) void openFixed(fixedPath, true); }}>重新载入</button>}
            <button type="button" className="primary" disabled={busy || fixed.value === fixed.original} onClick={() => void saveFixed()}>保存固定脚本</button>
          </div>
        </> : <p className="empty">选择或新建固定脚本</p>}
      </section>
    </div>}
  </div>;
}
