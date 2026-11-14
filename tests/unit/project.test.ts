import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectRepository } from '../../src/project/repository.js';
import { resolveProjectPath } from '../../src/project/paths.js';
import { bindInputs } from '../../src/project/inputs.js';
import { validateProject } from '../../src/project/schema.js';
import { resolveVariables } from '../../src/project/variables.js';
import { temporaryProject } from '../support/project.js';

const projects: Array<{ dispose(): Promise<void> }> = [];
async function project() {
  const value = await temporaryProject();
  projects.push(value);
  return value;
}
afterEach(async () => { await Promise.all(projects.splice(0).map((item) => item.dispose())); });

async function writeConfig(root: string, text: string) { await writeFile(join(root, 'autotest.yaml'), text); }

describe('project repository', () => {
  it('validates saved references and resolves managed defaults and runtime overrides by type', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    await writeConfig(root, 'baseURL: http://localhost:3000\n');
    const source = 'id: sample\nname: Sample\nmode: natural\ndescription: Use ${inputs.account}\n';
    await expect(repository.writeFile('cases/sample.yaml', source, null)).rejects.toThrow(/account/);
    await repository.saveVariables({ qa: { type: 'string', value: 'default account' }, alt: { type: 'string', value: 'runtime account' } }, null);
    await repository.writeFile('cases/sample.yaml', source + 'inputs: { account: { type: string, required: true, defaultVariable: qa } }\n', null);
    const { variables } = await repository.readVariables();
    const definition = (await repository.load()).cases.sample!;
    expect(bindInputs(definition, { values: {}, secrets: {}, variables }, {}).values).toEqual({ account: 'default account' });
    expect(bindInputs(definition, { values: {}, secrets: {}, variables }, {}, [], { account: 'alt' }).values).toEqual({ account: 'runtime account' });
    await expect(repository.saveVariables({}, (await repository.readVariables()).etag)).rejects.toThrow(/qa/);
  });

  it('deletes case batches atomically and rejects stale selections or outstanding references', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    await mkdir(join(root, 'cases'), { recursive: true });
    const parent = 'id: parent\nname: Parent\nmode: steps\nsteps:\n  - type: foreach\n    items: [1]\n    as: item\n    steps: [{ type: case, ref: child }]\n';
    const child = 'id: child\nname: Child\nmode: natural\ndescription: Check child\n';
    await writeFile(join(root, 'cases', 'arbitrary-name.yaml'), child);
    await writeFile(join(root, 'cases', 'parent.yaml'), parent);
    await writeConfig(root, 'baseURL: http://localhost:3000\ncases: [cases/*.yaml]\ngroups:\n  g: {id: g, name: Group, cases: [parent]}\n');
    await expect(repository.planCaseDeletion(['child'])).rejects.toThrow(/parent/);
    await expect(repository.planCaseDeletion(['parent', 'child'])).rejects.toThrow(/g/);
    await writeConfig(root, 'baseURL: http://localhost:3000\ncases: [cases/*.yaml]\n');
    const ids = ['parent', 'child'];
    const { revision } = await repository.planCaseDeletion(ids);
    await writeFile(join(root, 'cases', 'arbitrary-name.yaml'), child.replace('Child', 'Updated'));
    await expect(repository.deleteCases(ids, revision)).rejects.toThrow(/已修改/);
    expect(await readFile(join(root, 'cases', 'parent.yaml'), 'utf8')).toBe(parent);
    await repository.deleteCases(ids, (await repository.planCaseDeletion(ids)).revision);
    expect((await repository.load()).cases).toEqual({});
    await expect(readFile(join(root, 'cases', 'arbitrary-name.yaml'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('deletes a group file after a revision check', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    await mkdir(join(root, 'groups'), { recursive: true });
    await writeFile(join(root, 'groups', 'suite.yaml'), 'id: suite\nname: Suite\ncases: []\n');
    await writeConfig(root, 'baseURL: http://localhost:3000\ngroups: [groups/suite.yaml]\n');

    const stale = await repository.planGroupDeletion('suite');
    await writeFile(join(root, 'groups', 'suite.yaml'), 'id: suite\nname: Updated\ncases: []\n');
    await expect(repository.deleteGroup('suite', stale.revision)).rejects.toThrow(/已修改/);
    const plan = await repository.planGroupDeletion('suite');
    await repository.deleteGroup('suite', plan.revision);

    expect((await repository.load()).groups).toEqual({});
    await expect(readFile(join(root, 'groups', 'suite.yaml'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('deletes the last group matched by a configured glob', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    await mkdir(join(root, 'groups'), { recursive: true });
    await writeFile(join(root, 'groups', 'suite.yaml'), 'id: suite\nname: Suite\ncases: []\n');
    const config = 'baseURL: http://localhost:3000\ngroups: [groups/**/*.yaml]\n';
    await writeConfig(root, config);

    const plan = await repository.planGroupDeletion('suite');
    await repository.deleteGroup('suite', plan.revision);

    expect((await repository.load()).groups).toEqual({});
    expect(await readFile(join(root, 'autotest.yaml'), 'utf8')).toBe(config);
    await expect(readFile(join(root, 'groups', 'suite.yaml'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes a TypeScript case and removes explicit file entries from the config', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    const config = join(root, 'autotest.config.ts');
    await writeFile(config, `const makeCases = () => ({ keep: { id: 'keep', name: 'Keep', mode: 'natural', description: 'Own case' }, remove: { id: 'remove', name: 'Remove', mode: 'natural', description: 'Remove' } });\nexport default { baseURL: 'http://localhost:3000', cases: makeCases() };`);
    const inline = ['remove'];
    await repository.deleteCases(inline, (await repository.planCaseDeletion(inline)).revision);
    expect(Object.keys((await repository.load()).cases)).toEqual(['keep']);

    await mkdir(join(root, 'cases'));
    await writeFile(join(root, 'cases/one.yaml'), 'id: one\nname: One\nmode: natural\ndescription: One\n');
    await writeFile(config, "export default { baseURL: 'http://localhost:3000', cases: ['cases/one.yaml'] };");
    const files = ['one'];
    await repository.deleteCases(files, (await repository.planCaseDeletion(files)).revision);
    expect((await repository.load()).cases).toEqual({});
    expect(await readFile(config, 'utf8')).toContain('cases: []');
  });

  it('removes an inline YAML case while preserving neighboring configuration', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    await writeConfig(root, 'baseURL: http://localhost:3000\ncases:\n  # Keep this comment\n  keep: {id: keep, name: Keep, mode: natural, description: Keep}\n  remove: {id: remove, name: Remove, mode: natural, description: Remove}\n');
    const ids = ['remove'];
    await repository.deleteCases(ids, (await repository.planCaseDeletion(ids)).revision);
    expect(Object.keys((await repository.load()).cases)).toEqual(['keep']);
    expect(await readFile(join(root, 'autotest.yaml'), 'utf8')).toContain('# Keep this comment');
  });

  it('provides safe, configurable execution limits for existing projects', () => {
    const base = { root: '.', baseURL: 'http://localhost:3000', cases: {}, groups: {} };
    expect(validateProject(base).execution).toEqual({
      agent: { maxTurns: 60, maxOutputTokens: 4096 },
      model: { assertionOutputTokens: 1200, diagnosisOutputTokens: 1600, retryAttempts: 10, retryInitialDelayMs: 250 },
      observation: { maxElements: 500, maxFrames: 100 },
    });
    expect(validateProject({ ...base, execution: { agent: { maxTurns: 24 } } }).execution.agent).toEqual({ maxTurns: 24, maxOutputTokens: 4096 });
    expect(() => validateProject({ ...base, execution: { agent: { maxTurns: 0 } } })).toThrow();
    expect(() => validateProject({ ...base, execution: { model: { retryAttempts: 0 } } })).toThrow();
  });

  it('accepts shared, separate, and partial model routes while preserving legacy projects', () => {
    const base = { root: '.', baseURL: 'http://localhost:3000', cases: {}, groups: {} };
    const models = {
      fast: { adapter: 'compatible', baseURL: 'https://models.example/v1', model: 'fast-model' },
      vision: { adapter: 'compatible', baseURL: 'https://models.example/v1', model: 'vision-model' },
    };

    expect(validateProject({ ...base, models, modelRoutes: { text: 'fast', vision: 'fast' } }).modelRoutes)
      .toEqual({ text: 'fast', vision: 'fast' });
    expect(validateProject({ ...base, models, modelRoutes: { text: 'fast', vision: 'vision' } }).modelRoutes)
      .toEqual({ text: 'fast', vision: 'vision' });
    expect(validateProject({ ...base, models, modelRoutes: { vision: 'vision' } }).modelRoutes)
      .toEqual({ vision: 'vision' });
    expect(validateProject({ ...base, models, defaultModel: 'fast' }).modelRoutes).toBeUndefined();
  });

  it('rejects malformed model route maps', () => {
    const base = { root: '.', baseURL: 'http://localhost:3000', cases: {}, groups: {} };
    expect(() => validateProject({ ...base, modelRoutes: { text: '' } })).toThrow();
    expect(() => validateProject({ ...base, modelRoutes: { audio: 'fast' } })).toThrow(/unrecognized key/i);
  });

  it('rejects model routes that reference missing model profiles', async () => {
    const { root } = await project();
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases: {}\ngroups: {}\nmodels:\n  fast:\n    adapter: compatible\n    baseURL: https://models.example/v1\n    model: fast-model\nmodelRoutes:\n  text: missing\n`);
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/text.*missing/i);
  });

  it('loads natural and step cases, retaining missing natural expectations for later confirmation', async () => {
    const { root } = await project();
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases:\n  natural:\n    id: natural\n    name: Natural\n    mode: natural\n    description: Create a record\n  steps:\n    id: steps\n    name: Steps\n    mode: steps\n    steps:\n      - type: ai\n        instruction: Open records\ngroups: {}\n`);
    const loaded = await new ProjectRepository(root).load();
    expect(loaded.cases.natural).toMatchObject({ mode: 'natural', description: 'Create a record' });
    expect(loaded.cases.natural.mode === 'natural' && loaded.cases.natural.expected).toBeUndefined();
    expect(loaded.cases.steps.mode).toBe('steps');
  });

  it('rejects duplicate YAML mapping IDs and unresolved case or script references', async () => {
    const { root } = await project();
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases:\n  same: {}\n  same: {}\n');
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/unique|duplicate/i);
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases: {}\ngroups:\n  g:\n    id: g\n    name: Group\n    cases: [missing]\n    setup:\n      - ref: scripts/fixed/missing.ts\n`);
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/missing/i);
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases:\n  c:\n    id: c\n    name: Case\n    mode: steps\n    steps:\n      - type: ai\n        instruction: Open records\ngroups:\n  g:\n    id: g\n    name: Group\n    cases: [c]\n    setup:\n      - ref: scripts/fixed/missing.ts\n`);
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/script reference does not exist/i);
  });

  it('rejects duplicate entity IDs across distinct YAML entries', async () => {
    const { root } = await project();
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases:\n  first:\n    id: duplicate\n    name: First\n    mode: natural\n    description: First case\n  second:\n    id: duplicate\n    name: Second\n    mode: natural\n    description: Second case\n`);
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/duplicate case id/i);
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases: {}\ngroups:\n  first:\n    id: duplicate\n    name: First\n    cases: []\n  second:\n    id: duplicate\n    name: Second\n    cases: []\n`);
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/duplicate group id/i);
  });

  it('rejects escaped script references after canonical path resolution', async () => {
    const { root } = await project();
    await mkdir(join(root, 'scripts', 'other'), { recursive: true });
    await writeFile(join(root, 'scripts', 'other', 'login.ts'), 'export {};');
    await writeConfig(root, `root: .\nbaseURL: http://localhost:3000\ncases: {}\ngroups:\n  g:\n    id: g\n    name: Group\n    cases: []\n    setup:\n      - ref: scripts/fixed/../other/login.ts\n`);
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/script reference is outside/i);
  });

  it('loads trusted TypeScript config through esbuild and schema validation', async () => {
    const { root } = await project();
    await writeFile(join(root, 'autotest.config.ts'), `export default { root: '.', baseURL: 'http://localhost:3000', cases: {}, groups: {} };`);
    const loaded = await new ProjectRepository(root).load();
    expect(loaded.baseURL).toBe('http://localhost:3000');
    expect(loaded.execution.agent).toEqual({ maxTurns: 60, maxOutputTokens: 4096 });
  });

  it('rejects removed model budget settings in project configuration', async () => {
    const { root } = await project();
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\nbudget:\n  maxRequests: 3\n');
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/unrecognized key|budget/i);
  });

  it('discovers YAML cases and groups under the configured canonical root', async () => {
    const { root } = await project();
    const configuredRoot = join(root, 'fixtures');
    await mkdir(join(configuredRoot, 'cases', 'nested'), { recursive: true });
    await mkdir(join(configuredRoot, 'groups'), { recursive: true });
    await writeFile(join(root, 'autotest.yaml'), 'root: fixtures\nbaseURL: http://localhost:3000\n');
    await writeFile(join(configuredRoot, 'cases', 'nested', 'c.yaml'), 'id: c\nname: Case\nmode: natural\ndescription: Test\n');
    await writeFile(join(configuredRoot, 'groups', 'g.yml'), 'id: g\nname: Group\ncases: [c]\n');
    const loaded = await new ProjectRepository(root).load();
    expect(loaded.root).toBe(await import('node:fs/promises').then(({ realpath }) => realpath(configuredRoot)));
    expect(Object.keys(loaded.cases)).toEqual(['c']);
    expect(Object.keys(loaded.groups)).toEqual(['g']);
  });

  it('loads explicit YAML file and glob lists and rejects missing or escaping files', async () => {
    const { root } = await project();
    await mkdir(join(root, 'cases'), { recursive: true });
    await writeFile(join(root, 'cases', 'c.yaml'), 'id: c\nname: Case\nmode: natural\ndescription: Test\n');
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: [cases/*.yaml]\ngroups: {}\n');
    expect(Object.keys((await new ProjectRepository(root).load()).cases)).toEqual(['c']);
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: [cases/missing.yaml]\n');
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/matched no files|no match/i);
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: [../outside.yaml]\n');
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/outside|escape|relative path/i);
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: [cases/c.yaml]\ngroups: {}\n');
    expect(Object.keys((await new ProjectRepository(root).load()).cases)).toEqual(['c']);
    await writeFile(join(root, 'cases', 'duplicate.yaml'), 'id: c\nname: Duplicate\nmode: natural\ndescription: Duplicate\n');
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: [cases/*.yaml]\n');
    await expect(new ProjectRepository(root).load()).rejects.toThrow(/duplicate case id/i);
  });

  it('accepts explicitly empty entity path lists', async () => {
    const { root } = await project();
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: []\ngroups: []\n');
    const loaded = await new ProjectRepository(root).load();
    expect(loaded.cases).toEqual({});
    expect(loaded.groups).toEqual({});
  });

  it('discovers configured files in locale-independent code-point order', async () => {
    const { root } = await project();
    await mkdir(join(root, 'cases'), { recursive: true });
    await writeFile(join(root, 'cases', 'z.yaml'), 'id: z\nname: Z\nmode: natural\ndescription: Test\n');
    await writeFile(join(root, 'cases', 'ä.yaml'), 'id: umlaut\nname: Umlaut\nmode: natural\ndescription: Test\n');
    await writeConfig(root, 'root: .\nbaseURL: http://localhost:3000\ncases: [cases/*.yaml]\ngroups: {}\n');
    expect(Object.keys((await new ProjectRepository(root).load()).cases)).toEqual(['z', 'umlaut']);
  });

  it('serializes writes and rejects stale etags', async () => {
    const { root } = await project();
    await mkdir(join(root, 'data'));
    const repository = new ProjectRepository(root);
    const first = await repository.readFile('data/value.json').catch(() => null);
    expect(first).toBeNull();
    const created = await repository.writeFile('data/value.json', 'one', null);
    expect((await repository.readFile('data/value.json')).content).toBe('one');
    await expect(repository.writeFile('data/value.json', 'two', 'stale')).rejects.toThrow(/etag|conflict/i);
    const updated = await repository.writeFile('data/value.json', 'two', created.etag);
    expect(updated.etag).not.toBe(created.etag);
    expect(await readFile(join(root, 'data/value.json'), 'utf8')).toBe('two');
    await expect(repository.writeFile('.env', 'PASSWORD=secret', null)).rejects.toThrow(/secret/i);
    await expect(repository.writeFile('scripts/other/login.ts', 'export {}', null)).rejects.toThrow(/scripts/i);
    await expect(repository.writeFile('scripts/fixed/../other/login.ts', 'export {}', null)).rejects.toThrow(/scripts/i);
    await expect(repository.writeFile('scripts\\fixed/..\\other\\login.ts', 'export {}', null)).rejects.toThrow(/scripts/i);
    await expect(repository.writeFile('scripts/fixed/%2e%2e/other/login.ts', 'export {}', null)).rejects.toThrow(/relative path/i);
    await expect(repository.writeFile('scripts/fixed/%252e%252e/other/login.ts', 'export {}', null)).rejects.toThrow(/relative path/i);
  });

  it('blocks secret aliases and link targets from reads and writes', async () => {
    const { root } = await project();
    const outside = await project();
    await writeFile(join(root, '.env'), 'PASSWORD=hidden');
    await symlink(join(root, '.env'), join(root, 'environment.txt'), 'file');
    const repository = new ProjectRepository(root);
    await expect(repository.readFile('environment.txt')).rejects.toThrow(/secret/i);
    await expect(repository.writeFile('environment.txt', 'changed', null)).rejects.toThrow(/secret/i);

    await mkdir(join(root, 'scripts', 'fixed'), { recursive: true });
    await symlink(outside.root, join(root, 'scripts', 'fixed', 'linked'), 'junction');
    await expect(repository.writeFile('scripts/fixed/linked/outside.ts', 'export {}', null)).rejects.toThrow(/outside|escapes|scripts/i);
    await writeFile(join(root, 'scripts', 'fixed', 'destination.ts'), 'original');
    await symlink(join(root, 'scripts', 'fixed', 'destination.ts'), join(root, 'scripts', 'fixed', 'alias.ts'), 'file');
    await expect(repository.writeFile('scripts/fixed/alias.ts', 'changed', null)).rejects.toThrow(/symbolic link/i);
    await writeFile(join(outside.root, 'target.ts'), 'original');
    await symlink(join(outside.root, 'target.ts'), join(root, 'scripts', 'fixed', 'target.ts'), 'file');
    await expect(repository.writeFile('scripts/fixed/target.ts', 'export {}', null)).rejects.toThrow(/outside|escapes/i);
  });
});

describe('new repository paths', () => {
  it('creates new nested case files without requiring parent directories', async () => {
    const { root } = await project();
    const repository = new ProjectRepository(root);
    const definition = 'id: new\nname: New\nmode: natural\ndescription: Run test\n';
    const created = await repository.writeFile('cases/nested/new.yaml', definition, null);
    expect((await repository.readFile('cases/nested/new.yaml')).etag).toBe(created.etag);
    expect(await readFile(join(root, 'cases/nested/new.yaml'), 'utf8')).toBe(definition);
  });
});

describe('variable resolution', () => {
  it('preserves types, interpolates scalars, and rejects missing references', () => {
    expect(resolveVariables('${item.id}', { item: { id: 7 } }, {})).toBe(7);
    expect(resolveVariables('${ inputs.count }', { inputs: { count: 7 } }, {})).toBe(7);
    expect(resolveVariables('客户-${ inputs.count }', { inputs: { count: 7 } }, {})).toBe('客户-7');
    expect(() => resolveVariables('${env.PASSWORD}', {}, {})).toThrow(/PASSWORD/);
    expect(resolveVariables('客户-${item.id}', { item: { id: 7 } }, {})).toBe('客户-7');
  });

  it('resolves recursively without evaluating expressions and rejects object interpolation', () => {
    expect(resolveVariables({ nested: ['${vars.flag}', 'x-${vars.count}'] }, { vars: { flag: true, count: 2 } }, {})).toEqual({ nested: [true, 'x-2'] });
    expect(resolveVariables('${item}', { item: { a: 1 } }, {})).toEqual({ a: 1 });
    expect(() => resolveVariables('${vars.a + 1}', { vars: {} }, {})).toThrow(/reference/i);
  });
});

describe('project path validation', () => {
  it('allows paths inside the root, including Windows case differences', async () => {
    const { root } = await project();
    await mkdir(join(root, 'Data'));
    const result = await resolveProjectPath(root, 'data/new.txt');
    expect(result.toLowerCase()).toContain(join(root, 'data').toLowerCase());
  });

  it('rejects lexical and junction escapes', async () => {
    const { root } = await project();
    await expect(resolveProjectPath(root, '../outside.txt')).rejects.toThrow(/outside|escape/i);
    const outside = await project();
    const link = join(root, 'external');
    await symlink(outside.root, link, 'junction');
    await expect(resolveProjectPath(root, 'external/file.txt')).rejects.toThrow(/outside|escape/i);
  });
});
