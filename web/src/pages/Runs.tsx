import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CaseResult, RunRequest, RunResult, RuntimeEvent } from '../../../src/domain/execution.js';
import { APIError, api, eventStream, statusText, type ProjectData, type RunSummary, type ScriptRow } from '../api.js';
import { walkSteps, type CaseDefinition, type Json, type ManagedVariables } from '../../../src/domain/definitions.js';
import { declaredParameters, inputTypes, ValueSource, type ValueChoice } from '../components/InputValues.js';
import { Field, Message } from '../components/Fields.js';

type RunMode = NonNullable<RunRequest['mode']>;
type RunScope = 'groups' | 'standalone';

export function Runs({
  data,
  variables,
  selectedId,
  historyView = false,
  initialCaseId,
  initialGroupId,
  goRun,
}: {
  data: ProjectData;
  variables: ManagedVariables;
  selectedId?: string;
  historyView?: boolean;
  initialCaseId?: string;
  initialGroupId?: string;
  goRun(id: string): void;
}) {
  const enabledCases = useMemo(() => Object.values(data.project.cases).filter((item) => item.enabled), [data.project.cases]);
  const groups = useMemo(() => Object.values(data.project.groups).filter((item) => item.enabled), [data.project.groups]);
  const casesById = useMemo(() => new Map(enabledCases.map((item) => [item.id, item])), [enabledCases]);
  const groupCases = useCallback((groupId: string) => {
    const group = groups.find((item) => item.id === groupId);
    return group?.cases.map((id) => casesById.get(id)).filter((item) => item !== undefined) ?? [];
  }, [groups, casesById]);

  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [run, setRun] = useState<RunResult>();
  const [events, setEvents] = useState<RuntimeEvent[]>([]);
  const [handoffs, setHandoffs] = useState<Awaited<ReturnType<typeof api.handoffs>>['handoffs']>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [mode, setMode] = useState<RunMode>('auto');
  const [headed, setHeaded] = useState(false);
  const [scope, setScope] = useState<RunScope>(initialCaseId && !initialGroupId ? 'standalone' : 'groups');
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>(initialGroupId ? [initialGroupId] : []);
  const [selectedGroupCaseIds, setSelectedGroupCaseIds] = useState<string[]>(() => initialGroupId
    ? groupCases(initialGroupId).map((item) => item.id).filter((id) => id === initialCaseId || !initialCaseId)
    : []);
  const [selectedStandaloneCaseIds, setSelectedStandaloneCaseIds] = useState<string[]>(initialCaseId ? [initialCaseId] : []);

  useEffect(() => {
    if (!initialCaseId && !initialGroupId) return;
    if (initialGroupId) {
      setScope('groups');
      setSelectedGroupIds([initialGroupId]);
      setSelectedGroupCaseIds(groupCases(initialGroupId).map((item) => item.id).filter((id) => id === initialCaseId || !initialCaseId));
    } else if (initialCaseId) {
      setScope('standalone');
      setSelectedStandaloneCaseIds([initialCaseId]);
    }
  }, [initialCaseId, initialGroupId, groupCases]);

  const refreshRuns = useCallback(async () => {
    const values = await api.runs();
    setRuns(values);
    if (selectedId) {
      const found = values.find((item) => item.runId === selectedId);
      if (found?.result) {
        setRun(found.result);
        setError('');
        sessionStorage.removeItem(`pendingRun:${selectedId}`);
      }
      else if (found?.status === 'running') setRun(undefined);
    }
  }, [selectedId]);
  const refreshHandoffs = useCallback(async () => setHandoffs((await api.handoffs()).handoffs), []);

  useEffect(() => {
    void Promise.all([refreshRuns(), refreshHandoffs()]).catch((cause: Error) => setError(cause.message));
  }, [refreshRuns, refreshHandoffs]);

  useEffect(() => {
    if (!selectedId) {
      setRun(undefined);
      setEvents([]);
      return;
    }
    let active = true;
    setRun(undefined);
    setEvents([]);
    setError('');
    const showResult = (result: RunResult) => {
      if (active) {
        setRun(result);
        setError('');
        sessionStorage.removeItem(`pendingRun:${selectedId}`);
      }
    };
    const initialResult = api.run(selectedId).catch(async (cause: unknown) => {
      if (!active || !(cause instanceof APIError) || cause.status !== 404) throw cause;
      // The result endpoint also returns 404 while a known run is in progress.
      const summary = (await api.runs()).find((item) => item.runId === selectedId);
      if (!summary && sessionStorage.getItem(`pendingRun:${selectedId}`) !== '1') throw cause;
      return summary?.result;
    });
    void initialResult.then((value) => { if (value) showResult(value); }).catch((cause: Error) => { if (active) setError(cause.message); });
    const close = eventStream(selectedId, (event) => {
      if (!active) return;
      setEvents((prior) => [...prior, event]);
      void api.run(selectedId).then(showResult).catch(() => undefined);
      void refreshRuns();
      void refreshHandoffs();
    }, () => {
      if (active) void api.run(selectedId).then(showResult).catch(() => undefined);
    });
    return () => { active = false; close(); };
  }, [selectedId, refreshRuns, refreshHandoffs]);

  useEffect(() => {
    if (!selectedId || run) return;
    const timer = setInterval(() => {
      void refreshRuns().catch(() => undefined);
      void refreshHandoffs().catch(() => undefined);
    }, 900);
    return () => clearInterval(timer);
  }, [selectedId, run, refreshRuns, refreshHandoffs]);

  useEffect(() => {
    if (!run || !cancelPending) return;
    setCancelPending(false);
    setNotice(run.cases.some((item) => item.status === 'cancelled') ? '运行已取消，资源清理已完成。' : '运行已结束。');
  }, [run, cancelPending]);

  const toggleGroup = (groupId: string) => {
    const next = selectedGroupIds.includes(groupId)
      ? selectedGroupIds.filter((id) => id !== groupId)
      : [...selectedGroupIds, groupId];
    setSelectedGroupIds(next);
    setScope('groups');
    setSelectedGroupCaseIds(next.length === 1 ? groupCases(next[0]!).map((item) => item.id) : []);
  };
  const toggleCase = (caseId: string, selected: string[], update: (ids: string[]) => void) => {
    update(selected.includes(caseId) ? selected.filter((id) => id !== caseId) : [...selected, caseId]);
  };
  const activeGroupCases = selectedGroupIds.length === 1 ? groupCases(selectedGroupIds[0]!) : [];
  const selectedCount = scope === 'standalone'
    ? selectedStandaloneCaseIds.length
    : selectedGroupIds.length === 1
      ? selectedGroupCaseIds.length
      : selectedGroupIds.reduce((total, id) => total + groupCases(id).length, 0);
  const canStart = !busy && (scope === 'standalone'
    ? selectedStandaloneCaseIds.length > 0
    : selectedGroupIds.length > 0 && selectedGroupIds.every((id) => groupCases(id).length > 0) && selectedCount > 0);

  const [scriptRows, setScriptRows] = useState<ScriptRow[]>([]);
  const [profile, setProfile] = useState('');
  const [overrides, setOverrides] = useState<Record<string, Record<string, ValueChoice>>>({});
  const [dataRows, setDataRows] = useState<Record<string, Record<string, ValueChoice>[]>>({});
  const rootIds = scope === 'standalone' ? selectedStandaloneCaseIds : selectedGroupIds.length === 1
    ? selectedGroupCaseIds : selectedGroupIds.flatMap(id => groupCases(id).map(item => item.id));
  const selectedCases = new Map<string, CaseDefinition>();
  function addCase(id: string) {
    const item = casesById.get(id);
    if (!item || selectedCases.has(id)) return;
    selectedCases.set(id, item);
    if (item.mode === 'steps') for (const step of walkSteps(item.steps)) if (step.type === 'case') addCase(step.ref);
  }
  rootIds.forEach(addCase);
  useEffect(() => {
    if (selectedId || historyView || mode === 'model') return;
    let live = true;
    void api.scripts().then(result => { if (live) setScriptRows(result.cases); }).catch(() => undefined);
    return () => { live = false; };
  }, [data.project.cases, selectedId, historyView, mode]);
  function fieldsFor(item: CaseDefinition) {
    const row = scriptRows.find(entry => entry.caseId === item.id);
    const applies = scope === 'standalone' ? row?.activeStandalone : selectedGroupIds.some(id => row?.activeForGroups.includes(id));
    const active = mode !== 'model' && applies ? row?.versions.find(candidate => candidate.version === row.active?.selection.version) : undefined;
    return declaredParameters(item.inputs, active?.requiredSecrets);
  }
  const rowCase = scope === 'standalone' && selectedStandaloneCaseIds.length === 1 ? casesById.get(selectedStandaloneCaseIds[0]!) : undefined;
  const currentRows = rowCase ? dataRows[rowCase.id] ?? [] : [];
  const updateRows = (rows: Record<string, ValueChoice>[]) => {
    if (rowCase) setDataRows(current => ({ ...current, [rowCase.id]: rows }));
  };

  const start = async () => {
    const request: RunRequest = scope === 'standalone'
      ? { caseIds: selectedStandaloneCaseIds, standalone: true, mode, headed }
      : selectedGroupIds.length === 1
        ? {
          groupIds: selectedGroupIds,
          ...(selectedGroupCaseIds.length === activeGroupCases.length ? {} : { caseIds: selectedGroupCaseIds }),
          mode,
          headed,
        }
        : { groupIds: selectedGroupIds, mode, headed };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (profile) request.profile = profile;
      const literalInputs = new Map<string, Record<string, Json>>();
      const variableInputs = new Map<string, Record<string, string>>();
      for (const [id, definition] of selectedCases) {
        for (const [name, choice] of Object.entries(overrides[id] ?? {})) {
          if (!Object.hasOwn(fieldsFor(definition), name) || choice.source === 'inherit') continue;
          if (choice.source === 'literal') literalInputs.set(id, { ...literalInputs.get(id), [name]: choice.value });
          else if (choice.name) variableInputs.set(id, { ...variableInputs.get(id), [name]: choice.name });
          else throw new Error(`请选择用例 ${id} 的参数 ${name} 所引用的变量。`);
        }
      }
      if (literalInputs.size) request.inputs = Object.fromEntries(literalInputs);
      if (variableInputs.size) request.inputVariables = Object.fromEntries(variableInputs);
      if (rowCase && currentRows.length) {
        const fields = fieldsFor(rowCase);
        const rowVariables: Record<string, string>[] = [];
        const rows = currentRows.map((row, index) => {
          const inputs: Record<string, Json> = {};
          const refs: Record<string, string> = {};
          for (const [name, choice] of Object.entries(row)) {
            if (!Object.hasOwn(fields, name)) continue;
            if (choice.source === 'literal') inputs[name] = choice.value;
            if (choice.source === 'variable') {
              if (!choice.name) throw new Error(`请选择第 ${index + 1} 行参数 ${name} 所引用的变量。`);
              refs[name] = choice.name;
            }
          }
          rowVariables.push(refs);
          return inputs;
        });
        request.rows = { [rowCase.id]: rows };
        if (rowVariables.some(refs => Object.keys(refs).length)) request.rowVariables = { [rowCase.id]: rowVariables };
      }
      const value = await api.start(request);
      sessionStorage.setItem(`pendingRun:${value.runId}`, '1');
      goRun(value.runId);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pageTitle = selectedId ? '运行详情' : historyView ? '运行记录' : '运行测试';
  return <div className="runs-page">
    <div className="page-heading">
      <div>
        <h1>{pageTitle}</h1>
        <p>{selectedId ? '查看执行状态、证据与修复尝试。' : historyView ? '打开运行结果或回到新的测试流程。' : '选择本次测试范围，再配置执行方式。'}</p>
      </div>
      {!selectedId && <nav className="run-tabs" aria-label="运行工作区">
        <a href="#runs/new" aria-current={!historyView ? 'page' : undefined} className={!historyView ? 'active' : ''}>新建运行</a>
        <a href="#runs/history" aria-current={historyView ? 'page' : undefined} className={historyView ? 'active' : ''}>运行记录{runs.length ? ` (${runs.length})` : ''}</a>
      </nav>}
    </div>
    <Message error={error} success={notice}/>

    {selectedId ? <>
      {run ? <RunDetail run={run} events={events} cancelPending={cancelPending} handoffs={handoffs.filter((item) => item.runId === selectedId && item.status === 'waiting')} setCancelPending={setCancelPending} setNotice={setNotice} setError={setError} refreshHandoffs={refreshHandoffs}/>
        : <section className="run-detail-loading">
          <div className="toolbar"><strong>运行 {selectedId}</strong><span className="status pending">运行中</span><button className="danger" disabled={cancelPending} onClick={async () => { setCancelPending(true); setNotice('已请求停止，正在等待用例取消与资源清理。'); try { await api.cancel(selectedId); } catch (cause) { setCancelPending(false); setError((cause as Error).message); } }}>停止运行</button></div>
          <p>运行状态会在用例结束和清理完成后更新。</p>
        </section>}
    </> : historyView ? <div className="run-history">
      <section className="run-history-list" aria-label="运行记录">
        {runs.map((item) => <RunRow key={item.runId} item={item} selected={false} onClick={() => goRun(item.runId)}/>)}
        {!runs.length && <p className="empty">尚无运行记录。完成一次运行后，结果会显示在这里。</p>}
      </section>
    </div> : <>
      <div className="run-context"><span>测试目标</span><strong title={data.project.baseURL}>{data.project.baseURL}</strong><span className="run-selection-count">已选 {selectedCount} 个用例</span></div>
      <div className="run-setup">
        <section className="run-selection" aria-labelledby="run-selection-title">
          <div className="section-heading"><div><h2 id="run-selection-title">选择测试范围</h2><p>一次运行可覆盖多个测试组，或独立执行指定用例。</p></div></div>
          <div className="selection-mode" role="group" aria-label="测试范围类型">
            <button type="button" className={scope === 'groups' ? 'active' : ''} aria-pressed={scope === 'groups'} onClick={() => setScope('groups')}>测试组</button>
            <button type="button" className={scope === 'standalone' ? 'active' : ''} aria-pressed={scope === 'standalone'} onClick={() => setScope('standalone')}>独立用例</button>
          </div>

          {scope === 'groups' ? <>
            {groups.length ? <div className="run-option-list">
              {groups.map((group) => {
                const count = groupCases(group.id).length;
                return <label className="run-option" key={group.id}>
                  <input type="checkbox" aria-label={`选择测试组 ${group.name}`} disabled={!count} checked={selectedGroupIds.includes(group.id)} onChange={() => toggleGroup(group.id)}/>
                  <span className="run-option-copy"><strong>{group.name}</strong><small>{group.id}</small></span>
                  <span className="run-option-meta">{count} 个启用用例</span>
                </label>;
              })}
            </div> : <p className="empty">还没有启用的测试组。可以选择独立用例运行。</p>}
            {selectedGroupIds.length === 1 && <fieldset className="run-case-filter">
              <legend>本次包含用例</legend>
              {activeGroupCases.map((item) => <label className="run-option run-case-option" key={item.id}>
                <input type="checkbox" aria-label={`选择用例 ${item.name}`} checked={selectedGroupCaseIds.includes(item.id)} onChange={() => toggleCase(item.id, selectedGroupCaseIds, setSelectedGroupCaseIds)}/>
                <span className="run-option-copy"><strong>{item.name}</strong><small>{item.id}</small></span>
              </label>)}
              {!activeGroupCases.length && <p className="empty">该测试组内没有启用的用例。</p>}
            </fieldset>}
            {selectedGroupIds.length > 1 && <p className="hint">选择了多个测试组，将运行这些组内的全部启用用例。</p>}
          </> : <>
            {enabledCases.length ? <div className="run-option-list">
              {enabledCases.map((item) => <label className="run-option" key={item.id}>
                <input type="checkbox" aria-label={`选择独立用例 ${item.name}`} checked={selectedStandaloneCaseIds.includes(item.id)} onChange={() => toggleCase(item.id, selectedStandaloneCaseIds, setSelectedStandaloneCaseIds)}/>
                <span className="run-option-copy"><strong>{item.name}</strong><small>{item.id}</small></span>
                <span className="run-option-meta">{item.mode === 'natural' ? '自然语言' : '结构化步骤'}</span>
              </label>)}
            </div> : <p className="empty">还没有启用的用例。</p>}
          </>}
        </section>

        <section className="run-config" aria-labelledby="run-config-title">
          <div className="section-heading"><div><h2 id="run-config-title">运行配置</h2><p>配置仅作用于本次运行，不会修改项目设置。</p></div></div>
          <fieldset className="run-mode-fieldset">
            <legend>运行方式</legend>
            <div className="run-mode-options" role="group" aria-label="运行方式">
              <button type="button" aria-label="自动" aria-pressed={mode === 'auto'} className={mode === 'auto' ? 'active' : ''} onClick={() => setMode('auto')}><strong>自动</strong><small>优先使用已启用脚本</small></button>
              <button type="button" aria-label="模型执行" aria-pressed={mode === 'model'} className={mode === 'model' ? 'active' : ''} onClick={() => setMode('model')}><strong>模型执行</strong><small>由模型理解并执行步骤</small></button>
              <button type="button" aria-label="仅回放" aria-pressed={mode === 'replay'} className={mode === 'replay' ? 'active' : ''} onClick={() => setMode('replay')}><strong>仅回放</strong><small>只执行已启用脚本</small></button>
            </div>
          </fieldset>
          <label className="run-headed-option"><input type="checkbox" aria-label="显示浏览器" checked={headed} onChange={(event) => setHeaded(event.target.checked)}/><span><strong>显示浏览器窗口</strong><small>运行时打开可见浏览器，便于观察或处理登录。</small></span></label>
          <div className="run-parameters">
            <Field label="参数集"><select value={profile} onChange={event => setProfile(event.target.value)}>
              <option value="">默认参数</option>
              {Object.keys(data.project.inputProfiles ?? {}).map(name => <option key={name}>{name}</option>)}
            </select></Field>
            {[...selectedCases.values()].filter(item => Object.keys(fieldsFor(item)).length).map(item => <details className="run-case-parameters" key={item.id} open={selectedCases.size === 1 || undefined}>
              <summary>{item.name}的运行参数</summary>
              {Object.entries(fieldsFor(item)).map(([name, field]) => <div className="run-parameter" key={name}>
                <strong>{name}</strong><span className="meta">{[inputTypes[field.type], field.required ? '必填' : '选填', field.secret ? '敏感' : undefined].filter(Boolean).join(' / ')}</span>
                <ValueSource label={`${item.id} · ${name}`} field={field} variables={variables}
                  choice={overrides[item.id]?.[name] ?? { source: 'inherit' }}
                  inheritedLabel={profile ? '沿用参数集或用例默认值' : field.defaultVariable ? `沿用变量 ${field.defaultVariable}` : field.default !== undefined && (typeof field.default !== 'object') ? `沿用默认值 ${String(field.default)}` : '沿用用例设置'}
                  onChange={choice => setOverrides(current => ({ ...current, [item.id]: { ...current[item.id], [name]: choice } }))}/>
              </div>)}
            </details>)}
            {rowCase && Object.keys(fieldsFor(rowCase)).length > 0 && <details className="run-case-parameters">
              <summary>按数据行独立执行</summary>
              <p className="hint">每行在独立浏览器会话中运行，可单独覆盖参数。</p>
              {currentRows.map((row, index) => <fieldset className="parameter-card" key={index}>
                <legend>第 {index + 1} 行</legend>
                {Object.entries(fieldsFor(rowCase)).map(([name, field]) => <ValueSource
                  key={name} label={`第 ${index + 1} 行 · ${name}`} field={field} variables={variables}
                  choice={row[name] ?? { source: 'inherit' }} inheritedLabel="沿用本次运行设置"
                  onChange={choice => updateRows(currentRows.map((values, i) => i === index ? { ...values, [name]: choice } : values))}/>)}
                <button type="button" className="subtle" onClick={() => updateRows(currentRows.filter((_, i) => i !== index))}>移除此行</button>
              </fieldset>)}
              <button type="button" onClick={() => updateRows([...currentRows, {}])}>添加数据行</button>
            </details>}
          </div>
          <div className="run-start-bar">
            <span>{selectedCount ? `即将运行 ${selectedCount} 个用例` : '先选择至少一个测试组或用例'}</span>
            <button className="primary" type="button" disabled={!canStart} onClick={() => void start()}>开始运行</button>
          </div>
        </section>
      </div>
    </>}

    {selectedId && <section className="run-history-mini" aria-label="最近运行">
      <div className="section-heading"><h2>最近运行</h2><a href="#runs/history">查看全部</a></div>
      {runs.slice(0, 5).map((item) => <RunRow key={item.runId} item={item} selected={item.runId === selectedId} onClick={() => goRun(item.runId)}/>)}
    </section>}
  </div>;
}

function RunRow({ item, selected, onClick }: { item: RunSummary; selected: boolean; onClick(): void }) {
  const passed = item.result?.cases.filter((value) => value.status === 'passed').length ?? 0;
  const failed = item.result?.cases.filter((value) => value.status !== 'passed').length ?? 0;
  return <button type="button" className={`run-history-row ${selected ? 'selected' : ''}`} aria-current={selected ? 'true' : undefined} onClick={onClick}>
    <span className={`status ${item.status === 'running' ? 'pending' : item.result && failed === 0 ? 'passed' : ''}`}>{item.status === 'running' ? '运行中' : '已完成'}</span>
    <strong>{item.runId}</strong>
    <span>{item.result ? `${passed} 通过 / ${failed} 未通过` : '打开运行详情'}</span>
    <small>{item.result?.cases.length ?? 0} 个用例</small>
  </button>;
}

function RunDetail({
  run,
  events,
  cancelPending,
  handoffs,
  setCancelPending,
  setNotice,
  setError,
  refreshHandoffs,
}: {
  run: RunResult;
  events: RuntimeEvent[];
  cancelPending: boolean;
  handoffs: Awaited<ReturnType<typeof api.handoffs>>['handoffs'];
  setCancelPending(value: boolean): void;
  setNotice(value: string): void;
  setError(value: string): void;
  refreshHandoffs(): Promise<void>;
}) {
  const cases = run.cases;
  const failed = cases.filter((item) => item.status !== 'passed').length;
  return <div className="run-detail">
    <section className="run-result">
      <div className="toolbar"><strong>运行 {run.runId}</strong><div className="report-links">
        <a href={`/api/runs/${encodeURIComponent(run.runId)}/reports/html`}>HTML 报告</a>
        <a href={`/api/runs/${encodeURIComponent(run.runId)}/reports/json`}>JSON</a>
        <a href={`/api/runs/${encodeURIComponent(run.runId)}/reports/junit`}>JUnit</a>
      </div></div>
      <div className="run-summary"><div><strong>{cases.length}</strong><span>原始用例</span></div><div><strong className={failed ? 'error' : 'success'}>{failed}</strong><span>未通过</span></div><div><strong>{run.repairs?.length ?? 0}</strong><span>独立修复</span></div></div>
      {run.errors.map((value, index) => <p role="alert" className="notice error" key={index}>{value}</p>)}
      {cases.map((item) => <CasePanel key={item.executionId} item={item} runId={run.runId} repairs={(run.repairs ?? []).filter((repair) => repair.originalExecutionId === item.executionId)}/>)}
      {run.groupIssues.map((issue, index) => <div className="notice error" key={index}>{issue.groupId} / {issue.phase}：{issue.message}</div>)}
    </section>
    {handoffs.map((item) => <section className="section handoff-panel" key={item.id}>
      <h2>等待人工接管</h2><p>{item.reason}</p><p className="meta">本机浏览器页签：{item.pageId} / 执行 {item.executionId}</p>
      <div className="actions">
        <button className="primary" type="button" onClick={async () => { try { await api.handoff(item.id, 'resume'); setNotice('已请求继续，等待执行结果。'); await refreshHandoffs(); } catch (cause) { setError((cause as Error).message); } }}>继续执行</button>
        <button className="danger" type="button" onClick={async () => { try { await api.handoff(item.id, 'cancel'); setNotice('已请求取消接管步骤。'); await refreshHandoffs(); } catch (cause) { setError((cause as Error).message); } }}>取消此步骤</button>
      </div>
    </section>)}
    <section className="run-events">
      <div className="section-heading"><div><h2>运行事件</h2><p>按时间查看执行过程和系统反馈。</p></div></div>
      <ol className="timeline">{events.map((event) => <li key={`${event.runId}-${event.seq}`}><span className="seq">{event.seq}</span><time>{new Date(event.at).toLocaleTimeString('zh-CN')}</time><div><strong>{event.type}</strong><pre>{JSON.stringify(event.data)}</pre></div></li>)}</ol>
      {!events.length && <p className="empty">暂无实时事件。</p>}
    </section>
  </div>;
}

function CasePanel({ item, runId, repairs }: { item: CaseResult; runId: string; repairs: NonNullable<RunResult['repairs']> }) {
  return <section className="section run-case-result">
    <div className="toolbar"><strong>{item.caseId} / {item.groupId || '独立运行'}</strong><span className={`status ${item.status}`}>原始回归：{statusText[item.status]}</span><span className="meta">{item.mode} / {item.executionId}</span></div>
    {item.reason && <p className="error">{item.reason}</p>}
    <p className="meta">调用 {item.modelCalls} 次 / 输入 {item.usage.inputTokens ?? '未知'} tokens / 输出 {item.usage.outputTokens ?? '未知'} tokens / 主动 {item.activeMs} ms / 人工等待 {item.handoffMs} ms</p>
    <p className="meta">清理：{item.cleanup.status}{item.cleanup.errors.length ? ` / ${item.cleanup.errors.join('；')}` : ''}</p>
    {item.executionSummary && <><h3>执行摘要</h3><ol>{item.executionSummary.map((step) => <li key={step.seq}>{step.purpose}：{step.result}{step.reason && ` / ${step.reason}`}{step.fixSuggestion && ` / 建议：${step.fixSuggestion}`}</li>)}</ol></>}
    {item.assertions.map((assertion, index) => <p className="meta" key={index}>断言 {index + 1}：{statusText[assertion.status === 'passed' ? 'passed' : assertion.status === 'failed' ? 'failed' : 'pending']} / {JSON.stringify(assertion.evidence)}</p>)}
    {item.rowIndex !== undefined && <p className="meta">输入数据第 {item.rowIndex} 行</p>}
    {!!item.iterations?.length && <details className="run-iterations">
      <summary>迭代与子用例结果（{item.iterations.length}）</summary>
      {item.iterations.map((row, index) => <details key={`${row.step}-${index}`}>
        <summary><strong>{row.step}{row.label ? ` · ${row.label}` : ''}{row.caseId ? ` · ${row.caseId}` : ''}</strong><span className={`status ${row.status}`}>{statusText[row.status]}</span>{row.activeMs !== undefined && <small>{row.activeMs} ms</small>}</summary>
        {row.reason && <p className="error">{row.reason}</p>}
        {row.assertions?.map((assertion, offset) => <p className="meta" key={offset}>{statusText[assertion.status]} · {JSON.stringify(assertion.evidence)}</p>)}
      </details>)}
    </details>}
    <div className="artifact-links">{item.artifacts.map((artifact) => <a key={artifact} href={`/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifact.split(/[\\/]/).at(-1)!.replace(/\.[^.]+$/, ''))}`}>{artifact}</a>)}</div>
    {repairs.map((repair, index) => <article className="repair-row" key={index}><strong>独立修复尝试</strong><p>诊断：{JSON.stringify(repair.diagnosis)}</p>{repair.reason && <p>{repair.reason}</p>}{repair.attempt && <><span className={`status ${repair.attempt.status}`}>{statusText[repair.attempt.status]}</span><span className="meta"> {repair.attempt.executionId} / 父执行 {repair.attempt.parentExecutionId}</span><p>模型调用 {repair.attempt.modelCalls} 次，输入 {repair.attempt.usage.inputTokens ?? '未知'} / 输出 {repair.attempt.usage.outputTokens ?? '未知'}</p></>}{repair.candidate && <p>候选版本 {repair.candidate.version}，待人工启用</p>}</article>)}
  </section>;
}
