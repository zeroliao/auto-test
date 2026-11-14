import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type VariableData, type ProjectData } from './api.js';
import { Cases } from './pages/CaseLibrary.js';
import { Groups } from './pages/GroupLibrary.js';
import { Scripts } from './pages/Scripts.js';
import { Runs } from './pages/Runs.js';
import { Variables } from './pages/Variables.js';
import { Settings } from './pages/Settings.js';
import { Message, UnsavedChangesDialog } from './components/Fields.js';

const pages = { runs: '运行测试', cases: '用例', groups: '分组', scripts: '脚本与版本', variables: '变量管理', settings: '项目设置' };
type PageId = keyof typeof pages;
type SaveAction = () => Promise<boolean>;

export function App() {
  const [data, setData] = useState<ProjectData>();
  const [variableData, setVariableData] = useState<VariableData>({ variables: {}, etag: null });
  const [error, setError] = useState('');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string>();
  const [navigationError, setNavigationError] = useState('');
  const [navigationBusy, setNavigationBusy] = useState(false);
  const saveAction = useRef<SaveAction | undefined>(undefined);
  const dirty = useRef(false);
  const routeLocation = useRef(window.location.hash.slice(1) || 'runs');
  const [location, setLocation] = useState(routeLocation.current);
  const [pageId, ...routeParts] = location.split('/');
  const page = pageId && pageId in pages ? pageId as PageId : 'runs';
  const route = routeParts.join('/');
  const [routePath = '', routeQuery = ''] = route.split('?');
  const params = new URLSearchParams(routeQuery);
  const selectedRun = page === 'runs' && routePath && routePath !== 'new' && routePath !== 'history' ? decodeURIComponent(routePath) : undefined;
  const historyView = page === 'runs' && routePath === 'history';
  const initialCaseId = page === 'runs' && routePath === 'new' ? params.get('caseId') ?? undefined : undefined;
  const initialGroupId = page === 'runs' && routePath === 'new' ? params.get('groupId') ?? undefined : undefined;

  const refresh = async () => {
    const [project, variables] = await Promise.all([api.project(), api.variables()]);
    setData(project);
    setVariableData(variables);
    setError('');
  };

  useEffect(() => {
    void refresh().catch((cause: Error) => setError(cause.message));
    const update = () => {
      const next = window.location.hash.slice(1) || 'runs';
      if (dirty.current && next !== routeLocation.current) {
        setPendingNavigation(next);
        window.location.hash = routeLocation.current;
        return;
      }
      routeLocation.current = next;
      setLocation(next);
    };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedChanges]);

  const updateDirty = useCallback((value: boolean, save?: SaveAction) => {
    dirty.current = value;
    saveAction.current = save;
    setHasUnsavedChanges(value);
  }, []);
  const finishNavigation = (next: string) => {
    dirty.current = false;
    saveAction.current = undefined;
    routeLocation.current = next;
    setHasUnsavedChanges(false);
    setPendingNavigation(undefined);
    setNavigationError('');
    window.location.hash = next;
  };
  const navigate = (next: string) => {
    if (dirty.current) {
      setPendingNavigation(next);
      setNavigationError('');
      return;
    }
    finishNavigation(next);
  };
  const goRun = (id: string) => navigate(`runs/${id}`);
  const goNewRun = (selection: { caseId?: string; groupId?: string }) => {
    const query = new URLSearchParams(selection).toString();
    navigate(`runs/new${query ? `?${query}` : ''}`);
  };
  const saveAndNavigate = async () => {
    if (!pendingNavigation || !saveAction.current) return;
    setNavigationBusy(true);
    try {
      const saved = await saveAction.current();
      if (saved && !dirty.current) finishNavigation(pendingNavigation);
      else setNavigationError('仍有草稿未保存。请切回相应编写方式保存，或选择放弃更改。');
    } finally { setNavigationBusy(false); }
  };
  const retry = () => { void refresh().catch((cause: Error) => setError(cause.message)); };
  const saveAndRefresh = async () => {
    if (!saveAction.current) return;
    setNavigationBusy(true);
    try {
      const saved = await saveAction.current();
      if (saved && !dirty.current) {
        setPendingNavigation(undefined);
        setNavigationError('');
        retry();
      } else setNavigationError('仍有草稿未保存。请保存后重试，或放弃更改。');
    } finally { setNavigationBusy(false); }
  };
  const discardAndRefresh = () => {
    dirty.current = false;
    saveAction.current = undefined;
    setHasUnsavedChanges(false);
    setPendingNavigation(undefined);
    setNavigationError('');
    retry();
  };

  return <div className="workspace">
    <aside className="navigation">
      <a className="brand" href="#runs" onClick={(event) => { event.preventDefault(); navigate('runs'); }}>
        <span className="brand-mark" aria-hidden="true">AT</span>
        <span className="brand-name">AutoTest<small>测试工作台</small></span>
      </a>
      <nav aria-label="主导航">
        {Object.entries(pages).map(([id, name]) => <a
          href={`#${id}`}
          className={page === id ? 'active' : ''}
          aria-current={page === id ? 'page' : undefined}
          key={id}
          onClick={(event) => { event.preventDefault();
            if (id === 'scripts' && (initialCaseId || initialGroupId)) navigate(`scripts/workspace?${params}`);
            else navigate(id);
          }}
        ><span>{name}</span></a>)}
      </nav>
      <div className="local-badge"><i aria-hidden="true"/>本机项目</div>
    </aside>
    <div className="main-area">
      <header className="topbar">
        <span className="workspace-label">项目工作区</span>
        <span className="base-url" title={data?.project.baseURL}>{data?.project.baseURL ?? '正在读取项目'}</span>
        <button className="refresh-button" type="button" onClick={() => { if (!dirty.current) retry(); else setPendingNavigation('refresh'); }}>刷新</button>
      </header>
      <main>
        {error && <Message error={error} />}
        {!data ? <p className="empty">{error ? '请检查项目配置后重新载入。' : '正在读取项目…'}</p>
          : page === 'cases' ? <Cases data={data} variables={variableData.variables} refresh={refresh} goNewRun={(caseId) => goNewRun({ caseId })} onDirtyChange={updateDirty}/>
          : page === 'groups' ? <Groups data={data} refresh={refresh} goNewRun={(groupId) => goNewRun({ groupId })} onDirtyChange={updateDirty}/>
          : page === 'scripts' ? <Scripts data={data} variables={variableData.variables} refresh={refresh} initialCase={params.get('caseId') ?? undefined} initialGroup={params.get('groupId') ?? undefined} onDirtyChange={updateDirty}/>
          : page === 'runs' ? <Runs data={data} variables={variableData.variables} selectedId={selectedRun} historyView={historyView} initialCaseId={initialCaseId} initialGroupId={initialGroupId} goRun={goRun}/>
          : page === 'variables' ? <Variables data={variableData} onChange={setVariableData} onDirtyChange={updateDirty}/>
          : <Settings data={data} refresh={refresh}/>}
      </main>
    </div>
    {pendingNavigation && pendingNavigation !== 'refresh' && <UnsavedChangesDialog
      title="未保存的更改"
      description="当前编辑内容还没有写入项目文件。"
      saveLabel="保存并离开"
      discardLabel="放弃更改"
      busyLabel="正在保存"
      busy={navigationBusy}
      error={navigationError}
      onSave={() => void saveAndNavigate()}
      onDiscard={() => finishNavigation(pendingNavigation)}
      onStay={() => { setPendingNavigation(undefined); setNavigationError(''); }}
    />}
    {pendingNavigation === 'refresh' && <UnsavedChangesDialog
      title="尚有未保存的更改"
      description="重新读取项目会清除当前编辑内容。"
      saveLabel="保存并刷新"
      discardLabel="放弃并刷新"
      busyLabel="正在保存"
      busy={navigationBusy}
      error={navigationError}
      onSave={() => void saveAndRefresh()}
      onDiscard={discardAndRefresh}
      onStay={() => setPendingNavigation(undefined)}
    />}
  </div>;
}
