import { z } from 'zod';
import { ManagedVariablesSchema, InputNameSchema, InputValuesSchema, InputVariableBindingsSchema, RunBindingsSchema } from '../domain/definitions.js';
import { CaseDeletionError } from '../project/repository.js';
import { bindInputs, caseOverrides, caseVariableOverrides, InputBindingError } from '../project/inputs.js';
import type { FastifyInstance } from 'fastify';
import { compileCandidate, typecheckGeneratedSource } from '../scripts/compiler.js';
import { dependencyFingerprint } from '../scripts/activation.js';
import { RunSelectionError, type ApplicationService } from '../app/service.js';
import type { RunRequest } from '../domain/execution.js';
import { ReplayUnavailableError, type VersionSelection } from '../scripts/versions.js';
import { projectFiles, registerFileRoutes } from './files.js';
import { registerEventRoutes } from './events.js';

const selectionSchema = z.array(z.object({ caseId: z.string().min(1), version: z.string().regex(/^[a-f0-9]{64}$/), groupId: z.string().min(1).optional(), ...RunBindingsSchema.shape }).strict()).max(500);
const runSchema = z.object({ groupIds: z.array(z.string().min(1)).optional(), caseIds: z.array(z.string().min(1)).optional(), standalone: z.boolean().optional(), mode: z.enum(['auto', 'model', 'replay']).optional(), headed: z.boolean().optional(), ...RunBindingsSchema.shape, rows: z.record(z.string().min(1), z.array(InputValuesSchema).min(1)).optional(), rowVariables: z.record(z.string().min(1), z.array(InputVariableBindingsSchema).min(1)).optional() }).strict();
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function registerRoutes(server: FastifyInstance, application: ApplicationService): void {
  server.get('/api/project', async () => {
    const [project, keys, files] = await Promise.all([application.loadProject(), application.modelKeyStatus(), projectFiles(application)]);
    return { project, files, localConfiguration: { modelKeysConfigured: keys } };
  });

  const caseIds = z.array(z.string().min(1)).min(1);
  server.post<{ Body: unknown }>('/api/cases/deletion-preview', async (request, reply) => {
    const parsed = z.object({ ids: caseIds }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '请选择要删除的用例。' });
    try { return await application.repository.planCaseDeletion(parsed.data.ids); }
    catch (error) {
      if (error instanceof CaseDeletionError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });
  server.post<{ Body: unknown }>('/api/cases/delete', async (request, reply) => {
    const parsed = z.object({ ids: caseIds, revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '请重新确认要删除的用例。' });
    try {
      await application.repository.deleteCases(parsed.data.ids, parsed.data.revision);
      return { deleted: parsed.data.ids };
    } catch (error) {
      if (error instanceof CaseDeletionError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });

  server.post<{ Body: unknown }>('/api/groups/deletion-preview', async (request, reply) => {
    const parsed = z.object({ id: z.string().min(1) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '请选择要删除的分组。' });
    try { return await application.repository.planGroupDeletion(parsed.data.id); }
    catch (error) { return reply.code(error instanceof CaseDeletionError ? 409 : 400).send({ error: application.redact((error as Error).message) }); }
  });

  server.post<{ Body: unknown }>('/api/groups/delete', async (request, reply) => {
    const parsed = z.object({ id: z.string().min(1), revision: z.string().min(1) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '无效的分组删除请求。' });
    try {
      await application.repository.deleteGroup(parsed.data.id, parsed.data.revision);
      return { deleted: parsed.data.id };
    } catch (error) { return reply.code(error instanceof CaseDeletionError ? 409 : 400).send({ error: application.redact((error as Error).message) }); }
  });

  server.get('/api/variables', async () => application.repository.readVariables());
  server.put<{ Body: unknown }>('/api/variables', async (request, reply) => {
    const parsed = z.object({ variables: ManagedVariablesSchema, expectedEtag: z.string().nullable() }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '变量名称、类型或绑定格式无效。' });
    try { return await application.repository.saveVariables(parsed.data.variables, parsed.data.expectedEtag); }
    catch (error) {
      const message = error instanceof Error ? error.message : '变量保存失败';
      return reply.code(message.includes('其他操作修改') ? 409 : 400).send({ error: message });
    }
  });

  registerFileRoutes(server, application);
  registerEventRoutes(server, application);

  server.post<{ Body: RunRequest }>('/api/runs', async (request, reply) => {
    const parsed = runSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid run request' });
    try {
      const result = await application.run(parsed.data);
      void result.completion.catch(() => undefined);
      return reply.code(202).send({ runId: result.runId });
    } catch (error) {
      if (error instanceof RunSelectionError || error instanceof InputBindingError) return reply.code(400).send({ error: error.message });
      if (error instanceof ReplayUnavailableError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });

  server.get('/api/runs', async () => application.listRuns());
  server.get<{ Params: { id: string } }>('/api/runs/:id', async (request, reply) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(request.params.id) || request.params.id.endsWith('.')) return reply.code(400).send({ error: 'Invalid run identifier' });
    const result = await application.getRun(request.params.id);
    return result ? result : reply.code(404).send({ error: 'Run not found' });
  });
  server.post<{ Params: { id: string } }>('/api/runs/:id/cancel', async (request, reply) => {
    const run = (await application.listRuns()).find((item) => item.runId === request.params.id);
    if (!run) return reply.code(404).send({ error: 'Run not found' });
    if (run.status !== 'running') return reply.code(409).send({ error: 'Run is already complete' });
    application.cancelRun(request.params.id);
    return { cancelled: true };
  });

  server.get('/api/scripts', async () => {
    const project = await application.loadProject();
    const cases = await Promise.all(Object.keys(project.cases).map(async (caseId) => {
      const candidates = await application.versions.list(caseId);
      const applicable: string[] = [];
      const active = await application.versions.activePointer(caseId);
      if (active) {
        const dependencies = candidates.find(candidate => candidate.version === active.selection.version)?.dependencies ?? [];
        const scopes = ['', ...Object.values(project.groups).filter(group => group.enabled && group.cases.includes(caseId)).map(group => group.id)];
        for (const groupId of scopes) {
          try {
            const fingerprint = await dependencyFingerprint(project, { caseId, ...(groupId ? { groupId } : {}) }, dependencies);
            if (await application.versions.active(caseId, fingerprint)) applicable.push(groupId);
          } catch { /* An unavailable dependency makes this scope inapplicable. */ }
        }
      }
      return { caseId, versions: candidates, activeForGroups: applicable.filter(Boolean), activeStandalone: applicable.includes(''), ...(active ? { active } : {}) };
    }));
    return { cases };
  });
  server.post<{ Body: unknown }>('/api/scripts/candidates', async (request, reply) => {
    const schema = z.object({ caseId: z.string().min(1), source: z.string().min(1), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), dependencies: z.array(z.string()), sourceRunId: z.string().min(1), mode: z.enum(['script', 'hybrid']).default('script'), requiredSecrets: z.array(InputNameSchema).optional() }).strict();
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid candidate' });
    try { typecheckGeneratedSource(parsed.data.source); return reply.code(201).send(await application.versions.create(parsed.data)); }
    catch (error) { return reply.code(400).send({ error: application.redact((error as Error).message) }); }
  });
  server.post<{ Body: unknown }>('/api/scripts/bindings', async (request, reply) => {
    const parsed = selectionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid version selections' });
    const project = await application.loadProject();
    return Promise.all(parsed.data.map(async (selected) => {
      try {
        const candidate = await application.versions.get(selected);
        const definition = project.cases[selected.caseId];
        if (!definition) return '用例已移除';
        bindInputs(definition, await application.inputProfile(project, selected), caseOverrides(selected, selected.caseId), candidate.requiredSecrets, caseVariableOverrides(selected, selected.caseId));
        return null;
      } catch (error) { return application.redact((error as Error).message); }
    }));
  });
  server.post<{ Body: unknown }>('/api/scripts/migrate', async (request, reply) => {
    const parsed = selectionSchema.safeParse([request.body]);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid version selection' });
    const selected = parsed.data[0]!;
    try {
      const previous = await application.versions.get(selected);
      const run = await application.getRun(previous.sourceRunId);
      const matches = run?.cases.filter(item => item.caseId === selected.caseId && item.operationRecord && (!previous.sourceExecutionId || item.executionId === previous.sourceExecutionId)) ?? [];
      const project = await application.loadProject();
      const definition = project.cases[selected.caseId];
      if (!definition || matches.length !== 1) throw new Error('找不到唯一的原始录制。请重新录制，或在源码中补齐定位器和变量引用。');
      const fingerprint = await dependencyFingerprint(project, selected, previous.dependencies);
      if (fingerprint !== previous.fingerprint) throw new Error('用例或依赖已变化，请重新录制后生成候选。');
      const compiled = compileCandidate({ caseId: selected.caseId, operations: matches[0]!.operationRecord!.operations, steps: definition.mode === 'steps' ? definition.steps : [] });
      if (!compiled.requiredSecrets.length) throw new Error('原始录制缺少可迁移的敏感输入定位器。请重新录制，或在源码中补齐定位器和变量引用。');
      return reply.code(201).send(await application.versions.create({ ...compiled, caseId: selected.caseId, fingerprint, dependencies: previous.dependencies, sourceRunId: previous.sourceRunId, sourceExecutionId: matches[0]!.executionId }));
    } catch (error) { return reply.code(400).send({ error: application.redact((error as Error).message) }); }
  });
  server.post<{ Body: unknown }>('/api/scripts/validate', async (request, reply) => {
    const parsed = selectionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid version selections' });
    return application.validateVersions(parsed.data as VersionSelection[]);
  });
  server.post<{ Body: { selections?: unknown; strategy?: unknown } }>('/api/scripts/activate', async (request, reply) => {
    const parsed = selectionSchema.safeParse(request.body?.selections);
    if (!parsed.success || !['direct', 'validated'].includes(String(request.body?.strategy))) return reply.code(400).send({ error: 'Invalid activation request' });
    return application.activateVersions(parsed.data as VersionSelection[], request.body.strategy as 'direct' | 'validated');
  });

  server.get('/api/handoffs', async () => ({ handoffs: application.handoffs.list() }));
  server.post<{ Params: { id: string } }>('/api/handoffs/:id/resume', async (request, reply) => {
    try { application.handoffs.resume(request.params.id); return { resumed: true }; }
    catch { return reply.code(404).send({ error: 'Handoff not found or already complete' }); }
  });
  server.post<{ Params: { id: string } }>('/api/handoffs/:id/cancel', async (request, reply) => {
    try { application.handoffs.cancel(request.params.id); return { cancelled: true }; }
    catch { return reply.code(404).send({ error: 'Handoff not found or already complete' }); }
  });

  server.put<{ Body: unknown }>('/api/settings/input-secret', async (request, reply) => {
    const parsed = z.object({ alias: InputNameSchema, value: z.string().min(1).optional() }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '无效的密钥别名或值' });
    await application.saveInputSecret(parsed.data.alias, parsed.data.value);
    return { updated: true };
  });

  server.put<{ Body: { modelId?: unknown; apiKey?: unknown; deleteKey?: unknown; path?: unknown; content?: unknown; expectedEtag?: unknown } }>('/api/settings', async (request, reply) => {
    if (request.body?.path !== undefined) {
      const { path, content, expectedEtag } = request.body;
      if (typeof path !== 'string' || !/^autotest\.(?:config\.ts|ya?ml)$/.test(path) || typeof content !== 'string' || (expectedEtag !== null && typeof expectedEtag !== 'string')) return reply.code(400).send({ error: 'Invalid settings file' });
      try { return await application.repository.writeFile(path, content, expectedEtag); }
      catch (error) {
        return reply.code(error instanceof Error && /etag conflict/i.test(error.message) ? 409 : 400).send({ error: 'Settings could not be saved; reload the current file before retrying' });
      }
    }
    const { modelId, apiKey, deleteKey } = request.body ?? {};
    if (typeof modelId !== 'string' || !idPattern.test(modelId) || (apiKey !== undefined && typeof apiKey !== 'string') || (deleteKey !== undefined && typeof deleteKey !== 'boolean')) return reply.code(400).send({ error: 'Invalid settings request' });
    if (deleteKey) await application.deleteLocalKey(modelId);
    else if (typeof apiKey === 'string' && apiKey.length) await application.setLocalKey(modelId, apiKey);
    return { updated: true, modelKeysConfigured: await application.modelKeyStatus() };
  });
}

