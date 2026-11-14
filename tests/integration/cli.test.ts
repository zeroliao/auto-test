import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CaseSchema } from '../../src/domain/definitions.js';
import { createApplication } from '../../src/app/composition.js';
import { dependencyFingerprint } from '../../src/scripts/activation.js';
import { compileCandidate } from '../../src/scripts/compiler.js';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cli = join(root, 'src/cli/main.ts');
const tsx = join(root, 'node_modules/tsx/dist/cli.mjs');

async function project(files: Record<string, string> = {}): Promise<{ root: string; dispose(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'autotest-cli-'));
  await writeFile(join(dir, 'autotest.yaml'), `baseURL: http://127.0.0.1:1\nmaxGroups: 2\nmaxCases: 4\n`);
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content);
  }
  return { root: dir, dispose: () => rm(dir, { recursive: true, force: true }) };
}

function run(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [tsx, cli, ...args], { cwd: root, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolveResult({ code, stdout, stderr }));
  });
}

const caseYaml = (id: string, enabled = true) => `id: ${id}\nname: ${id}\nenabled: ${enabled}\nmode: steps\nsteps:\n  - type: assert\n    kind: url\n    matches: '.*'\n`;
const groupYaml = (id: string, caseId: string, enabled = true) => `id: ${id}\nname: ${id}\nenabled: ${enabled}\ncases: [${caseId}]\n`;

describe('CLI application boundary', () => {
  it('defaults logging to success=false and failure=true', () => {
    const definition = CaseSchema.parse({ id: 'one', name: 'One', mode: 'natural', description: 'Inspect the page' });
    expect(definition.logging).toEqual({ success: false, failure: true });
  });

  it('accepts a group selection and rejects duplicate or standalone-conflicting selections', async () => {
    const temp = await project({ 'cases/one.yaml': caseYaml('one'), 'groups/g.yaml': groupYaml('g', 'one') });
    try {
      expect((await run(['run', '--root', temp.root, '--group', 'g'])).code).toBe(0);
      expect((await run(['run', '--root', temp.root, '--group', 'g', '--group', 'g'])).code).toBe(2);
      expect((await run(['run', '--root', temp.root, '--case', 'one', '--standalone', '--group', 'g'])).code).toBe(2);
    } finally { await temp.dispose(); }
  }, 60_000);

  it('treats disabled groups as no executable work and reports an empty plan', async () => {
    const temp = await project({ 'cases/one.yaml': caseYaml('one'), 'groups/g.yaml': groupYaml('g', 'one', false) });
    try {
      const disabled = await run(['run', '--root', temp.root, '--group', 'g']);
      const empty = await run(['run', '--root', temp.root]);
      expect(disabled.code).toBe(2);
      expect(empty.code).toBe(2);
    } finally { await temp.dispose(); }
  });

  it('resolves report IDs inside the project run directory and refuses arbitrary paths', async () => {
    const temp = await project({ 'cases/one.yaml': caseYaml('one', false) });
    try {
      const result = await run(['run', '--root', temp.root]);
      expect(result.code).toBe(2);
      const runs = await readFile(join(temp.root, '.autotest', 'runs', 'index.json'), 'utf8').catch(() => '[]');
      expect(result.stderr + runs).toContain('no runnable');
      expect((await run(['report', '--root', temp.root, '..'])).code).toBe(2);
    } finally { await temp.dispose(); }
  });

  it('returns configuration errors with exit code 2', async () => {
    const temp = await project();
    try {
      await writeFile(join(temp.root, 'autotest.yaml'), 'baseURL: not-a-url\n');
      expect((await run(['run', '--root', temp.root])).code).toBe(2);
    } finally { await temp.dispose(); }
  });

  it('runs standalone cases, returns 1 for intentional failures, and 2 for missing replay versions', async () => {
    const temp = await project({ 'cases/one.yaml': caseYaml('one'), 'groups/g.yaml': groupYaml('g', 'one') });
    try {
      expect((await run(['run', '--root', temp.root, '--case', 'one', '--standalone'])).code).toBe(0);
      expect((await run(['run', '--root', temp.root, '--case', 'one'])).code).toBe(2);
      expect((await run(['run', '--root', temp.root, '--case', 'one', '--group', 'g', '--mode', 'replay'])).code).toBe(2);
      await writeFile(join(temp.root, 'cases/one.yaml'), caseYaml('one').replace("matches: '.*'", "matches: 'never-match-this-url'"));
      const failed = await run(['run', '--root', temp.root, '--case', 'one', '--standalone']);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toContain('executionSummary');
      expect(failed.stdout).toContain('failed');
    } finally { await temp.dispose(); }
  }, 120_000);

  it('uses selection files for direct and validated activation and preserves group semantics on replay', async () => {
    const temp = await project({ 'cases/one.yaml': caseYaml('one'), 'cases/two.yaml': caseYaml('two'), 'groups/g.yaml': groupYaml('g', 'one').replace('[one]', '[one, two]') });
    try {
      const application = await createApplication(temp.root);
      const fingerprint = await dependencyFingerprint(await application.loadProject(), { caseId: 'one', groupId: 'g' });
      const compiled = compileCandidate({ caseId: 'one', operations: [], steps: [{ type: 'assert', kind: 'url', matches: '.*' }] });
      const candidate = await application.versions.create({ caseId: 'one', source: compiled.source, fingerprint, sourceRunId: 'fixture', mode: 'script', dependencies: [] });
      await application.close();
      const selectionPath = join(temp.root, 'selection.json');
      await writeFile(selectionPath, JSON.stringify([{ caseId: 'one', groupId: 'g', version: candidate.version }]));
      expect((await run(['scripts', 'enable', '--root', temp.root, '--selection', selectionPath, '--strategy', 'direct'])).code).toBe(0);
      const replay = await run(['run', '--root', temp.root, '--case', 'one', '--group', 'g', '--mode', 'replay']);
      expect(replay.code, replay.stderr || replay.stdout).toBe(0);
      expect((await run(['scripts', 'validate', '--root', temp.root, '--selection', selectionPath])).code).toBe(0);
      expect((await run(['scripts', 'enable', '--root', temp.root, '--selection', selectionPath, '--strategy', 'validated'])).code).toBe(0);
    } finally { await temp.dispose(); }
  }, 60_000);
});
