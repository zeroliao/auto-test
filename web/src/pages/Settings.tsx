import { useEffect, useState } from 'react';
import { parse, stringify } from 'yaml';
import { ProjectSchema, type ProjectDefinition } from '../../../src/domain/definitions.js';
import { api, type ProjectData } from '../api.js';
import { JsonField, Field, Message } from '../components/Fields.js';

export function Settings({ data, refresh }: { data: ProjectData; refresh(): Promise<void> }) {
  const [draft, setDraft] = useState<ProjectDefinition>(structuredClone(data.project));
  const [modelsText, setModelsText] = useState('');
  const [yamlMode, setYamlMode] = useState(false);
  const [yaml, setYaml] = useState('');
  const [path, setPath] = useState('autotest.yaml');
  const [etag, setEtag] = useState<string | null>(null);
  const [modelId, setModelId] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [configReady, setConfigReady] = useState(false);

  useEffect(() => {
    setConfigReady(false);
    setDraft(structuredClone(data.project));
    setModelsText(stringify(data.project.models));
    const file = data.files.find((item) => item.path === 'autotest.config.ts')
      ?? data.files.find((item) => /^autotest\.ya?ml$/.test(item.path));
    if (!file) {
      setConfigReady(true);
      return;
    }
    setPath(file.path);
    void api.file(file.path).then((value) => {
      setEtag(value.etag);
      setYaml(value.content);
      setConfigReady(true);
    }).catch((cause: Error) => {
      setError(cause.message);
      setConfigReady(true);
    });
  }, [data]);

  const configured = data.localConfiguration.modelKeysConfigured;
  const defaultModelId = draft.defaultModel ?? Object.keys(draft.models)[0] ?? '';
  const modelRoutes = {
    text: draft.modelRoutes?.text ?? defaultModelId,
    vision: draft.modelRoutes?.vision ?? draft.modelRoutes?.text ?? defaultModelId,
  };
  const tsConfig = path.endsWith('.ts');

  const reloadConfig = async () => {
    try {
      const value = await api.file(path);
      setEtag(value.etag);
      setYaml(value.content);
      if (!tsConfig) {
        const raw = parse(value.content) as Record<string, unknown>;
        const models = { ...data.project.models, ...(raw.models as ProjectDefinition['models'] | undefined) };
        const project = ProjectSchema.parse({ ...data.project, ...raw, models, root: data.project.root, cases: data.project.cases, groups: data.project.groups });
        setDraft(project);
        setModelsText(stringify(project.models));
      }
      setError('');
      setSuccess('配置已重新载入');
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const saveSettings = async () => {
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      let content = yaml;
      if (tsConfig) {
        const saved = await api.settings({ path, content, expectedEtag: etag });
        setEtag(saved.etag ?? etag);
      } else {
        const original = parse(yaml) as Record<string, unknown>;
        if (!original || typeof original !== 'object' || Array.isArray(original)) throw new Error('项目配置必须是映射对象。');
        let next: Record<string, unknown>;
        if (yamlMode) {
          next = original;
          ProjectSchema.parse({ ...data.project, ...next, root: data.project.root, cases: data.project.cases, groups: data.project.groups });
        } else {
          next = {
            ...original,
            baseURL: draft.baseURL,
            models: parse(modelsText),
            defaultModel: draft.defaultModel,
            modelRoutes,
            maxGroups: draft.maxGroups,
            maxCases: draft.maxCases,
            timeouts: draft.timeouts,
            repair: draft.repair,
            inputProfiles: draft.inputProfiles,
          };
          ProjectSchema.parse({ ...data.project, ...next, root: data.project.root, cases: data.project.cases, groups: data.project.groups });
        }
        content = stringify(next);
        const saved = await api.settings({ path, content, expectedEtag: etag });
        setEtag(saved.etag ?? etag);
      }
      setYaml(content);
      await refresh();
      setSuccess('项目设置已保存');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const [inputAlias, setInputAlias] = useState('');
  const [inputSecret, setInputSecret] = useState('');
  async function saveExecutionSecret(remove = false) {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api.inputSecret(inputAlias, remove ? undefined : inputSecret);
      setInputSecret('');
      setSuccess(remove ? '用例密钥已删除' : '用例密钥已保存');
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  const saveKey = async (remove = false) => {
    if (!modelId || (!remove && !secret.trim())) {
      setError('选择模型并输入密钥。');
      return;
    }
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await api.settings({ modelId, ...(remove ? { deleteKey: true } : { apiKey: secret }) });
      setSecret('');
      await refresh();
      setSuccess(remove ? '本地密钥已删除' : '密钥已更新');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleYamlMode = () => {
    setError('');
    try {
      const original = parse(yaml) as Record<string, unknown>;
      if (!original || typeof original !== 'object' || Array.isArray(original)) throw new Error('项目配置必须是映射对象。');
      if (!yamlMode) {
        const next = {
          ...original,
          baseURL: draft.baseURL,
          models: parse(modelsText),
          defaultModel: draft.defaultModel,
          modelRoutes,
          maxGroups: draft.maxGroups,
          maxCases: draft.maxCases,
          timeouts: draft.timeouts,
          repair: draft.repair,
          inputProfiles: draft.inputProfiles,
        };
        ProjectSchema.parse({ ...data.project, ...next, root: data.project.root, cases: data.project.cases, groups: data.project.groups });
        setYaml(stringify(next));
        setYamlMode(true);
      } else {
        const value = ProjectSchema.parse({ ...data.project, ...original, root: data.project.root, cases: data.project.cases, groups: data.project.groups });
        setDraft(value);
        setModelsText(stringify(original.models ?? value.models));
        setYamlMode(false);
      }
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  return <>
    <div className="page-heading"><div><h1>项目设置</h1><p>管理目标地址、模型和本机连接密钥。</p></div></div>
    <Message error={error} success={success}/>

    {tsConfig ? <section className="section settings-section">
      <div className="toolbar">
        <strong>项目配置源代码</strong>
        <button type="button" disabled={!configReady} onClick={() => void reloadConfig()}>重新载入</button>
      </div>
      <p className="hint">TypeScript 配置使用源码编辑，保存会更新当前配置文件。</p>
      <Field label="项目配置源代码"><textarea className="code tall" disabled={!configReady} value={yaml} onChange={(event) => setYaml(event.target.value)}/></Field>
      <div className="save-bar"><span className="path">{path}</span><button className="primary" disabled={busy || !configReady} onClick={() => void saveSettings()}>保存项目设置</button></div>
    </section> : yamlMode ? <section className="section settings-section">
      <div className="toolbar">
        <strong>项目配置</strong>
        <button type="button" disabled={!configReady} onClick={toggleYamlMode}>表单编辑</button>
        <button type="button" disabled={!configReady} onClick={() => void reloadConfig()}>重新载入</button>
      </div>
      <Field label="项目配置 YAML"><textarea className="code tall" disabled={!configReady} value={yaml} onChange={(event) => setYaml(event.target.value)}/></Field>
      <div className="save-bar"><span className="path">{path}</span><button className="primary" disabled={busy || !configReady} onClick={() => void saveSettings()}>保存项目设置</button></div>
    </section> : <>
      <section className="section settings-section">
        <div className="toolbar">
          <h2>连接与模型</h2>
          <button type="button" disabled={!configReady} onClick={toggleYamlMode}>YAML 查看与编辑</button>
          <button type="button" disabled={!configReady} onClick={() => void reloadConfig()}>重新载入</button>
        </div>
        <Field label="目标地址"><input value={draft.baseURL} onChange={(event) => setDraft({ ...draft, baseURL: event.target.value })}/></Field>
        <div className="form-grid">
          <Field label="默认模型"><select value={draft.defaultModel ?? ''} onChange={(event) => setDraft({ ...draft, defaultModel: event.target.value })}><option value="">选择模型</option>{Object.keys(draft.models).map((id) => <option key={id}>{id}</option>)}</select></Field>
          <Field label="文本模型"><select value={modelRoutes.text} onChange={(event) => setDraft({ ...draft, modelRoutes: { ...draft.modelRoutes, text: event.target.value } })}>{Object.keys(draft.models).map((id) => <option key={id} value={id}>{id}</option>)}</select></Field>
          <Field label="视觉模型"><select value={modelRoutes.vision} onChange={(event) => setDraft({ ...draft, modelRoutes: { ...draft.modelRoutes, vision: event.target.value } })}>{Object.keys(draft.models).map((id) => <option key={id} value={id}>{id}</option>)}</select></Field>
        </div>
        <Field label="模型配置（JSON/YAML）"><textarea className="code tall" value={modelsText} onChange={(event) => setModelsText(event.target.value)}/></Field>
      </section>

      <section className="section settings-section">
        <div className="section-heading"><div><h2>执行限制</h2><p className="hint">控制同一时段的分组与用例数量，以及各阶段等待时长。</p></div></div>
        <div className="form-grid">
          <Field label="并发分组上限"><input type="number" min="1" value={draft.maxGroups} onChange={(event) => setDraft({ ...draft, maxGroups: Number(event.target.value) })}/></Field>
          <Field label="并发用例上限"><input type="number" min="1" value={draft.maxCases} onChange={(event) => setDraft({ ...draft, maxCases: Number(event.target.value) })}/></Field>
        </div>
        <details><summary>执行参数集</summary><JsonField label="参数集 JSON" value={draft.inputProfiles ?? {}} onChange={inputProfiles => setDraft({ ...draft, inputProfiles: inputProfiles as ProjectDefinition['inputProfiles'] })}/></details>
        <Field label="超时设置（毫秒 JSON）"><textarea className="code" value={JSON.stringify(draft.timeouts, null, 2)} onChange={(event) => {
          try { setDraft({ ...draft, timeouts: JSON.parse(event.target.value) as ProjectDefinition['timeouts'] }); setError(''); }
          catch { setError('超时设置 JSON 格式无效。'); }
        }}/></Field>
      </section>

      <section className="section settings-section">
        <div className="section-heading"><div><h2>诊断修复</h2><p className="hint">失败后的诊断运行独立于原始回归结果。</p></div></div>
        <div className="checks">
          <label><input type="checkbox" checked={draft.repair.enabled} onChange={(event) => setDraft({ ...draft, repair: { ...draft.repair, enabled: event.target.checked } })}/>启用独立修复</label>
          <label><input type="checkbox" checked={draft.repair.allowSideEffects} onChange={(event) => setDraft({ ...draft, repair: { ...draft.repair, allowSideEffects: event.target.checked } })}/>允许重放有副作用操作</label>
          <Field label="尝试次数上限"><input type="number" min="0" value={draft.repair.maxAttempts} onChange={(event) => setDraft({ ...draft, repair: { ...draft.repair, maxAttempts: Number(event.target.value) } })}/></Field>
        </div>
      </section>

      <div className="save-bar settings-save"><span className="path">{path}</span><button className="primary" disabled={busy || !configReady} onClick={() => void saveSettings()}>保存项目设置</button></div>
    </>}

    <section className="section settings-section local-secrets">
      <h2>本地用例密钥</h2>
      <div className="secret-row">
        <Field label="用例密钥别名"><input value={inputAlias} onChange={event => { setInputAlias(event.target.value); setInputSecret(''); }} placeholder="qa_password"/></Field>
        <Field label="用例密钥值"><input type="password" autoComplete="new-password" value={inputSecret} onChange={event => setInputSecret(event.target.value)}/></Field>
        <div className="actions">
          <button type="button" className="primary" disabled={busy || !inputAlias || !inputSecret.trim()} onClick={() => void saveExecutionSecret()}>保存用例密钥</button>
          <button type="button" className="danger" disabled={busy || !inputAlias} onClick={() => void saveExecutionSecret(true)}>删除用例密钥</button>
        </div>
      </div>
    </section>

    <section className="section settings-section local-secrets">
      <div className="section-heading"><div><h2>本地模型密钥</h2><p className="hint">密钥只写入本机。保存后不会再次显示。</p></div></div>
      <div className="secret-row">
        <Field label="密钥所属模型"><select value={modelId} onChange={(event) => { setModelId(event.target.value); setSecret(''); }}><option value="">选择模型</option>{Object.keys(data.project.models).map((id) => <option key={id} value={id}>{id}</option>)}</select></Field>
        <Field label="新 API 密钥"><input type="password" autoComplete="new-password" value={secret} onChange={(event) => setSecret(event.target.value)}/></Field>
        <span className={configured[modelId] ? 'success' : 'meta'} aria-label="密钥配置状态">{modelId ? configured[modelId] ? '已配置' : '未配置' : '选择模型'}</span>
        <div className="actions">
          <button className="primary" disabled={busy} onClick={() => void saveKey()}>保存密钥</button>
          <button className="danger" disabled={busy || !configured[modelId]} onClick={() => void saveKey(true)}>删除本地密钥</button>
        </div>
      </div>
    </section>
  </>;
}
