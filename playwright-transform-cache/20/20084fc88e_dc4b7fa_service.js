// 6c83ceeecfa4ab9c23c936eb696be74b61b44437
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { RunControl } from '../engine/control.js';
import { HandoffRegistry } from '../engine/handoff.js';
import { ProjectRepository } from '../project/repository.js';
import { resolveProjectPath } from '../project/paths.js';
import { EventStore, redactKnownSecrets } from '../reports/events.js';
import { writeReports } from '../reports/html.js';
import { activateBatch, validateBatch } from '../scripts/activation.js';
import { createSnapshot } from '../scripts/snapshot.js';
import { VersionStore } from '../scripts/versions.js';
export const DEFAULT_MODEL = {
  adapter: 'compatible',
  baseURL: 'https://api.siliconflow.cn/v1',
  model: 'deepseek-ai/DeepSeek-V4.1-Flash',
  vision: true,
  tools: true
};
export class RunSelectionError extends Error {
  name = 'RunSelectionError';
}
export class ApplicationService {
  repository;
  versions;
  handoffs = new HandoffRegistry();
  env;
  tracked = new Map();
  admissions = new Set();
  secrets = new Set();
  queue = Promise.resolve();
  closed = false;
  closing;
  constructor(root, deps) {
    var _deps$env;
    this.root = root;
    this.deps = deps;
    this.repository = new ProjectRepository(root);
    this.versions = new VersionStore(root);
    this.env = (_deps$env = deps.env) !== null && _deps$env !== void 0 ? _deps$env : process.env;
  }
  async loadProject() {
    const project = await this.repository.load();
    if (!project.defaultModel) {
      var _project$models, _project$models$silic;
      (_project$models$silic = (_project$models = project.models).siliconflow) !== null && _project$models$silic !== void 0 ? _project$models$silic : _project$models.siliconflow = {
        ...DEFAULT_MODEL
      };
      project.defaultModel = 'siliconflow';
    }
    return project;
  }
  async run(request = {}) {
    this.assertOpen();
    let finishAdmission;
    const admission = new Promise(resolve => {
      finishAdmission = resolve;
    });
    this.admissions.add(admission);
    try {
      var _this$deps$prepare, _this$deps;
      const project = await this.loadProject();
      this.assertOpen();
      const selected = selectProject(project, request);
      const runId = randomUUID();
      const snapshot = await createSnapshot(selected, runId);
      this.assertOpen();
      const prepared = await ((_this$deps$prepare = (_this$deps = this.deps).prepare) === null || _this$deps$prepare === void 0 ? void 0 : _this$deps$prepare.call(_this$deps, {
        snapshot,
        request,
        application: this,
        sourceProject: project
      }));
      this.assertOpen();
      return this.enqueue(snapshot, request, undefined, project, prepared);
    } finally {
      this.admissions.delete(admission);
      finishAdmission();
    }
  }
  enqueue(snapshot, request, selection, sourceProject, prepared) {
    const runId = snapshot.runId;
    const control = new RunControl();
    if (this.closed) control.cancel(new Error('Application is closing'));
    // A service queue shares the project-wide quotas across all runs, including validation.
    const completion = this.queue.catch(() => undefined).then(async () => {
      const store = new EventStore(await this.runDir(runId), {
        secrets: [...this.secrets]
      });
      await store.append({
        runId,
        at: new Date().toISOString(),
        type: 'run.started',
        data: null
      });
      let result;
      try {
        result = await this.deps.execute({
          snapshot,
          request,
          control,
          application: this,
          ...(sourceProject ? {
            sourceProject
          } : {}),
          ...(prepared ? {
            prepared
          } : {}),
          ...(selection ? {
            selection
          } : {})
        });
      } catch (error) {
        result = {
          runId,
          cases: [],
          errors: [error instanceof Error ? error.message : String(error)],
          groupIssues: []
        };
      }
      result = this.redact(result);
      await store.append({
        runId,
        at: new Date().toISOString(),
        type: 'run.completed',
        data: {
          cases: result.cases.length
        }
      });
      await writeReports(result, await this.runDir(runId), {
        secrets: [...this.secrets]
      });
      this.tracked.get(runId).result = result;
      return result;
    });
    this.tracked.set(runId, {
      control,
      completion
    });
    this.queue = completion;
    return {
      runId,
      completion
    };
  }
  cancelRun(id) {
    validRunId(id);
    const run = this.tracked.get(id);
    if (!run || run.result) return false;
    run.control.cancel(new Error('Run cancelled'));
    return true;
  }
  async listRuns() {
    let ids = [];
    try {
      ids = (await readdir(await resolveProjectPath(this.root, '.autotest/runs'), {
        withFileTypes: true
      })).filter(entry => entry.isDirectory() && isRunId(entry.name)).map(entry => entry.name);
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const runs = await Promise.all([...new Set([...ids, ...this.tracked.keys()])].sort().map(async runId => {
      const result = await this.getRun(runId);
      return {
        runId,
        status: this.tracked.has(runId) && !result ? 'running' : 'completed',
        ...(result ? {
          result
        } : {})
      };
    }));
    return runs.filter(item => item.status === 'running' || item.result !== undefined);
  }
  async getRun(id) {
    validRunId(id);
    const memory = this.tracked.get(id);
    if (memory) return memory.result ? structuredClone(memory.result) : undefined;
    try {
      return this.redact(JSON.parse(await readFile(join(await this.runDir(id), 'result.json'), 'utf8')));
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }
  async events(id, after = 0) {
    validRunId(id);
    return this.redact(await new EventStore(await this.runDir(id)).readAfter(after));
  }
  async reportPath(id) {
    if (!(await this.getRun(id))) throw new Error(`Run '${id}' not found`);
    return resolveProjectPath(this.root, `.autotest/runs/${id}/report.html`);
  }
  async runDir(id) {
    validRunId(id);
    return resolveProjectPath(this.root, `.autotest/runs/${id}`);
  }
  redact(value) {
    return redactKnownSecrets(value, [...this.secrets]);
  }
  activation() {
    return {
      store: this.versions,
      loadProject: () => this.loadProject(),
      execute: async (snapshot, selected) => this.enqueue(snapshot, {
        caseIds: [selected.caseId],
        ...(selected.groupId ? {
          groupIds: [selected.groupId]
        } : {
          standalone: true
        })
      }, selected).completion
    };
  }
  async validateVersions(selections) {
    return this.admit(() => validateBatch(selections, this.activation()));
  }
  async activateVersions(selections, strategy) {
    return this.admit(() => activateBatch(selections, strategy, this.activation()));
  }
  async localKeys() {
    try {
      const value = JSON.parse(await readFile(await resolveProjectPath(this.root, '.autotest/local-config/keys.json'), 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return Object.fromEntries(Object.entries(value).filter(entry => typeof entry[1] === 'string'));
    } catch (error) {
      if (missing(error)) return {};
      throw new Error('Invalid local key configuration');
    }
  }
  async setLocalKey(modelId, key) {
    if (!modelId || typeof key !== 'string' || !key.trim()) throw new Error('A model ID and API key are required');
    const keys = await this.localKeys();
    keys[modelId] = key;
    this.secrets.add(key);
    await this.saveKeys(keys);
  }
  async deleteLocalKey(modelId) {
    const keys = await this.localKeys();
    delete keys[modelId];
    await this.saveKeys(keys);
  }
  async saveKeys(keys) {
    const target = await resolveProjectPath(this.root, '.autotest/local-config/keys.json');
    await mkdir(join(target, '..'), {
      recursive: true
    });
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(keys), {
      mode: 0o600
    });
    await rename(temporary, target);
  }
  async modelKeyStatus() {
    const project = await this.loadProject();
    const keys = await this.localKeys();
    return Object.fromEntries(Object.entries(project.models).map(([id, model]) => [id, Boolean(model.apiKeyEnv && this.env[model.apiKeyEnv] || keys[id])]));
  }
  async resolveModelKey(id, project) {
    const model = project.models[id];
    if (!model) throw new Error(`Unknown model '${id}'`);
    let key = model.apiKeyEnv ? this.env[model.apiKeyEnv] : undefined;
    if (!key) key = (await this.localKeys())[id];
    if (!key && new URL(model.baseURL).hostname === 'api.siliconflow.cn') {
      try {
        const value = JSON.parse(await readFile(await resolveProjectPath(this.root, 'key.json'), 'utf8'));
        if (typeof value.apiKey === 'string') key = value.apiKey;
      } catch (error) {
        if (!missing(error)) throw new Error('Unable to resolve the local SiliconFlow API key');
      }
    }
    if (key) this.secrets.add(key);
    if (!key && model.apiKeyEnv) throw new Error(`Required API key environment variable ${model.apiKeyEnv} is not set and no local key is configured`);
    return key;
  }
  async close() {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      for (const item of this.tracked.values()) if (!item.result) item.control.cancel(new Error('Application closed'));
      await Promise.all([...this.admissions]);
      for (const item of this.tracked.values()) if (!item.result) item.control.cancel(new Error('Application closed'));
      await Promise.allSettled([...this.tracked.values()].map(item => item.completion));
    })();
    return this.closing;
  }
  admit(operation) {
    this.assertOpen();
    let finishAdmission;
    const admission = new Promise(resolve => {
      finishAdmission = resolve;
    });
    this.admissions.add(admission);
    return (async () => {
      try {
        return await operation();
      } finally {
        this.admissions.delete(admission);
        finishAdmission();
      }
    })();
  }
  assertOpen() {
    if (this.closed) throw new Error('Application is closed');
  }
}
function selectProject(source, request) {
  var _request$groupIds, _request$caseIds, _request$groupIds2, _request$caseIds3;
  for (const ids of [request.groupIds, request.caseIds]) if (ids && new Set(ids).size !== ids.length) throw new RunSelectionError('Duplicate selection IDs');
  if (request.mode && !['auto', 'model', 'replay'].includes(request.mode)) throw new RunSelectionError('Invalid execution mode');
  if (request.standalone && (_request$groupIds = request.groupIds) !== null && _request$groupIds !== void 0 && _request$groupIds.length) throw new RunSelectionError('Choose either a group or standalone execution');
  if ((_request$caseIds = request.caseIds) !== null && _request$caseIds !== void 0 && _request$caseIds.length && !request.standalone && ((_request$groupIds2 = request.groupIds) === null || _request$groupIds2 === void 0 ? void 0 : _request$groupIds2.length) !== 1) throw new RunSelectionError('Case selection requires one group or --standalone');
  for (const id of (_request$groupIds3 = request.groupIds) !== null && _request$groupIds3 !== void 0 ? _request$groupIds3 : []) {
    var _request$groupIds3;
    if (!source.groups[id]) throw new RunSelectionError(`Unknown group '${id}'`);
  }
  for (const id of (_request$caseIds2 = request.caseIds) !== null && _request$caseIds2 !== void 0 ? _request$caseIds2 : []) {
    var _request$caseIds2;
    if (!source.cases[id]) throw new RunSelectionError(`Unknown case '${id}'`);
  }
  const project = structuredClone(source);
  project.cases = Object.fromEntries(Object.entries(project.cases).filter(([id, item]) => item.enabled && (!request.caseIds || request.caseIds.includes(id))));
  project.groups = request.standalone ? {} : Object.fromEntries(Object.entries(project.groups).filter(([id, group]) => group.enabled && (!request.groupIds || request.groupIds.includes(id))).map(([id, group]) => [id, {
    ...group,
    cases: group.cases.filter(caseId => Boolean(project.cases[caseId]))
  }]).filter(([, group]) => group.cases.length));
  if (!request.standalone && (_request$caseIds3 = request.caseIds) !== null && _request$caseIds3 !== void 0 && _request$caseIds3.some(id => !Object.values(project.groups).some(group => group.cases.includes(id)))) throw new RunSelectionError('Selected case does not belong to the selected enabled group');
  if (!(request.standalone ? Object.keys(project.cases).length : Object.keys(project.groups).length)) throw new RunSelectionError('no runnable items in the selected plan');
  return project;
}
function isRunId(id) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !id.endsWith('.');
}
function validRunId(id) {
  if (!isRunId(id)) throw new Error('Invalid local run ID');
}
function missing(error) {
  return error.code === 'ENOENT';
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJyYW5kb21VVUlEIiwibWtkaXIiLCJyZWFkRmlsZSIsInJlYWRkaXIiLCJ3cml0ZUZpbGUiLCJyZW5hbWUiLCJqb2luIiwiUnVuQ29udHJvbCIsIkhhbmRvZmZSZWdpc3RyeSIsIlByb2plY3RSZXBvc2l0b3J5IiwicmVzb2x2ZVByb2plY3RQYXRoIiwiRXZlbnRTdG9yZSIsInJlZGFjdEtub3duU2VjcmV0cyIsIndyaXRlUmVwb3J0cyIsImFjdGl2YXRlQmF0Y2giLCJ2YWxpZGF0ZUJhdGNoIiwiY3JlYXRlU25hcHNob3QiLCJWZXJzaW9uU3RvcmUiLCJERUZBVUxUX01PREVMIiwiYWRhcHRlciIsImJhc2VVUkwiLCJtb2RlbCIsInZpc2lvbiIsInRvb2xzIiwiUnVuU2VsZWN0aW9uRXJyb3IiLCJFcnJvciIsIm5hbWUiLCJBcHBsaWNhdGlvblNlcnZpY2UiLCJyZXBvc2l0b3J5IiwidmVyc2lvbnMiLCJoYW5kb2ZmcyIsImVudiIsInRyYWNrZWQiLCJNYXAiLCJhZG1pc3Npb25zIiwiU2V0Iiwic2VjcmV0cyIsInF1ZXVlIiwiUHJvbWlzZSIsInJlc29sdmUiLCJjbG9zZWQiLCJjbG9zaW5nIiwiY29uc3RydWN0b3IiLCJyb290IiwiZGVwcyIsIl9kZXBzJGVudiIsInByb2Nlc3MiLCJsb2FkUHJvamVjdCIsInByb2plY3QiLCJsb2FkIiwiZGVmYXVsdE1vZGVsIiwiX3Byb2plY3QkbW9kZWxzIiwiX3Byb2plY3QkbW9kZWxzJHNpbGljIiwibW9kZWxzIiwic2lsaWNvbmZsb3ciLCJydW4iLCJyZXF1ZXN0IiwiYXNzZXJ0T3BlbiIsImZpbmlzaEFkbWlzc2lvbiIsImFkbWlzc2lvbiIsImFkZCIsIl90aGlzJGRlcHMkcHJlcGFyZSIsIl90aGlzJGRlcHMiLCJzZWxlY3RlZCIsInNlbGVjdFByb2plY3QiLCJydW5JZCIsInNuYXBzaG90IiwicHJlcGFyZWQiLCJwcmVwYXJlIiwiY2FsbCIsImFwcGxpY2F0aW9uIiwic291cmNlUHJvamVjdCIsImVucXVldWUiLCJ1bmRlZmluZWQiLCJkZWxldGUiLCJzZWxlY3Rpb24iLCJjb250cm9sIiwiY2FuY2VsIiwiY29tcGxldGlvbiIsImNhdGNoIiwidGhlbiIsInN0b3JlIiwicnVuRGlyIiwiYXBwZW5kIiwiYXQiLCJEYXRlIiwidG9JU09TdHJpbmciLCJ0eXBlIiwiZGF0YSIsInJlc3VsdCIsImV4ZWN1dGUiLCJlcnJvciIsImNhc2VzIiwiZXJyb3JzIiwibWVzc2FnZSIsIlN0cmluZyIsImdyb3VwSXNzdWVzIiwicmVkYWN0IiwibGVuZ3RoIiwiZ2V0Iiwic2V0IiwiY2FuY2VsUnVuIiwiaWQiLCJ2YWxpZFJ1bklkIiwibGlzdFJ1bnMiLCJpZHMiLCJ3aXRoRmlsZVR5cGVzIiwiZmlsdGVyIiwiZW50cnkiLCJpc0RpcmVjdG9yeSIsImlzUnVuSWQiLCJtYXAiLCJtaXNzaW5nIiwicnVucyIsImFsbCIsImtleXMiLCJzb3J0IiwiZ2V0UnVuIiwic3RhdHVzIiwiaGFzIiwiaXRlbSIsIm1lbW9yeSIsInN0cnVjdHVyZWRDbG9uZSIsIkpTT04iLCJwYXJzZSIsImV2ZW50cyIsImFmdGVyIiwicmVhZEFmdGVyIiwicmVwb3J0UGF0aCIsInZhbHVlIiwiYWN0aXZhdGlvbiIsImNhc2VJZHMiLCJjYXNlSWQiLCJncm91cElkIiwiZ3JvdXBJZHMiLCJzdGFuZGFsb25lIiwidmFsaWRhdGVWZXJzaW9ucyIsInNlbGVjdGlvbnMiLCJhZG1pdCIsImFjdGl2YXRlVmVyc2lvbnMiLCJzdHJhdGVneSIsImxvY2FsS2V5cyIsIkFycmF5IiwiaXNBcnJheSIsIk9iamVjdCIsImZyb21FbnRyaWVzIiwiZW50cmllcyIsInNldExvY2FsS2V5IiwibW9kZWxJZCIsImtleSIsInRyaW0iLCJzYXZlS2V5cyIsImRlbGV0ZUxvY2FsS2V5IiwidGFyZ2V0IiwicmVjdXJzaXZlIiwidGVtcG9yYXJ5Iiwic3RyaW5naWZ5IiwibW9kZSIsIm1vZGVsS2V5U3RhdHVzIiwiQm9vbGVhbiIsImFwaUtleUVudiIsInJlc29sdmVNb2RlbEtleSIsIlVSTCIsImhvc3RuYW1lIiwiYXBpS2V5IiwiY2xvc2UiLCJ2YWx1ZXMiLCJhbGxTZXR0bGVkIiwib3BlcmF0aW9uIiwic291cmNlIiwiX3JlcXVlc3QkZ3JvdXBJZHMiLCJfcmVxdWVzdCRjYXNlSWRzIiwiX3JlcXVlc3QkZ3JvdXBJZHMyIiwiX3JlcXVlc3QkY2FzZUlkczMiLCJzaXplIiwiaW5jbHVkZXMiLCJfcmVxdWVzdCRncm91cElkczMiLCJncm91cHMiLCJfcmVxdWVzdCRjYXNlSWRzMiIsImVuYWJsZWQiLCJncm91cCIsInNvbWUiLCJ0ZXN0IiwiZW5kc1dpdGgiLCJjb2RlIl0sInNvdXJjZXMiOlsic2VydmljZS50cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByYW5kb21VVUlEIH0gZnJvbSAnbm9kZTpjcnlwdG8nO1xuaW1wb3J0IHsgbWtkaXIsIHJlYWRGaWxlLCByZWFkZGlyLCB3cml0ZUZpbGUsIHJlbmFtZSB9IGZyb20gJ25vZGU6ZnMvcHJvbWlzZXMnO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCc7XG5pbXBvcnQgdHlwZSB7IENhc2VEZWZpbml0aW9uLCBQcm9qZWN0RGVmaW5pdGlvbiB9IGZyb20gJy4uL2RvbWFpbi9kZWZpbml0aW9ucy5qcyc7XG5pbXBvcnQgdHlwZSB7IFJ1blJlcXVlc3QsIFJ1blJlc3VsdCwgUnVudGltZUV2ZW50IH0gZnJvbSAnLi4vZG9tYWluL2V4ZWN1dGlvbi5qcyc7XG5pbXBvcnQgeyBSdW5Db250cm9sIH0gZnJvbSAnLi4vZW5naW5lL2NvbnRyb2wuanMnO1xuaW1wb3J0IHsgSGFuZG9mZlJlZ2lzdHJ5IH0gZnJvbSAnLi4vZW5naW5lL2hhbmRvZmYuanMnO1xuaW1wb3J0IHsgUHJvamVjdFJlcG9zaXRvcnkgfSBmcm9tICcuLi9wcm9qZWN0L3JlcG9zaXRvcnkuanMnO1xuaW1wb3J0IHsgcmVzb2x2ZVByb2plY3RQYXRoIH0gZnJvbSAnLi4vcHJvamVjdC9wYXRocy5qcyc7XG5pbXBvcnQgeyBFdmVudFN0b3JlLCByZWRhY3RLbm93blNlY3JldHMgfSBmcm9tICcuLi9yZXBvcnRzL2V2ZW50cy5qcyc7XG5pbXBvcnQgeyB3cml0ZVJlcG9ydHMgfSBmcm9tICcuLi9yZXBvcnRzL2h0bWwuanMnO1xuaW1wb3J0IHsgYWN0aXZhdGVCYXRjaCwgdmFsaWRhdGVCYXRjaCB9IGZyb20gJy4uL3NjcmlwdHMvYWN0aXZhdGlvbi5qcyc7XG5pbXBvcnQgeyBjcmVhdGVTbmFwc2hvdCwgdHlwZSBQcm9qZWN0U25hcHNob3QgfSBmcm9tICcuLi9zY3JpcHRzL3NuYXBzaG90LmpzJztcbmltcG9ydCB7IFZlcnNpb25TdG9yZSwgdHlwZSBBY3RpdmF0aW9uU3RyYXRlZ3ksIHR5cGUgVmVyc2lvblNlbGVjdGlvbiB9IGZyb20gJy4uL3NjcmlwdHMvdmVyc2lvbnMuanMnO1xuXG5leHBvcnQgY29uc3QgREVGQVVMVF9NT0RFTCA9IHsgYWRhcHRlcjogJ2NvbXBhdGlibGUnLCBiYXNlVVJMOiAnaHR0cHM6Ly9hcGkuc2lsaWNvbmZsb3cuY24vdjEnLCBtb2RlbDogJ2RlZXBzZWVrLWFpL0RlZXBTZWVrLVY0LjEtRmxhc2gnLCB2aXNpb246IHRydWUsIHRvb2xzOiB0cnVlIH07XG5leHBvcnQgaW50ZXJmYWNlIFJ1blN1bW1hcnkgeyBydW5JZDogc3RyaW5nOyBzdGF0dXM6ICdydW5uaW5nJyB8ICdjb21wbGV0ZWQnOyByZXN1bHQ/OiBSdW5SZXN1bHQgfVxuZXhwb3J0IGludGVyZmFjZSBQcmVwYXJlZENhc2UgeyBkZWZpbml0aW9uOiBDYXNlRGVmaW5pdGlvbjsgc25hcHNob3Q6IFByb2plY3RTbmFwc2hvdDsgZmluZ2VycHJpbnQ6IHN0cmluZzsgbW9kZTogJ21vZGVsJyB8ICdyZXBsYXknOyBzb3VyY2VWZXJzaW9uPzogc3RyaW5nIH1cbmV4cG9ydCBpbnRlcmZhY2UgRXhlY3V0aW9uSW5wdXQgeyBzbmFwc2hvdDogUHJvamVjdFNuYXBzaG90OyByZXF1ZXN0OiBSdW5SZXF1ZXN0OyBjb250cm9sOiBSdW5Db250cm9sOyBhcHBsaWNhdGlvbjogQXBwbGljYXRpb25TZXJ2aWNlOyBzb3VyY2VQcm9qZWN0PzogUHJvamVjdERlZmluaXRpb247IHByZXBhcmVkPzogTWFwPHN0cmluZywgUHJlcGFyZWRDYXNlPjsgc2VsZWN0aW9uPzogVmVyc2lvblNlbGVjdGlvbiB9XG5leHBvcnQgaW50ZXJmYWNlIEFwcGxpY2F0aW9uRGVwZW5kZW5jaWVzIHtcbiAgZXhlY3V0ZT8oaW5wdXQ6IEV4ZWN1dGlvbklucHV0KTogUHJvbWlzZTxSdW5SZXN1bHQ+O1xuICBwcmVwYXJlPyhpbnB1dDogT21pdDxFeGVjdXRpb25JbnB1dCwgJ2NvbnRyb2wnPik6IFByb21pc2U8TWFwPHN0cmluZywgUHJlcGFyZWRDYXNlPj47XG4gIGVudj86IFJlY29yZDxzdHJpbmcsIHN0cmluZyB8IHVuZGVmaW5lZD47XG59XG50eXBlIFRyYWNrZWQgPSB7IGNvbnRyb2w6IFJ1bkNvbnRyb2w7IGNvbXBsZXRpb246IFByb21pc2U8UnVuUmVzdWx0PjsgcmVzdWx0PzogUnVuUmVzdWx0IH07XG5cbmV4cG9ydCBjbGFzcyBSdW5TZWxlY3Rpb25FcnJvciBleHRlbmRzIEVycm9yIHtcbiAgb3ZlcnJpZGUgcmVhZG9ubHkgbmFtZSA9ICdSdW5TZWxlY3Rpb25FcnJvcic7XG59XG5cbmV4cG9ydCBjbGFzcyBBcHBsaWNhdGlvblNlcnZpY2Uge1xuICByZWFkb25seSByZXBvc2l0b3J5OiBQcm9qZWN0UmVwb3NpdG9yeTtcbiAgcmVhZG9ubHkgdmVyc2lvbnM6IFZlcnNpb25TdG9yZTtcbiAgcmVhZG9ubHkgaGFuZG9mZnMgPSBuZXcgSGFuZG9mZlJlZ2lzdHJ5KCk7XG4gIHJlYWRvbmx5IGVudjogUmVjb3JkPHN0cmluZywgc3RyaW5nIHwgdW5kZWZpbmVkPjtcbiAgcHJpdmF0ZSByZWFkb25seSB0cmFja2VkID0gbmV3IE1hcDxzdHJpbmcsIFRyYWNrZWQ+KCk7XG4gIHByaXZhdGUgcmVhZG9ubHkgYWRtaXNzaW9ucyA9IG5ldyBTZXQ8UHJvbWlzZTx2b2lkPj4oKTtcbiAgcHJpdmF0ZSByZWFkb25seSBzZWNyZXRzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIHByaXZhdGUgcXVldWU6IFByb21pc2U8dW5rbm93bj4gPSBQcm9taXNlLnJlc29sdmUoKTtcbiAgcHJpdmF0ZSBjbG9zZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSBjbG9zaW5nPzogUHJvbWlzZTx2b2lkPjtcbiAgY29uc3RydWN0b3IocmVhZG9ubHkgcm9vdDogc3RyaW5nLCBwcml2YXRlIHJlYWRvbmx5IGRlcHM6IEFwcGxpY2F0aW9uRGVwZW5kZW5jaWVzICYgeyBleGVjdXRlKGlucHV0OiBFeGVjdXRpb25JbnB1dCk6IFByb21pc2U8UnVuUmVzdWx0PiB9KSB7XG4gICAgdGhpcy5yZXBvc2l0b3J5ID0gbmV3IFByb2plY3RSZXBvc2l0b3J5KHJvb3QpOyB0aGlzLnZlcnNpb25zID0gbmV3IFZlcnNpb25TdG9yZShyb290KTsgdGhpcy5lbnYgPSBkZXBzLmVudiA/PyBwcm9jZXNzLmVudjtcbiAgfVxuICBhc3luYyBsb2FkUHJvamVjdCgpOiBQcm9taXNlPFByb2plY3REZWZpbml0aW9uPiB7XG4gICAgY29uc3QgcHJvamVjdCA9IGF3YWl0IHRoaXMucmVwb3NpdG9yeS5sb2FkKCk7XG4gICAgaWYgKCFwcm9qZWN0LmRlZmF1bHRNb2RlbCkgeyBwcm9qZWN0Lm1vZGVscy5zaWxpY29uZmxvdyA/Pz0geyAuLi5ERUZBVUxUX01PREVMIH07IHByb2plY3QuZGVmYXVsdE1vZGVsID0gJ3NpbGljb25mbG93JzsgfVxuICAgIHJldHVybiBwcm9qZWN0O1xuICB9XG4gIGFzeW5jIHJ1bihyZXF1ZXN0OiBSdW5SZXF1ZXN0ID0ge30pOiBQcm9taXNlPHsgcnVuSWQ6IHN0cmluZzsgY29tcGxldGlvbjogUHJvbWlzZTxSdW5SZXN1bHQ+IH0+IHtcbiAgICB0aGlzLmFzc2VydE9wZW4oKTtcbiAgICBsZXQgZmluaXNoQWRtaXNzaW9uITogKCkgPT4gdm9pZDtcbiAgICBjb25zdCBhZG1pc3Npb24gPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4geyBmaW5pc2hBZG1pc3Npb24gPSByZXNvbHZlOyB9KTtcbiAgICB0aGlzLmFkbWlzc2lvbnMuYWRkKGFkbWlzc2lvbik7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHByb2plY3QgPSBhd2FpdCB0aGlzLmxvYWRQcm9qZWN0KCk7XG4gICAgICB0aGlzLmFzc2VydE9wZW4oKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gc2VsZWN0UHJvamVjdChwcm9qZWN0LCByZXF1ZXN0KTtcbiAgICAgIGNvbnN0IHJ1bklkID0gcmFuZG9tVVVJRCgpO1xuICAgICAgY29uc3Qgc25hcHNob3QgPSBhd2FpdCBjcmVhdGVTbmFwc2hvdChzZWxlY3RlZCwgcnVuSWQpO1xuICAgICAgdGhpcy5hc3NlcnRPcGVuKCk7XG4gICAgICBjb25zdCBwcmVwYXJlZCA9IGF3YWl0IHRoaXMuZGVwcy5wcmVwYXJlPy4oeyBzbmFwc2hvdCwgcmVxdWVzdCwgYXBwbGljYXRpb246IHRoaXMsIHNvdXJjZVByb2plY3Q6IHByb2plY3QgfSk7XG4gICAgICB0aGlzLmFzc2VydE9wZW4oKTtcbiAgICAgIHJldHVybiB0aGlzLmVucXVldWUoc25hcHNob3QsIHJlcXVlc3QsIHVuZGVmaW5lZCwgcHJvamVjdCwgcHJlcGFyZWQpO1xuICAgIH0gZmluYWxseSB7IHRoaXMuYWRtaXNzaW9ucy5kZWxldGUoYWRtaXNzaW9uKTsgZmluaXNoQWRtaXNzaW9uKCk7IH1cbiAgfVxuICBwcml2YXRlIGVucXVldWUoc25hcHNob3Q6IFByb2plY3RTbmFwc2hvdCwgcmVxdWVzdDogUnVuUmVxdWVzdCwgc2VsZWN0aW9uPzogVmVyc2lvblNlbGVjdGlvbiwgc291cmNlUHJvamVjdD86IFByb2plY3REZWZpbml0aW9uLCBwcmVwYXJlZD86IE1hcDxzdHJpbmcsIFByZXBhcmVkQ2FzZT4pOiB7IHJ1bklkOiBzdHJpbmc7IGNvbXBsZXRpb246IFByb21pc2U8UnVuUmVzdWx0PiB9IHtcbiAgICBjb25zdCBydW5JZCA9IHNuYXBzaG90LnJ1bklkOyBjb25zdCBjb250cm9sID0gbmV3IFJ1bkNvbnRyb2woKTtcbiAgICBpZiAodGhpcy5jbG9zZWQpIGNvbnRyb2wuY2FuY2VsKG5ldyBFcnJvcignQXBwbGljYXRpb24gaXMgY2xvc2luZycpKTtcbiAgICAvLyBBIHNlcnZpY2UgcXVldWUgc2hhcmVzIHRoZSBwcm9qZWN0LXdpZGUgcXVvdGFzIGFjcm9zcyBhbGwgcnVucywgaW5jbHVkaW5nIHZhbGlkYXRpb24uXG4gICAgY29uc3QgY29tcGxldGlvbiA9IHRoaXMucXVldWUuY2F0Y2goKCkgPT4gdW5kZWZpbmVkKS50aGVuKGFzeW5jICgpID0+IHtcbiAgICAgIGNvbnN0IHN0b3JlID0gbmV3IEV2ZW50U3RvcmUoYXdhaXQgdGhpcy5ydW5EaXIocnVuSWQpLCB7IHNlY3JldHM6IFsuLi50aGlzLnNlY3JldHNdIH0pO1xuICAgICAgYXdhaXQgc3RvcmUuYXBwZW5kKHsgcnVuSWQsIGF0OiBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCksIHR5cGU6ICdydW4uc3RhcnRlZCcsIGRhdGE6IG51bGwgfSk7XG4gICAgICBsZXQgcmVzdWx0OiBSdW5SZXN1bHQ7XG4gICAgICB0cnkgeyByZXN1bHQgPSBhd2FpdCB0aGlzLmRlcHMuZXhlY3V0ZSh7IHNuYXBzaG90LCByZXF1ZXN0LCBjb250cm9sLCBhcHBsaWNhdGlvbjogdGhpcywgLi4uKHNvdXJjZVByb2plY3QgPyB7IHNvdXJjZVByb2plY3QgfSA6IHt9KSwgLi4uKHByZXBhcmVkID8geyBwcmVwYXJlZCB9IDoge30pLCAuLi4oc2VsZWN0aW9uID8geyBzZWxlY3Rpb24gfSA6IHt9KSB9KTsgfVxuICAgICAgY2F0Y2ggKGVycm9yKSB7IHJlc3VsdCA9IHsgcnVuSWQsIGNhc2VzOiBbXSwgZXJyb3JzOiBbZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpXSwgZ3JvdXBJc3N1ZXM6IFtdIH07IH1cbiAgICAgIHJlc3VsdCA9IHRoaXMucmVkYWN0KHJlc3VsdCk7XG4gICAgICBhd2FpdCBzdG9yZS5hcHBlbmQoeyBydW5JZCwgYXQ6IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKSwgdHlwZTogJ3J1bi5jb21wbGV0ZWQnLCBkYXRhOiB7IGNhc2VzOiByZXN1bHQuY2FzZXMubGVuZ3RoIH0gfSk7XG4gICAgICBhd2FpdCB3cml0ZVJlcG9ydHMocmVzdWx0LCBhd2FpdCB0aGlzLnJ1bkRpcihydW5JZCksIHsgc2VjcmV0czogWy4uLnRoaXMuc2VjcmV0c10gfSk7XG4gICAgICB0aGlzLnRyYWNrZWQuZ2V0KHJ1bklkKSEucmVzdWx0ID0gcmVzdWx0O1xuICAgICAgcmV0dXJuIHJlc3VsdDtcbiAgICB9KTtcbiAgICB0aGlzLnRyYWNrZWQuc2V0KHJ1bklkLCB7IGNvbnRyb2wsIGNvbXBsZXRpb24gfSk7IHRoaXMucXVldWUgPSBjb21wbGV0aW9uO1xuICAgIHJldHVybiB7IHJ1bklkLCBjb21wbGV0aW9uIH07XG4gIH1cbiAgY2FuY2VsUnVuKGlkOiBzdHJpbmcpOiBib29sZWFuIHsgdmFsaWRSdW5JZChpZCk7IGNvbnN0IHJ1biA9IHRoaXMudHJhY2tlZC5nZXQoaWQpOyBpZiAoIXJ1biB8fCBydW4ucmVzdWx0KSByZXR1cm4gZmFsc2U7IHJ1bi5jb250cm9sLmNhbmNlbChuZXcgRXJyb3IoJ1J1biBjYW5jZWxsZWQnKSk7IHJldHVybiB0cnVlOyB9XG4gIGFzeW5jIGxpc3RSdW5zKCk6IFByb21pc2U8UnVuU3VtbWFyeVtdPiB7XG4gICAgbGV0IGlkczogc3RyaW5nW10gPSBbXTtcbiAgICB0cnkgeyBpZHMgPSAoYXdhaXQgcmVhZGRpcihhd2FpdCByZXNvbHZlUHJvamVjdFBhdGgodGhpcy5yb290LCAnLmF1dG90ZXN0L3J1bnMnKSwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pKS5maWx0ZXIoKGVudHJ5KSA9PiBlbnRyeS5pc0RpcmVjdG9yeSgpICYmIGlzUnVuSWQoZW50cnkubmFtZSkpLm1hcCgoZW50cnkpID0+IGVudHJ5Lm5hbWUpOyB9XG4gICAgY2F0Y2ggKGVycm9yKSB7IGlmICghbWlzc2luZyhlcnJvcikpIHRocm93IGVycm9yOyB9XG4gICAgY29uc3QgcnVuczogUnVuU3VtbWFyeVtdID0gYXdhaXQgUHJvbWlzZS5hbGwoWy4uLm5ldyBTZXQoWy4uLmlkcywgLi4udGhpcy50cmFja2VkLmtleXMoKV0pXS5zb3J0KCkubWFwKGFzeW5jIChydW5JZCkgPT4ge1xuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgdGhpcy5nZXRSdW4ocnVuSWQpOyByZXR1cm4geyBydW5JZCwgc3RhdHVzOiB0aGlzLnRyYWNrZWQuaGFzKHJ1bklkKSAmJiAhcmVzdWx0ID8gJ3J1bm5pbmcnIDogJ2NvbXBsZXRlZCcsIC4uLihyZXN1bHQgPyB7IHJlc3VsdCB9IDoge30pIH07XG4gICAgfSkpO1xuICAgIHJldHVybiBydW5zLmZpbHRlcigoaXRlbSkgPT4gaXRlbS5zdGF0dXMgPT09ICdydW5uaW5nJyB8fCBpdGVtLnJlc3VsdCAhPT0gdW5kZWZpbmVkKTtcbiAgfVxuICBhc3luYyBnZXRSdW4oaWQ6IHN0cmluZyk6IFByb21pc2U8UnVuUmVzdWx0IHwgdW5kZWZpbmVkPiB7XG4gICAgdmFsaWRSdW5JZChpZCk7IGNvbnN0IG1lbW9yeSA9IHRoaXMudHJhY2tlZC5nZXQoaWQpOyBpZiAobWVtb3J5KSByZXR1cm4gbWVtb3J5LnJlc3VsdCA/IHN0cnVjdHVyZWRDbG9uZShtZW1vcnkucmVzdWx0KSA6IHVuZGVmaW5lZDtcbiAgICB0cnkgeyByZXR1cm4gdGhpcy5yZWRhY3QoSlNPTi5wYXJzZShhd2FpdCByZWFkRmlsZShqb2luKGF3YWl0IHRoaXMucnVuRGlyKGlkKSwgJ3Jlc3VsdC5qc29uJyksICd1dGY4JykpIGFzIFJ1blJlc3VsdCk7IH1cbiAgICBjYXRjaCAoZXJyb3IpIHsgaWYgKG1pc3NpbmcoZXJyb3IpKSByZXR1cm4gdW5kZWZpbmVkOyB0aHJvdyBlcnJvcjsgfVxuICB9XG4gIGFzeW5jIGV2ZW50cyhpZDogc3RyaW5nLCBhZnRlciA9IDApOiBQcm9taXNlPFJ1bnRpbWVFdmVudFtdPiB7IHZhbGlkUnVuSWQoaWQpOyByZXR1cm4gdGhpcy5yZWRhY3QoYXdhaXQgbmV3IEV2ZW50U3RvcmUoYXdhaXQgdGhpcy5ydW5EaXIoaWQpKS5yZWFkQWZ0ZXIoYWZ0ZXIpKTsgfVxuICBhc3luYyByZXBvcnRQYXRoKGlkOiBzdHJpbmcpOiBQcm9taXNlPHN0cmluZz4geyBpZiAoIWF3YWl0IHRoaXMuZ2V0UnVuKGlkKSkgdGhyb3cgbmV3IEVycm9yKGBSdW4gJyR7aWR9JyBub3QgZm91bmRgKTsgcmV0dXJuIHJlc29sdmVQcm9qZWN0UGF0aCh0aGlzLnJvb3QsIGAuYXV0b3Rlc3QvcnVucy8ke2lkfS9yZXBvcnQuaHRtbGApOyB9XG4gIGFzeW5jIHJ1bkRpcihpZDogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHsgdmFsaWRSdW5JZChpZCk7IHJldHVybiByZXNvbHZlUHJvamVjdFBhdGgodGhpcy5yb290LCBgLmF1dG90ZXN0L3J1bnMvJHtpZH1gKTsgfVxuICByZWRhY3Q8VD4odmFsdWU6IFQpOiBUIHsgcmV0dXJuIHJlZGFjdEtub3duU2VjcmV0cyh2YWx1ZSwgWy4uLnRoaXMuc2VjcmV0c10pOyB9XG4gIHByaXZhdGUgYWN0aXZhdGlvbigpIHsgcmV0dXJuIHsgc3RvcmU6IHRoaXMudmVyc2lvbnMsIGxvYWRQcm9qZWN0OiAoKSA9PiB0aGlzLmxvYWRQcm9qZWN0KCksIGV4ZWN1dGU6IGFzeW5jIChzbmFwc2hvdDogUHJvamVjdFNuYXBzaG90LCBzZWxlY3RlZDogVmVyc2lvblNlbGVjdGlvbikgPT4gdGhpcy5lbnF1ZXVlKHNuYXBzaG90LCB7IGNhc2VJZHM6IFtzZWxlY3RlZC5jYXNlSWRdLCAuLi4oc2VsZWN0ZWQuZ3JvdXBJZCA/IHsgZ3JvdXBJZHM6IFtzZWxlY3RlZC5ncm91cElkXSB9IDogeyBzdGFuZGFsb25lOiB0cnVlIH0pIH0sIHNlbGVjdGVkKS5jb21wbGV0aW9uIH07IH1cbiAgYXN5bmMgdmFsaWRhdGVWZXJzaW9ucyhzZWxlY3Rpb25zOiByZWFkb25seSBWZXJzaW9uU2VsZWN0aW9uW10pOiBQcm9taXNlPFJ1blJlc3VsdFtdPiB7IHJldHVybiB0aGlzLmFkbWl0KCgpID0+IHZhbGlkYXRlQmF0Y2goc2VsZWN0aW9ucywgdGhpcy5hY3RpdmF0aW9uKCkpKTsgfVxuICBhc3luYyBhY3RpdmF0ZVZlcnNpb25zKHNlbGVjdGlvbnM6IHJlYWRvbmx5IFZlcnNpb25TZWxlY3Rpb25bXSwgc3RyYXRlZ3k6IEFjdGl2YXRpb25TdHJhdGVneSkgeyByZXR1cm4gdGhpcy5hZG1pdCgoKSA9PiBhY3RpdmF0ZUJhdGNoKHNlbGVjdGlvbnMsIHN0cmF0ZWd5LCB0aGlzLmFjdGl2YXRpb24oKSkpOyB9XG4gIHByaXZhdGUgYXN5bmMgbG9jYWxLZXlzKCk6IFByb21pc2U8UmVjb3JkPHN0cmluZywgc3RyaW5nPj4ge1xuICAgIHRyeSB7IGNvbnN0IHZhbHVlOiB1bmtub3duID0gSlNPTi5wYXJzZShhd2FpdCByZWFkRmlsZShhd2FpdCByZXNvbHZlUHJvamVjdFBhdGgodGhpcy5yb290LCAnLmF1dG90ZXN0L2xvY2FsLWNvbmZpZy9rZXlzLmpzb24nKSwgJ3V0ZjgnKSk7IGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHZhbHVlKSkgdGhyb3cgbmV3IEVycm9yKCk7IHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoT2JqZWN0LmVudHJpZXModmFsdWUpLmZpbHRlcigoZW50cnkpOiBlbnRyeSBpcyBbc3RyaW5nLCBzdHJpbmddID0+IHR5cGVvZiBlbnRyeVsxXSA9PT0gJ3N0cmluZycpKTsgfVxuICAgIGNhdGNoIChlcnJvcikgeyBpZiAobWlzc2luZyhlcnJvcikpIHJldHVybiB7fTsgdGhyb3cgbmV3IEVycm9yKCdJbnZhbGlkIGxvY2FsIGtleSBjb25maWd1cmF0aW9uJyk7IH1cbiAgfVxuICBhc3luYyBzZXRMb2NhbEtleShtb2RlbElkOiBzdHJpbmcsIGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7IGlmICghbW9kZWxJZCB8fCB0eXBlb2Yga2V5ICE9PSAnc3RyaW5nJyB8fCAha2V5LnRyaW0oKSkgdGhyb3cgbmV3IEVycm9yKCdBIG1vZGVsIElEIGFuZCBBUEkga2V5IGFyZSByZXF1aXJlZCcpOyBjb25zdCBrZXlzID0gYXdhaXQgdGhpcy5sb2NhbEtleXMoKTsga2V5c1ttb2RlbElkXSA9IGtleTsgdGhpcy5zZWNyZXRzLmFkZChrZXkpOyBhd2FpdCB0aGlzLnNhdmVLZXlzKGtleXMpOyB9XG4gIGFzeW5jIGRlbGV0ZUxvY2FsS2V5KG1vZGVsSWQ6IHN0cmluZyk6IFByb21pc2U8dm9pZD4geyBjb25zdCBrZXlzID0gYXdhaXQgdGhpcy5sb2NhbEtleXMoKTsgZGVsZXRlIGtleXNbbW9kZWxJZF07IGF3YWl0IHRoaXMuc2F2ZUtleXMoa2V5cyk7IH1cbiAgcHJpdmF0ZSBhc3luYyBzYXZlS2V5cyhrZXlzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+KTogUHJvbWlzZTx2b2lkPiB7IGNvbnN0IHRhcmdldCA9IGF3YWl0IHJlc29sdmVQcm9qZWN0UGF0aCh0aGlzLnJvb3QsICcuYXV0b3Rlc3QvbG9jYWwtY29uZmlnL2tleXMuanNvbicpOyBhd2FpdCBta2Rpcihqb2luKHRhcmdldCwgJy4uJyksIHsgcmVjdXJzaXZlOiB0cnVlIH0pOyBjb25zdCB0ZW1wb3JhcnkgPSBgJHt0YXJnZXR9LiR7cmFuZG9tVVVJRCgpfS50bXBgOyBhd2FpdCB3cml0ZUZpbGUodGVtcG9yYXJ5LCBKU09OLnN0cmluZ2lmeShrZXlzKSwgeyBtb2RlOiAwbzYwMCB9KTsgYXdhaXQgcmVuYW1lKHRlbXBvcmFyeSwgdGFyZ2V0KTsgfVxuICBhc3luYyBtb2RlbEtleVN0YXR1cygpOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIGJvb2xlYW4+PiB7IGNvbnN0IHByb2plY3QgPSBhd2FpdCB0aGlzLmxvYWRQcm9qZWN0KCk7IGNvbnN0IGtleXMgPSBhd2FpdCB0aGlzLmxvY2FsS2V5cygpOyByZXR1cm4gT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKHByb2plY3QubW9kZWxzKS5tYXAoKFtpZCwgbW9kZWxdKSA9PiBbaWQsIEJvb2xlYW4oKG1vZGVsLmFwaUtleUVudiAmJiB0aGlzLmVudlttb2RlbC5hcGlLZXlFbnZdKSB8fCBrZXlzW2lkXSldKSk7IH1cbiAgYXN5bmMgcmVzb2x2ZU1vZGVsS2V5KGlkOiBzdHJpbmcsIHByb2plY3Q6IFByb2plY3REZWZpbml0aW9uKTogUHJvbWlzZTxzdHJpbmcgfCB1bmRlZmluZWQ+IHtcbiAgICBjb25zdCBtb2RlbCA9IHByb2plY3QubW9kZWxzW2lkXTsgaWYgKCFtb2RlbCkgdGhyb3cgbmV3IEVycm9yKGBVbmtub3duIG1vZGVsICcke2lkfSdgKTtcbiAgICBsZXQga2V5ID0gbW9kZWwuYXBpS2V5RW52ID8gdGhpcy5lbnZbbW9kZWwuYXBpS2V5RW52XSA6IHVuZGVmaW5lZDtcbiAgICBpZiAoIWtleSkga2V5ID0gKGF3YWl0IHRoaXMubG9jYWxLZXlzKCkpW2lkXTtcbiAgICBpZiAoIWtleSAmJiBuZXcgVVJMKG1vZGVsLmJhc2VVUkwpLmhvc3RuYW1lID09PSAnYXBpLnNpbGljb25mbG93LmNuJykge1xuICAgICAgdHJ5IHsgY29uc3QgdmFsdWUgPSBKU09OLnBhcnNlKGF3YWl0IHJlYWRGaWxlKGF3YWl0IHJlc29sdmVQcm9qZWN0UGF0aCh0aGlzLnJvb3QsICdrZXkuanNvbicpLCAndXRmOCcpKSBhcyB7IGFwaUtleT86IHVua25vd24gfTsgaWYgKHR5cGVvZiB2YWx1ZS5hcGlLZXkgPT09ICdzdHJpbmcnKSBrZXkgPSB2YWx1ZS5hcGlLZXk7IH1cbiAgICAgIGNhdGNoIChlcnJvcikgeyBpZiAoIW1pc3NpbmcoZXJyb3IpKSB0aHJvdyBuZXcgRXJyb3IoJ1VuYWJsZSB0byByZXNvbHZlIHRoZSBsb2NhbCBTaWxpY29uRmxvdyBBUEkga2V5Jyk7IH1cbiAgICB9XG4gICAgaWYgKGtleSkgdGhpcy5zZWNyZXRzLmFkZChrZXkpO1xuICAgIGlmICgha2V5ICYmIG1vZGVsLmFwaUtleUVudikgdGhyb3cgbmV3IEVycm9yKGBSZXF1aXJlZCBBUEkga2V5IGVudmlyb25tZW50IHZhcmlhYmxlICR7bW9kZWwuYXBpS2V5RW52fSBpcyBub3Qgc2V0IGFuZCBubyBsb2NhbCBrZXkgaXMgY29uZmlndXJlZGApO1xuICAgIHJldHVybiBrZXk7XG4gIH1cbiAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKHRoaXMuY2xvc2luZykgcmV0dXJuIHRoaXMuY2xvc2luZztcbiAgICB0aGlzLmNsb3NlZCA9IHRydWU7XG4gICAgdGhpcy5jbG9zaW5nID0gKGFzeW5jICgpID0+IHtcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiB0aGlzLnRyYWNrZWQudmFsdWVzKCkpIGlmICghaXRlbS5yZXN1bHQpIGl0ZW0uY29udHJvbC5jYW5jZWwobmV3IEVycm9yKCdBcHBsaWNhdGlvbiBjbG9zZWQnKSk7XG4gICAgICBhd2FpdCBQcm9taXNlLmFsbChbLi4udGhpcy5hZG1pc3Npb25zXSk7XG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgdGhpcy50cmFja2VkLnZhbHVlcygpKSBpZiAoIWl0ZW0ucmVzdWx0KSBpdGVtLmNvbnRyb2wuY2FuY2VsKG5ldyBFcnJvcignQXBwbGljYXRpb24gY2xvc2VkJykpO1xuICAgICAgYXdhaXQgUHJvbWlzZS5hbGxTZXR0bGVkKFsuLi50aGlzLnRyYWNrZWQudmFsdWVzKCldLm1hcCgoaXRlbSkgPT4gaXRlbS5jb21wbGV0aW9uKSk7XG4gICAgfSkoKTtcbiAgICByZXR1cm4gdGhpcy5jbG9zaW5nO1xuICB9XG4gIHByaXZhdGUgYWRtaXQ8VD4ob3BlcmF0aW9uOiAoKSA9PiBQcm9taXNlPFQ+KTogUHJvbWlzZTxUPiB7XG4gICAgdGhpcy5hc3NlcnRPcGVuKCk7XG4gICAgbGV0IGZpbmlzaEFkbWlzc2lvbiE6ICgpID0+IHZvaWQ7XG4gICAgY29uc3QgYWRtaXNzaW9uID0gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHsgZmluaXNoQWRtaXNzaW9uID0gcmVzb2x2ZTsgfSk7XG4gICAgdGhpcy5hZG1pc3Npb25zLmFkZChhZG1pc3Npb24pO1xuICAgIHJldHVybiAoYXN5bmMgKCkgPT4ge1xuICAgICAgdHJ5IHsgcmV0dXJuIGF3YWl0IG9wZXJhdGlvbigpOyB9XG4gICAgICBmaW5hbGx5IHsgdGhpcy5hZG1pc3Npb25zLmRlbGV0ZShhZG1pc3Npb24pOyBmaW5pc2hBZG1pc3Npb24oKTsgfVxuICAgIH0pKCk7XG4gIH1cbiAgcHJpdmF0ZSBhc3NlcnRPcGVuKCk6IHZvaWQgeyBpZiAodGhpcy5jbG9zZWQpIHRocm93IG5ldyBFcnJvcignQXBwbGljYXRpb24gaXMgY2xvc2VkJyk7IH1cbn1cblxuZnVuY3Rpb24gc2VsZWN0UHJvamVjdChzb3VyY2U6IFByb2plY3REZWZpbml0aW9uLCByZXF1ZXN0OiBSdW5SZXF1ZXN0KTogUHJvamVjdERlZmluaXRpb24ge1xuICBmb3IgKGNvbnN0IGlkcyBvZiBbcmVxdWVzdC5ncm91cElkcywgcmVxdWVzdC5jYXNlSWRzXSkgaWYgKGlkcyAmJiBuZXcgU2V0KGlkcykuc2l6ZSAhPT0gaWRzLmxlbmd0aCkgdGhyb3cgbmV3IFJ1blNlbGVjdGlvbkVycm9yKCdEdXBsaWNhdGUgc2VsZWN0aW9uIElEcycpO1xuICBpZiAocmVxdWVzdC5tb2RlICYmICFbJ2F1dG8nLCAnbW9kZWwnLCAncmVwbGF5J10uaW5jbHVkZXMocmVxdWVzdC5tb2RlKSkgdGhyb3cgbmV3IFJ1blNlbGVjdGlvbkVycm9yKCdJbnZhbGlkIGV4ZWN1dGlvbiBtb2RlJyk7XG4gIGlmIChyZXF1ZXN0LnN0YW5kYWxvbmUgJiYgcmVxdWVzdC5ncm91cElkcz8ubGVuZ3RoKSB0aHJvdyBuZXcgUnVuU2VsZWN0aW9uRXJyb3IoJ0Nob29zZSBlaXRoZXIgYSBncm91cCBvciBzdGFuZGFsb25lIGV4ZWN1dGlvbicpO1xuICBpZiAocmVxdWVzdC5jYXNlSWRzPy5sZW5ndGggJiYgIXJlcXVlc3Quc3RhbmRhbG9uZSAmJiByZXF1ZXN0Lmdyb3VwSWRzPy5sZW5ndGggIT09IDEpIHRocm93IG5ldyBSdW5TZWxlY3Rpb25FcnJvcignQ2FzZSBzZWxlY3Rpb24gcmVxdWlyZXMgb25lIGdyb3VwIG9yIC0tc3RhbmRhbG9uZScpO1xuICBmb3IgKGNvbnN0IGlkIG9mIHJlcXVlc3QuZ3JvdXBJZHMgPz8gW10pIGlmICghc291cmNlLmdyb3Vwc1tpZF0pIHRocm93IG5ldyBSdW5TZWxlY3Rpb25FcnJvcihgVW5rbm93biBncm91cCAnJHtpZH0nYCk7XG4gIGZvciAoY29uc3QgaWQgb2YgcmVxdWVzdC5jYXNlSWRzID8/IFtdKSBpZiAoIXNvdXJjZS5jYXNlc1tpZF0pIHRocm93IG5ldyBSdW5TZWxlY3Rpb25FcnJvcihgVW5rbm93biBjYXNlICcke2lkfSdgKTtcbiAgY29uc3QgcHJvamVjdCA9IHN0cnVjdHVyZWRDbG9uZShzb3VyY2UpO1xuICBwcm9qZWN0LmNhc2VzID0gT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKHByb2plY3QuY2FzZXMpLmZpbHRlcigoW2lkLCBpdGVtXSkgPT4gaXRlbS5lbmFibGVkICYmICghcmVxdWVzdC5jYXNlSWRzIHx8IHJlcXVlc3QuY2FzZUlkcy5pbmNsdWRlcyhpZCkpKSk7XG4gIHByb2plY3QuZ3JvdXBzID0gcmVxdWVzdC5zdGFuZGFsb25lID8ge30gOiBPYmplY3QuZnJvbUVudHJpZXMoT2JqZWN0LmVudHJpZXMocHJvamVjdC5ncm91cHMpLmZpbHRlcigoW2lkLCBncm91cF0pID0+IGdyb3VwLmVuYWJsZWQgJiYgKCFyZXF1ZXN0Lmdyb3VwSWRzIHx8IHJlcXVlc3QuZ3JvdXBJZHMuaW5jbHVkZXMoaWQpKSkubWFwKChbaWQsIGdyb3VwXSkgPT4gW2lkLCB7IC4uLmdyb3VwLCBjYXNlczogZ3JvdXAuY2FzZXMuZmlsdGVyKChjYXNlSWQpID0+IEJvb2xlYW4ocHJvamVjdC5jYXNlc1tjYXNlSWRdKSkgfV0pLmZpbHRlcigoWywgZ3JvdXBdKSA9PiAoZ3JvdXAgYXMgUHJvamVjdERlZmluaXRpb25bJ2dyb3VwcyddW3N0cmluZ10pLmNhc2VzLmxlbmd0aCkpO1xuICBpZiAoIXJlcXVlc3Quc3RhbmRhbG9uZSAmJiByZXF1ZXN0LmNhc2VJZHM/LnNvbWUoKGlkKSA9PiAhT2JqZWN0LnZhbHVlcyhwcm9qZWN0Lmdyb3Vwcykuc29tZSgoZ3JvdXApID0+IGdyb3VwLmNhc2VzLmluY2x1ZGVzKGlkKSkpKSB0aHJvdyBuZXcgUnVuU2VsZWN0aW9uRXJyb3IoJ1NlbGVjdGVkIGNhc2UgZG9lcyBub3QgYmVsb25nIHRvIHRoZSBzZWxlY3RlZCBlbmFibGVkIGdyb3VwJyk7XG4gIGlmICghKHJlcXVlc3Quc3RhbmRhbG9uZSA/IE9iamVjdC5rZXlzKHByb2plY3QuY2FzZXMpLmxlbmd0aCA6IE9iamVjdC5rZXlzKHByb2plY3QuZ3JvdXBzKS5sZW5ndGgpKSB0aHJvdyBuZXcgUnVuU2VsZWN0aW9uRXJyb3IoJ25vIHJ1bm5hYmxlIGl0ZW1zIGluIHRoZSBzZWxlY3RlZCBwbGFuJyk7XG4gIHJldHVybiBwcm9qZWN0O1xufVxuZnVuY3Rpb24gaXNSdW5JZChpZDogc3RyaW5nKTogYm9vbGVhbiB7IHJldHVybiAvXltBLVphLXowLTldW0EtWmEtejAtOS5fLV0qJC8udGVzdChpZCkgJiYgIWlkLmVuZHNXaXRoKCcuJyk7IH1cbmZ1bmN0aW9uIHZhbGlkUnVuSWQoaWQ6IHN0cmluZyk6IHZvaWQgeyBpZiAoIWlzUnVuSWQoaWQpKSB0aHJvdyBuZXcgRXJyb3IoJ0ludmFsaWQgbG9jYWwgcnVuIElEJyk7IH1cbmZ1bmN0aW9uIG1pc3NpbmcoZXJyb3I6IHVua25vd24pOiBib29sZWFuIHsgcmV0dXJuIChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgPT09ICdFTk9FTlQnOyB9XG4iXSwibWFwcGluZ3MiOiJBQUFBLFNBQVNBLFVBQVUsUUFBUSxhQUFhO0FBQ3hDLFNBQVNDLEtBQUssRUFBRUMsUUFBUSxFQUFFQyxPQUFPLEVBQUVDLFNBQVMsRUFBRUMsTUFBTSxRQUFRLGtCQUFrQjtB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