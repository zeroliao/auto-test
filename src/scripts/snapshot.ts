import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { build, type Loader } from 'esbuild';
import type { ProjectDefinition, ScriptRef } from '../domain/definitions.js';
import { isSecretPath, resolveProjectPath } from '../project/paths.js';

export interface ProjectSnapshot {
  id: string;
  runId: string;
  root: string;
  project: ProjectDefinition;
  fingerprint: string;
  files: Record<string, string>;
  hash: string;
  scripts: Record<string, string>;
  bundles: Record<string, string>;
}

interface CapturedBuild {
  sources: Map<string, Buffer>;
  scriptRefs: Set<string>;
  bundles: Map<string, Buffer>;
}

function digest(entries: Iterable<[string, Buffer]>): string {
  const hash = createHash('sha256');
  for (const [name, bytes] of [...entries].sort(([a], [b]) => compareCodePoint(a, b))) {
    hash.update(name).update('\0').update(bytes).update('\0');
  }
  return hash.digest('hex');
}

function compareCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function immutableProject(project: ProjectDefinition): ProjectDefinition {
  const clone = structuredClone(project);
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
  };
  freeze(clone);
  return clone;
}

function semanticProject(project: ProjectDefinition): unknown {
  const clone = structuredClone(project) as ProjectDefinition;
  delete (clone as Partial<ProjectDefinition>).root;
  for (const group of Object.values(clone.groups)) delete (group as Partial<typeof group>).video;
  return clone;
}

import { walkSteps } from '../domain/definitions.js';

function references(project: ProjectDefinition): string[] {
  const refs = new Set<string>();
  const add = (entry: ScriptRef) => refs.add(entry.ref);
  for (const group of Object.values(project.groups)) for (const entry of [...group.setup, ...group.teardown, ...group.beforeEach]) add(entry);
  for (const definition of Object.values(project.cases)) {
    for (const entry of [...definition.beforeEach, ...definition.cleanup]) add(entry);
    if (definition.mode === 'steps') for (const step of walkSteps(definition.steps)) if (step.type === 'script') refs.add(step.ref);
  }
  return [...refs];
}

function scriptPath(root: string, path: string): string {
  const rel = relative(root, path).replace(/\\/g, '/');
  if (!/^scripts\/(?:fixed|generated)\//.test(rel)) throw new Error(`Script import is outside scripts/fixed or scripts/generated: ${rel}`);
  return rel;
}

async function resolveLocalImport(importer: string, specifier: string, projectRoot?: string): Promise<string> {
  const candidate = resolve(dirname(importer), specifier);
  const extension = extname(candidate);
  const alternatives = extension === '.js' ? [candidate.slice(0, -3) + '.ts', candidate.slice(0, -3) + '.tsx', candidate]
    : extension ? [candidate] : [`${candidate}.ts`, `${candidate}.tsx`, `${candidate}.js`, resolve(candidate, 'index.ts')];
  for (const alternative of alternatives) {
    const canonical = projectRoot
      ? await resolveProjectPath(projectRoot, relative(projectRoot, alternative))
      : alternative;
    if (projectRoot) scriptPath(projectRoot, canonical);
    try {
      if ((await stat(canonical)).isFile()) return canonical;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  throw new Error(`Could not resolve local import '${specifier}' from '${importer}'; tried ${alternatives.join(', ')}`);
}

async function captureAndCompile(projectRoot: string, refs: string[]): Promise<CapturedBuild> {
  const sources = new Map<string, Buffer>();
  const scriptRefs = new Set<string>();
  const bundles = new Map<string, Buffer>();
  const runtimeEntry = resolve(import.meta.dirname, import.meta.filename.endsWith('.ts') ? '../runtime.ts' : '../runtime.js');

  for (const ref of refs) {
    const entry = await resolveProjectPath(projectRoot, ref);
    const canonicalRoot = await resolveProjectPath(projectRoot, '.');
    const normalizedRef = scriptPath(canonicalRoot, entry);
    scriptRefs.add(normalizedRef);
    let result;
    try {
      result = await build({
      absWorkingDir: projectRoot,
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      write: false,
      sourcemap: false,
      logLevel: 'silent',
      plugins: [{
        name: 'snapshot-sources',
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, async (args) => {
            if (!args.importer && args.path === entry) return { path: entry, namespace: 'snapshot-source' };
            if (args.path === 'autotest/runtime') return { path: runtimeEntry, namespace: 'autotest-runtime' };
            if (!args.path.startsWith('.') && !isAbsolute(args.path) && !win32.isAbsolute(args.path)) return { path: args.path, external: true };
            const importerIsRuntime = args.namespace === 'autotest-runtime' || args.importer === runtimeEntry || args.importer.includes(`${sep}src${sep}domain${sep}`);
            const target = await resolveLocalImport(args.importer || entry, args.path, importerIsRuntime ? undefined : canonicalRoot);
            if (!importerIsRuntime) scriptPath(canonicalRoot, target);
            return { path: target, namespace: importerIsRuntime ? 'autotest-runtime' : 'snapshot-source' };
          });
          builder.onLoad({ filter: /.*/, namespace: 'snapshot-source' }, async (args) => {
            const canonical = await resolveProjectPath(projectRoot, relative(projectRoot, args.path));
            scriptPath(canonicalRoot, canonical);
            const bytes = sources.get(canonical) ?? await readFile(canonical);
            sources.set(canonical, bytes);
            const suffix = extname(canonical).toLowerCase();
            const loader: Loader = suffix === '.tsx' ? 'tsx' : suffix === '.jsx' ? 'jsx' : suffix === '.json' ? 'json' : suffix === '.js' || suffix === '.mjs' ? 'js' : 'ts';
            return { contents: bytes, loader, resolveDir: dirname(canonical) };
          });
          builder.onLoad({ filter: /.*/, namespace: 'autotest-runtime' }, async (args) => {
            const bytes = sources.get(args.path) ?? await readFile(args.path);
            sources.set(args.path, bytes);
            return { contents: bytes, loader: 'ts', resolveDir: dirname(args.path) };
          });
        },
      }],
      });
    } catch (error) {
      throw new Error(`Compile phase failed for ${ref}: ${(error as Error).message}`, { cause: error });
    }
    const output = result.outputFiles[0]?.contents;
    if (!output) throw new Error(`Compile phase failed for ${ref}: no JavaScript output was produced`);
    bundles.set(normalizedRef, Buffer.from(output));
  }
  return { sources, scriptRefs, bundles };
}

export async function createSnapshot(project: ProjectDefinition, runId: string, captureRefs: readonly string[] = []): Promise<ProjectSnapshot> {
  const capturedProject = immutableProject(project);
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId === '.' || runId === '..') throw new Error('Invalid run ID for snapshot');
  const projectRoot = await resolveProjectPath(capturedProject.root, '.');
  const refs = [...new Set([...references(capturedProject), ...captureRefs])];
  let captured: CapturedBuild | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    captured = await captureAndCompile(projectRoot, refs);
    const unchanged = await Promise.all([...captured.sources].map(async ([path, bytes]) => {
      try { return (await readFile(path)).equals(bytes); } catch { return false; }
    }));
    if (unchanged.every(Boolean)) break;
    captured = undefined;
  }
  if (!captured) throw new Error('Snapshot phase failed: project scripts changed while the snapshot was being built');

  const lockPath = await resolveProjectPath(projectRoot, 'package-lock.json');
  try { captured.sources.set(lockPath, await readFile(lockPath)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const fingerprintSources = [...captured.sources].flatMap(([path, bytes]) => {
    const rel = path === lockPath ? 'package-lock.json' : relative(projectRoot, path).replace(/\\/g, '/');
    return /^scripts\/(fixed|generated)\//.test(rel) || rel === 'package-lock.json' ? [[rel, bytes] as [string, Buffer]] : [];
  });
  const fingerprint = createHash('sha256').update(stable(semanticProject(capturedProject))).update('\0').update(digest(fingerprintSources)).digest('hex');
  const hash = fingerprint;
  const snapshotRelative = `.autotest/runs/${runId}/snapshot`;
  const snapshotRoot = await resolveProjectPath(projectRoot, snapshotRelative);
  const runDirectory = dirname(snapshotRoot);
  await mkdir(runDirectory, { recursive: true });
  const stagingRoot = join(runDirectory, `.snapshot-${randomUUID()}`);
  await mkdir(stagingRoot);
  const scripts: Record<string, string> = {};
  for (const ref of captured.scriptRefs) {
    const source = [...captured.sources].find(([path]) => relative(projectRoot, path).replace(/\\/g, '/') === ref);
    if (source) scripts[ref] = source[1].toString('utf8');
  }
  const bundles: Record<string, string> = {};
  const files: Record<string, string> = {};
  try {
    for (const [ref, bytes] of captured.bundles) {
      const bundlePath = resolve(stagingRoot, '.compiled', `${createHash('sha256').update(ref).digest('hex')}-${hash}.mjs`);
      await mkdir(dirname(bundlePath), { recursive: true });
      await writeFile(bundlePath, bytes, { flag: 'wx' });
      const bundleRelative = relative(stagingRoot, bundlePath).replace(/\\/g, '/');
      bundles[ref] = resolve(snapshotRoot, bundleRelative);
      files[bundleRelative] = createHash('sha256').update(bytes).digest('hex');
    }
    const projectJson = Buffer.from(JSON.stringify(capturedProject, null, 2));
    captured.sources.set('project.json', projectJson);
    for (const [path, bytes] of captured.sources) {
      const rel = relative(projectRoot, path);
      const savedPath = path === 'project.json' ? 'project.json' : rel.replace(/\\/g, '/');
      if (!/^scripts\/(fixed|generated)\//.test(savedPath) && savedPath !== 'package-lock.json' && savedPath !== 'project.json') continue;
      if (isSecretPath(savedPath)) throw new Error(`Secret source cannot be included in snapshot: ${savedPath}`);
      const target = resolve(stagingRoot, savedPath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx' });
      files[savedPath] = createHash('sha256').update(bytes).digest('hex');
    }
    const manifest = { id: runId, fingerprint, files };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
    await writeFile(join(stagingRoot, 'manifest.json'), manifestBytes, { flag: 'wx' });
    await rename(stagingRoot, snapshotRoot);
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true });
    throw new Error(`Snapshot phase failed for run '${runId}': ${(error as Error).message}`, { cause: error });
  }
  return { id: runId, runId, root: snapshotRoot, project: capturedProject, fingerprint, files, hash, scripts, bundles };
}
