import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFile, writeFile, rename, unlink, mkdir, lstat, realpath, glob } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { build } from 'esbuild';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { editTypeScriptCases, editTypeScriptGroups } from './case-config.js';
import { caseInputIssues, inputDefaultIssues, valueMatchesInput } from '../domain/input-contract.js';
import { CaseSchema, ManagedVariablesSchema, type ManagedVariables, GroupSchema, ProjectSchema, walkSteps, type ProjectDefinition, type ScriptRef } from '../domain/definitions.js';
import { isAllowedScriptSource, isSecretPath, isResolvedSecretPath, resolveProjectParent, resolveProjectPath } from './paths.js';
import { parseEntityYaml, parseProjectYamlValue, validateProjectReferences } from './schema.js';

export class CaseDeletionError extends Error {}

type CaseDeletionPlan = {
  revision: string;
  cases: Array<{ id: string; name: string }>;
  expected: ProjectDefinition;
  files: Array<{ path: string; etag: string; content?: string }>;
};
type GroupDeletionPlan = {
  revision: string;
  group: { id: string; name: string };
  expected: ProjectDefinition;
  files: Array<{ path: string; etag: string; content?: string }>;
};

export class ProjectRepository {
  private static readonly locks = new Map<string, Promise<unknown>>();
  constructor(private readonly root: string) {}

  async load(): Promise<ProjectDefinition> {
    return this.withProjectLock(async () => (await this.loadState()).definition);
  }

  private async loadState() {
    let raw: unknown;
    let configName = 'autotest.config.ts';
    let configPath = await resolveProjectPath(this.root, configName);
    let configContent: string;
    try {
      configContent = await readFile(configPath, 'utf8');
      const result = await build({ entryPoints: [configPath], bundle: true, platform: 'node', format: 'esm', write: false, absWorkingDir: this.root });
      const code = result.outputFiles[0]?.text;
      if (!code) throw new Error('TypeScript project config did not produce an output module');
      const moduleUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
      const loaded = await import(moduleUrl) as { default?: unknown };
      raw = loaded.default;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      configName = 'autotest.yaml';
      configPath = await resolveProjectPath(this.root, configName);
      try { configContent = await readFile(configPath, 'utf8'); }
      catch (yamlError) {
        if ((yamlError as NodeJS.ErrnoException).code !== 'ENOENT') throw yamlError;
        configName = 'autotest.yml';
        configPath = await resolveProjectPath(this.root, configName);
        configContent = await readFile(configPath, 'utf8');
      }
      raw = parseProjectYamlValue(configContent);
    }
    const record = raw as Record<string, unknown>;
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Project configuration must be a mapping');
    const configuredRoot = typeof record.root === 'string' ? record.root : '.';
    let projectRoot: string;
    if (isAbsolute(configuredRoot) || win32.isAbsolute(configuredRoot)) {
      projectRoot = await resolveProjectPath(this.root, '.');
      if (await realpath(configuredRoot) !== projectRoot) throw new Error('Configured project root must resolve to the repository directory');
    } else {
      projectRoot = await resolveProjectPath(this.root, configuredRoot);
    }
    const caseFiles = new Map<string, { path: string; etag: string }>();
    const groupFiles = new Map<string, { path: string; etag: string }>();
    const cases = await this.loadEntities(projectRoot, record.cases, 'cases', CaseSchema, (id, path, content) => caseFiles.set(id, { path, etag: this.etag(content) }));
    const groups = await this.loadEntities(projectRoot, record.groups, 'groups', GroupSchema, (id, path, content) => groupFiles.set(id, { path, etag: this.etag(content) }));
    const definition = ProjectSchema.parse({ ...record, root: projectRoot, cases, groups });
    validateProjectReferences(definition);
    await this.validateScripts(definition);
    return { definition, caseFiles, groupFiles, configName, configContent, configuredCases: record.cases, configuredGroups: record.groups };
  }

  private async loadEntities<T extends { id: string }>(
    projectRoot: string,
    configured: unknown,
    directory: 'cases' | 'groups',
    schema: { parse(value: unknown): T },
    onFile?: (id: string, path: string, content: string) => void,
  ): Promise<Record<string, T>> {
    if (configured !== undefined && !Array.isArray(configured)) {
      if (!configured || typeof configured !== 'object') throw new Error(`${directory} must be an inline mapping or an array of YAML paths`);
      return configured as Record<string, T>;
    }
    const patterns: string[] = configured === undefined ? [`${directory}/**/*.yaml`, `${directory}/**/*.yml`]
      : configured.map((value) => {
        if (typeof value !== 'string' || !value.trim()) throw new Error(`${directory} paths must be non-empty strings`);
        return value;
      });
    const matches = new Map<string, string>();
    for (const pattern of patterns) {
      await resolveProjectPath(projectRoot, pattern);
      for await (const match of glob(pattern, { cwd: projectRoot, withFileTypes: false })) {
        if (!/\.ya?ml$/i.test(match)) continue;
        const absolute = await resolveProjectPath(projectRoot, match);
        if (isSecretPath(relative(projectRoot, absolute)) || await isResolvedSecretPath(projectRoot, absolute)) {
          throw new Error(`Secret files cannot be loaded as project ${directory}: ${match}`);
        }
        matches.set(absolute, match);
      }
    }
    const allowEmptyGlob = (directory === 'cases' || directory === 'groups') && patterns.some(pattern => /[*?\[\]{]/.test(pattern));
    if (configured !== undefined && patterns.length > 0 && matches.size === 0 && !allowEmptyGlob) throw new Error(`Configured ${directory} paths matched no files`);
    const result: Record<string, T> = {};
    const prefix = onFile ? relative(await realpath(this.root), projectRoot) : '';
    for (const file of [...matches.keys()].sort(compareCodePoint)) {
      const content = await readFile(file, 'utf8');
      const item = parseEntityYaml(content, schema);
      if (Object.hasOwn(result, item.id)) throw new Error(`Duplicate ${directory === 'cases' ? 'case' : 'group'} ID: ${item.id}`);
      result[item.id] = item;
      onFile?.(item.id, join(prefix, matches.get(file)!), content);
    }
    return result;
  }

  async planCaseDeletion(ids: readonly string[]): Promise<Pick<CaseDeletionPlan, 'revision' | 'cases'>> {
    return this.withProjectLock(async () => {
      const { revision, cases } = await this.caseDeletionPlan(ids);
      return { revision, cases };
    });
  }

  async deleteCases(ids: readonly string[], revision: string): Promise<void> {
    return this.withProjectLock(async () => {
      const plan = await this.caseDeletionPlan(ids);
      if (plan.revision !== revision) throw new CaseDeletionError('用例或项目配置已修改，请刷新后重新选择。');
      const staged: Array<{ absolute: string; backup: string; replaced: boolean }> = [];
      try {
        for (const file of plan.files) {
          const absolute = await resolveProjectPath(this.root, file.path);
          await this.assertWriteTarget(file.path, absolute);
          if (this.etag(await readFile(absolute)) !== file.etag) throw new CaseDeletionError('用例或项目配置已修改，请刷新后重新选择。');
          const backup = join(dirname(absolute), `.${randomUUID()}.case-backup`);
          await rename(absolute, backup);
          const entry = { absolute, backup, replaced: false };
          staged.push(entry);
          if (file.content !== undefined) {
            const temporary = join(dirname(absolute), `.${randomUUID()}.tmp`);
            try {
              await writeFile(temporary, file.content, { encoding: 'utf8', flag: 'wx' });
              await rename(temporary, absolute);
              entry.replaced = true;
            } finally { await unlink(temporary).catch(() => undefined); }
          }
        }
        const { definition } = await this.loadState();
        if (!isDeepStrictEqual(definition, plan.expected)) throw new CaseDeletionError('用例定义与其他项目配置相互依赖，请在源配置中移除所选用例。');
      } catch (error) {
        const restorationErrors: unknown[] = [];
        for (const { absolute, backup, replaced } of staged.reverse()) {
          try {
            if (replaced) await unlink(absolute);
            await rename(backup, absolute);
          } catch (restoreError) { restorationErrors.push(restoreError); }
        }
        if (restorationErrors.length) throw new Error('撤回删除时无法还原全部文件，请检查用例目录中的 .case-backup 文件。', { cause: new AggregateError(restorationErrors) });
        throw error;
      }
      await Promise.all(staged.map(({ backup }) => unlink(backup).catch(() => undefined)));
    });
  }

  async planGroupDeletion(id: string): Promise<Pick<GroupDeletionPlan, 'revision' | 'group'>> {
    return this.withProjectLock(async () => {
      const { revision, group } = await this.groupDeletionPlan(id);
      return { revision, group };
    });
  }

  async deleteGroup(id: string, revision: string): Promise<void> {
    return this.withProjectLock(async () => {
      const plan = await this.groupDeletionPlan(id);
      if (plan.revision !== revision) throw new CaseDeletionError('分组或项目配置已修改，请刷新后重试。');
      const staged: Array<{ absolute: string; backup: string; replaced: boolean }> = [];
      try {
        for (const file of plan.files) {
          const absolute = await resolveProjectPath(this.root, file.path);
          await this.assertWriteTarget(file.path, absolute);
          if (this.etag(await readFile(absolute)) !== file.etag) throw new CaseDeletionError('分组或项目配置已修改，请刷新后重试。');
          const backup = join(dirname(absolute), `.${randomUUID()}.group-backup`);
          await rename(absolute, backup);
          const entry = { absolute, backup, replaced: false };
          staged.push(entry);
          if (file.content !== undefined) {
            const temporary = join(dirname(absolute), `.${randomUUID()}.tmp`);
            try {
              await writeFile(temporary, file.content, { encoding: 'utf8', flag: 'wx' });
              await rename(temporary, absolute);
              entry.replaced = true;
            } finally { await unlink(temporary).catch(() => undefined); }
          }
        }
        const { definition } = await this.loadState();
        if (!isDeepStrictEqual(definition, plan.expected)) throw new CaseDeletionError('分组定义与项目配置不匹配，请刷新后重试。');
      } catch (error) {
        const restorationErrors: unknown[] = [];
        for (const { absolute, backup, replaced } of staged.reverse()) {
          try {
            if (replaced) await unlink(absolute);
            await rename(backup, absolute);
          } catch (restoreError) { restorationErrors.push(restoreError); }
        }
        if (restorationErrors.length) throw new Error('撤回删除时无法还原全部文件，请检查分组目录中的 .group-backup 文件。', { cause: new AggregateError(restorationErrors) });
        throw error;
      }
      await Promise.all(staged.map(({ backup }) => unlink(backup).catch(() => undefined)));
    });
  }

  private async groupDeletionPlan(id: string): Promise<GroupDeletionPlan> {
    const { definition, groupFiles, configName, configContent, configuredGroups } = await this.loadState();
    const group = definition.groups[id];
    if (!group) throw new CaseDeletionError(`找不到分组 ${id}，请刷新列表。`);
    const file = groupFiles.get(id);
    const files: GroupDeletionPlan['files'] = file ? [{ ...file, path: file.path }] : [];
    const inline = new Set(file ? [] : [id]);
    const root = await realpath(this.root);
    const removedPath = file ? await resolveProjectPath(root, file.path) : undefined;
    const paths = new Set<string>();
    if (removedPath && Array.isArray(configuredGroups)) {
      for (const path of configuredGroups as string[]) {
        if (removedPath === await resolveProjectPath(definition.root, path)) paths.add(path);
      }
    }
    const configEtag = this.etag(configContent);
    if (inline.size || paths.size) {
      const content = configName.endsWith('.ts')
        ? editTypeScriptGroups(configContent, inline, paths)
        : editYamlEntity(configContent, 'groups', inline, paths, '分组');
      if (content === undefined) throw new CaseDeletionError('这些分组由 TypeScript 配置动态生成，请在配置源码中移除相应定义。');
      files.push({ path: configName, etag: configEtag, content });
    }
    const expected = { ...definition, groups: Object.fromEntries(Object.entries(definition.groups).filter(([groupId]) => groupId !== id)) };
    const selected = { id: group.id, name: group.name };
    const revision = createHash('sha256').update(JSON.stringify([configName, configEtag, selected, files.map(({ path, etag }) => [path, etag])])).digest('hex');
    return { revision, group: selected, expected, files };
  }

  private async caseDeletionPlan(ids: readonly string[]): Promise<CaseDeletionPlan> {
    const selected = new Set(ids);
    if (!ids.length || selected.size !== ids.length) throw new CaseDeletionError('请选择不同的用例。');
    const { definition, caseFiles, configName, configContent, configuredCases } = await this.loadState();
    const missing = ids.filter(id => !Object.hasOwn(definition.cases, id));
    if (missing.length) throw new CaseDeletionError(`找不到用例 ${missing.join('、')}，请刷新列表。`);
    const references: string[] = [];
    for (const group of Object.values(definition.groups)) {
      const matched = group.cases.filter(id => selected.has(id));
      if (matched.length) references.push(`分组「${group.name}」（${group.id}）引用 ${matched.join('、')}`);
    }
    for (const item of Object.values(definition.cases)) {
      if (selected.has(item.id) || item.mode !== 'steps') continue;
      const matched = new Set([...walkSteps(item.steps)].flatMap(step => step.type === 'case' && selected.has(step.ref) ? [step.ref] : []));
      if (matched.size) references.push(`用例「${item.name}」（${item.id}）引用 ${[...matched].join('、')}`);
    }
    if (references.length) throw new CaseDeletionError(`请先移除这些引用：${references.join('；')}`);

    const files: CaseDeletionPlan['files'] = [];
    const inline = new Set<string>();
    for (const id of [...selected].sort(compareCodePoint)) {
      const file = caseFiles.get(id);
      if (file) files.push(file);
      else inline.add(id);
    }
    const root = await realpath(this.root);
    const removedPaths = new Set(await Promise.all(files.map(file => resolveProjectPath(root, file.path))));
    const explicitPaths = new Set<string>();
    if (Array.isArray(configuredCases)) {
      for (const path of configuredCases as string[]) {
        if (removedPaths.has(await resolveProjectPath(definition.root, path))) explicitPaths.add(path);
      }
    }
    const configEtag = this.etag(configContent);
    if (inline.size || explicitPaths.size) {
      const content = configName.endsWith('.ts')
        ? editTypeScriptCases(configContent, inline, explicitPaths)
        : editYamlCases(configContent, inline, explicitPaths);
      if (content === undefined) throw new CaseDeletionError('这些用例由 TypeScript 配置动态生成，请在配置源码中移除相应定义。');
      files.push({ path: configName, etag: configEtag, content });
    }
    const cases = ids.map(id => ({ id, name: definition.cases[id]!.name }));
    const expected = { ...definition, cases: Object.fromEntries(Object.entries(definition.cases).filter(([id]) => !selected.has(id))) };
    const revision = createHash('sha256').update(JSON.stringify([configName, configEtag, cases, files.map(({ path, etag }) => [path, etag])])).digest('hex');
    return { revision, cases, expected, files };
  }

  async readFile(path: string): Promise<{ content: string; etag: string }> {
    if (isSecretPath(path)) throw new Error('Secret files cannot be read through the project repository');
    const absolute = await resolveProjectPath(this.root, path);
    if (await isResolvedSecretPath(this.root, absolute)) throw new Error('Secret files cannot be read through the project repository');
    const content = await readFile(absolute, 'utf8');
    return { content, etag: this.etag(content) };
  }

  /**
   * Writes assume the project tree is not being concurrently modified by a hostile local process.
   * Paths and parents are revalidated before mutation, but portable Node APIs cannot bind rename
   * to an already-open directory handle; a process with filesystem access can swap a parent after
   * the last check and before rename.
   */
  async readVariables(): Promise<{ variables: ManagedVariables; etag: string | null }> {
    try {
      const path = await resolveProjectPath(this.root, '.autotest/local-config/variables.json');
      const content = await readFile(path, 'utf8');
      return { variables: ManagedVariablesSchema.parse(JSON.parse(content)), etag: this.etag(content) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { variables: {}, etag: null };
      throw error;
    }
  }

  async saveVariables(variables: ManagedVariables, expectedEtag: string | null): Promise<{ etag: string }> {
    return this.withProjectLock(async () => {
      const parsed = ManagedVariablesSchema.parse(variables);
      for (const [name, value] of Object.entries(parsed)) {
        if (!value.secret && !valueMatchesInput(value.value, value)) throw new Error(`变量 ${name} 的值需要 ${value.type} 类型`);
      }
      if ((await this.readVariables()).etag !== expectedEtag) throw new Error('变量已被其他操作修改，请刷新后重试。');
      const { definition } = await this.loadState();
      const issues = Object.values(definition.cases).flatMap(item => inputDefaultIssues(item, parsed).map(issue => `用例 ${item.id} · ${issue}`));
      if (issues.length) throw new Error(issues.join('\n'));
      const path = '.autotest/local-config/variables.json';
      const target = await resolveProjectPath(this.root, path);
      await this.assertWriteTarget(path, target, true);
      await mkdir(dirname(target), { recursive: true });
      const content = JSON.stringify(parsed, null, 2);
      const temporary = join(dirname(target), `.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await this.assertWriteTarget(path, target);
        await rename(temporary, target);
      } finally { await unlink(temporary).catch(() => undefined); }
      return { etag: this.etag(content) };
    });
  }

  async writeFile(path: string, content: string, expectedEtag: string | null): Promise<{ etag: string }> {
    if (isSecretPath(path)) throw new Error('Secret files cannot be written through the project repository');
    const absolute = await resolveProjectPath(this.root, path);
    if (await isResolvedSecretPath(this.root, absolute)) throw new Error('Secret files cannot be written through the project repository');
    const projectRoot = await realpath(this.root);
    const projectRelativePath = relative(projectRoot, absolute);
    if (projectRelativePath !== 'autotest.config.ts' && !isAllowedScriptSource(projectRelativePath)) throw new Error('Script source files are allowed only under scripts/fixed or scripts/generated');
    return this.withProjectLock(async () => {
      await this.assertWriteTarget(path, absolute, true);
      let current: string | null = null;
      try { current = this.etag(await readFile(absolute)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (current !== expectedEtag) throw new Error(`ETag conflict for '${path}'`);
      await this.validateChangedInputs(projectRelativePath, content, absolute, current !== null);
      await mkdir(dirname(absolute), { recursive: true });
      await this.assertWriteTarget(path, absolute);
      const temporary = join(dirname(absolute), `.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
        await this.assertWriteTarget(path, absolute);
        await rename(temporary, absolute);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      return { etag: this.etag(content) };
    });
  }

  private async validateChangedInputs(path: string, content: string, absolute: string, exists: boolean): Promise<void> {
    const normalized = path.replaceAll('\\', '/');
    const isCaseFile = /(?:^|\/)cases\/.+\.ya?ml$/i.test(normalized);
    if (!isCaseFile && !/^autotest\.ya?ml$/i.test(normalized)) return;
    const items = isCaseFile ? [parseEntityYaml(content, CaseSchema)] : [];
    let groups: ProjectDefinition['groups'] = {};
    try { groups = (await this.loadState()).definition.groups; }
    catch (error) { if (!((error as NodeJS.ErrnoException).code === 'ENOENT') && !/^autotest\.ya?ml$/i.test(normalized)) throw error; }
    if (!isCaseFile) {
      const next = parseProjectYamlValue(content) as { cases?: unknown; groups?: unknown };
      const before = exists ? parseProjectYamlValue(await readFile(absolute, 'utf8')) as { cases?: Record<string, unknown> } : undefined;
      if (next?.cases && typeof next.cases === 'object' && !Array.isArray(next.cases)) {
        for (const [id, item] of Object.entries(next.cases)) if (!isDeepStrictEqual(item, before?.cases?.[id])) items.push(CaseSchema.parse(item));
      }
    }
    if (!items.length) return;
    const { variables } = await this.readVariables();
    const issues = items.flatMap(item => {
      const inherited = Object.values(groups).filter(group => group.cases.includes(item.id)).flatMap(group =>
        [...group.setup, ...group.beforeEach].flatMap(ref => ref.saveAs ? [ref.saveAs] : []));
      return caseInputIssues(item, variables, inherited).map(issue => `用例 ${item.id} · ${issue}`);
    });
    if (issues.length) throw new Error(issues.join('\n'));
  }

  private async withProjectLock<T>(work: () => Promise<T>): Promise<T> {
    const root = await realpath(this.root);
    const prior = ProjectRepository.locks.get(root) ?? Promise.resolve();
    const operation = prior.catch(() => undefined).then(work);
    ProjectRepository.locks.set(root, operation);
    try { return await operation; }
    finally { if (ProjectRepository.locks.get(root) === operation) ProjectRepository.locks.delete(root); }
  }

  private etag(content: string | Buffer): string {
    return `"${createHash('sha256').update(content).digest('hex')}"`;
  }

  private async assertWriteTarget(path: string, expected: string, allowMissingParent = false): Promise<void> {
    const projectRoot = await realpath(this.root);
    const lexical = resolve(projectRoot, path.replace(/[\\/]+/g, sep));
    try {
      if ((await lstat(lexical)).isSymbolicLink()) throw new Error(`Symbolic link write targets are not allowed: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const canonical = await resolveProjectPath(this.root, path);
    if (canonical !== expected) throw new Error(`Project path changed during write: ${path}`);
    try {
      const parent = await resolveProjectParent(this.root, expected);
      if (parent !== dirname(expected)) throw new Error(`Project parent changed during write: ${path}`);
    } catch (error) { if (!allowMissingParent || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    try {
      if ((await lstat(expected)).isSymbolicLink()) throw new Error(`Symbolic link write targets are not allowed: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private async validateScripts(project: ProjectDefinition): Promise<void> {
    const refs: ScriptRef[] = [];
    for (const group of Object.values(project.groups)) refs.push(...group.setup, ...group.teardown, ...group.beforeEach);
    for (const definition of Object.values(project.cases)) {
      refs.push(...definition.beforeEach, ...definition.cleanup);
      if (definition.mode === 'steps') for (const step of walkSteps(definition.steps)) if (step.type === 'script') refs.push({ ref: step.ref });
    }
    for (const { ref } of refs) {
      const file = await resolveProjectPath(project.root, ref);
      const projectRoot = await realpath(project.root);
      if (!isAllowedScriptSource(relative(projectRoot, file))) throw new Error(`Script reference is outside scripts/fixed or scripts/generated: ${ref}`);
      try { await readFile(file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Script reference does not exist: ${ref}`);
        throw error;
      }
    }
  }
}

function editYamlCases(source: string, inline: Set<string>, paths: Set<string>): string {
  return editYamlEntity(source, 'cases', inline, paths, '用例');
}

function editYamlEntity(source: string, property: 'cases' | 'groups', inline: Set<string>, paths: Set<string>, label: string): string {
  const document = parseDocument(source);
  const entities = document.get(property, true);
  if (isMap(entities)) {
    for (const id of inline) if (!entities.delete(id)) throw new CaseDeletionError(`无法定位${label} ${id} 的 YAML 定义。`);
  } else if (isSeq(entities)) {
    for (let index = entities.items.length - 1; index >= 0; index--) {
      const entry = entities.items[index];
      if (isScalar(entry) && typeof entry.value === 'string' && paths.has(entry.value)) entities.delete(index);
    }
  } else throw new CaseDeletionError(`请在 YAML 配置中移除所选${label}的定义。`);
  return String(document);
}

function compareCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
