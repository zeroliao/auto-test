import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const tempRoot = await mkdtemp(join(tmpdir(), 'autotest-production-smoke-'));
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run this smoke test through npm so npm_execpath is available');
function npm(args) { return execFileSync(process.execPath, [npmCli, ...args], { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }); }

try {
  npm(['pack', '--pack-destination', tempRoot]);
  const archive = join(tempRoot, (await readdir(tempRoot)).find((name) => name.endsWith('.tgz')));
  const installRoot = join(tempRoot, 'install');
  npm(['install', '--omit=dev', '--ignore-scripts', '--offline', '--prefix', installRoot, archive]);
  const packageRoot = join(installRoot, 'node_modules', 'autotest');
  const runtimeImport = execFileSync(process.execPath, ['--input-type=module', '-e', "import { executeReplayProgram, resolveVariables } from 'autotest/runtime'; if (typeof executeReplayProgram !== 'function' || resolveVariables('ok', {}) !== 'ok') process.exit(1);"], { cwd: installRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  void runtimeImport;
  const cli = execFileSync(process.execPath, [join(packageRoot, 'dist/cli/main.js'), 'help'], { cwd: installRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  if (!cli.includes('autotest run')) throw new Error('Installed CLI did not print its command help');
  const generatedRoot = join(tempRoot, 'generated');
  execFileSync(process.execPath, [join(packageRoot, 'dist/cli/main.js'), 'fixtures', 'generate', '--root', tempRoot, '--out', generatedRoot], { cwd: installRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const loadGenerated = `import { ProjectRepository } from ${JSON.stringify(pathToFileURL(join(packageRoot, 'dist/project/repository.js')).href)}; const project = await new ProjectRepository(${JSON.stringify(generatedRoot)}).load(); if (!project.cases['normal-login'] && Object.keys(project.cases).length < 10) throw new Error('Generated matrix cases were not loaded');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', loadGenerated], { cwd: installRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  process.stdout.write('Production install smoke passed with dev dependencies omitted.\n');
} finally {
  const relativePath = relative(resolve(tmpdir()), resolve(tempRoot));
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) throw new Error('Refusing to remove a path outside the temporary directory');
  await rm(tempRoot, { recursive: true, force: true });
}
