// 7bca1dea03431e1696c287250be52b5f768f4aee
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { build } from 'esbuild';
import { isSecretPath, resolveProjectPath } from '../project/paths.js';
function digest(entries) {
  const hash = createHash('sha256');
  for (const [name, bytes] of [...entries].sort(([a], [b]) => compareCodePoint(a, b))) {
    hash.update(name).update('\0').update(bytes).update('\0');
  }
  return hash.digest('hex');
}
function compareCodePoint(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function immutableProject(project) {
  const clone = structuredClone(project);
  const freeze = value => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
  };
  freeze(clone);
  return clone;
}
function semanticProject(project) {
  const clone = structuredClone(project);
  delete clone.root;
  for (const group of Object.values(clone.groups)) delete group.video;
  return clone;
}
function references(project) {
  const refs = new Set();
  const add = entry => refs.add(entry.ref);
  for (const group of Object.values(project.groups)) for (const entry of [...group.setup, ...group.teardown, ...group.beforeEach]) add(entry);
  for (const definition of Object.values(project.cases)) {
    for (const entry of [...definition.beforeEach, ...definition.cleanup]) add(entry);
    if (definition.mode === 'steps') for (const step of definition.steps) if (step.type === 'script') refs.add(step.ref);
  }
  return [...refs];
}
function scriptPath(root, path) {
  const rel = relative(root, path).replace(/\\/g, '/');
  if (!/^scripts\/(?:fixed|generated)\//.test(rel)) throw new Error(`Script import is outside scripts/fixed or scripts/generated: ${rel}`);
  return rel;
}
async function resolveLocalImport(importer, specifier, projectRoot) {
  const candidate = resolve(dirname(importer), specifier);
  const extension = extname(candidate);
  const alternatives = extension === '.js' ? [candidate.slice(0, -3) + '.ts', candidate.slice(0, -3) + '.tsx', candidate] : extension ? [candidate] : [`${candidate}.ts`, `${candidate}.tsx`, `${candidate}.js`, resolve(candidate, 'index.ts')];
  for (const alternative of alternatives) {
    const canonical = projectRoot ? await resolveProjectPath(projectRoot, relative(projectRoot, alternative)) : alternative;
    if (projectRoot) scriptPath(projectRoot, canonical);
    try {
      if ((await stat(canonical)).isFile()) return canonical;
    } catch (error) {
      var _code;
      if (!['ENOENT', 'ENOTDIR'].includes((_code = error.code) !== null && _code !== void 0 ? _code : '')) throw error;
    }
  }
  throw new Error(`Could not resolve local import '${specifier}' from '${importer}'; tried ${alternatives.join(', ')}`);
}
async function captureAndCompile(projectRoot, refs) {
  const sources = new Map();
  const scriptRefs = new Set();
  const bundles = new Map();
  const runtimeEntry = resolve(import.meta.dirname, import.meta.filename.endsWith('.ts') ? '../runtime.ts' : '../runtime.js');
  for (const ref of refs) {
    var _result$outputFiles$;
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
            builder.onResolve({
              filter: /.*/
            }, async args => {
              if (!args.importer && args.path === entry) return {
                path: entry,
                namespace: 'snapshot-source'
              };
              if (args.path === 'autotest/runtime') return {
                path: runtimeEntry,
                namespace: 'autotest-runtime'
              };
              if (!args.path.startsWith('.') && !isAbsolute(args.path) && !win32.isAbsolute(args.path)) return {
                path: args.path,
                external: true
              };
              const importerIsRuntime = args.namespace === 'autotest-runtime' || args.importer === runtimeEntry || args.importer.includes(`${sep}src${sep}domain${sep}`);
              const target = await resolveLocalImport(args.importer || entry, args.path, importerIsRuntime ? undefined : canonicalRoot);
              if (!importerIsRuntime) scriptPath(canonicalRoot, target);
              return {
                path: target,
                namespace: importerIsRuntime ? 'autotest-runtime' : 'snapshot-source'
              };
            });
            builder.onLoad({
              filter: /.*/,
              namespace: 'snapshot-source'
            }, async args => {
              var _sources$get;
              const canonical = await resolveProjectPath(projectRoot, relative(projectRoot, args.path));
              scriptPath(canonicalRoot, canonical);
              const bytes = (_sources$get = sources.get(canonical)) !== null && _sources$get !== void 0 ? _sources$get : await readFile(canonical);
              sources.set(canonical, bytes);
              const suffix = extname(canonical).toLowerCase();
              const loader = suffix === '.tsx' ? 'tsx' : suffix === '.jsx' ? 'jsx' : suffix === '.json' ? 'json' : suffix === '.js' || suffix === '.mjs' ? 'js' : 'ts';
              return {
                contents: bytes,
                loader,
                resolveDir: dirname(canonical)
              };
            });
            builder.onLoad({
              filter: /.*/,
              namespace: 'autotest-runtime'
            }, async args => {
              var _sources$get2;
              const bytes = (_sources$get2 = sources.get(args.path)) !== null && _sources$get2 !== void 0 ? _sources$get2 : await readFile(args.path);
              sources.set(args.path, bytes);
              return {
                contents: bytes,
                loader: 'ts',
                resolveDir: dirname(args.path)
              };
            });
          }
        }]
      });
    } catch (error) {
      throw new Error(`Compile phase failed for ${ref}: ${error.message}`, {
        cause: error
      });
    }
    const output = (_result$outputFiles$ = result.outputFiles[0]) === null || _result$outputFiles$ === void 0 ? void 0 : _result$outputFiles$.contents;
    if (!output) throw new Error(`Compile phase failed for ${ref}: no JavaScript output was produced`);
    bundles.set(normalizedRef, Buffer.from(output));
  }
  return {
    sources,
    scriptRefs,
    bundles
  };
}
export async function createSnapshot(project, runId, captureRefs = []) {
  const capturedProject = immutableProject(project);
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId === '.' || runId === '..') throw new Error('Invalid run ID for snapshot');
  const projectRoot = await resolveProjectPath(capturedProject.root, '.');
  const refs = [...new Set([...references(capturedProject), ...captureRefs])];
  let captured;
  for (let attempt = 0; attempt < 3; attempt++) {
    captured = await captureAndCompile(projectRoot, refs);
    const unchanged = await Promise.all([...captured.sources].map(async ([path, bytes]) => {
      try {
        return (await readFile(path)).equals(bytes);
      } catch {
        return false;
      }
    }));
    if (unchanged.every(Boolean)) break;
    captured = undefined;
  }
  if (!captured) throw new Error('Snapshot phase failed: project scripts changed while the snapshot was being built');
  const lockPath = await resolveProjectPath(projectRoot, 'package-lock.json');
  try {
    captured.sources.set(lockPath, await readFile(lockPath));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const fingerprintSources = [...captured.sources].flatMap(([path, bytes]) => {
    const rel = path === lockPath ? 'package-lock.json' : relative(projectRoot, path).replace(/\\/g, '/');
    return /^scripts\/(fixed|generated)\//.test(rel) || rel === 'package-lock.json' ? [[rel, bytes]] : [];
  });
  const fingerprint = createHash('sha256').update(stable(semanticProject(capturedProject))).update('\0').update(digest(fingerprintSources)).digest('hex');
  const hash = fingerprint;
  const snapshotRelative = `.autotest/runs/${runId}/snapshot`;
  const snapshotRoot = await resolveProjectPath(projectRoot, snapshotRelative);
  const runDirectory = dirname(snapshotRoot);
  await mkdir(runDirectory, {
    recursive: true
  });
  const stagingRoot = join(runDirectory, `.snapshot-${randomUUID()}`);
  await mkdir(stagingRoot);
  const scripts = {};
  for (const ref of captured.scriptRefs) {
    const source = [...captured.sources].find(([path]) => relative(projectRoot, path).replace(/\\/g, '/') === ref);
    if (source) scripts[ref] = source[1].toString('utf8');
  }
  const bundles = {};
  const files = {};
  try {
    for (const [ref, bytes] of captured.bundles) {
      const bundlePath = resolve(stagingRoot, '.compiled', `${createHash('sha256').update(ref).digest('hex')}-${hash}.mjs`);
      await mkdir(dirname(bundlePath), {
        recursive: true
      });
      await writeFile(bundlePath, bytes, {
        flag: 'wx'
      });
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
      await mkdir(dirname(target), {
        recursive: true
      });
      await writeFile(target, bytes, {
        flag: 'wx'
      });
      files[savedPath] = createHash('sha256').update(bytes).digest('hex');
    }
    const manifest = {
      id: runId,
      fingerprint,
      files
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
    await writeFile(join(stagingRoot, 'manifest.json'), manifestBytes, {
      flag: 'wx'
    });
    await rename(stagingRoot, snapshotRoot);
  } catch (error) {
    await rm(stagingRoot, {
      recursive: true,
      force: true
    });
    throw new Error(`Snapshot phase failed for run '${runId}': ${error.message}`, {
      cause: error
    });
  }
  return {
    id: runId,
    runId,
    root: snapshotRoot,
    project: capturedProject,
    fingerprint,
    files,
    hash,
    scripts,
    bundles
  };
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJjcmVhdGVIYXNoIiwicmFuZG9tVVVJRCIsInJlYWRGaWxlIiwibWtkaXIiLCJ3cml0ZUZpbGUiLCJyZW5hbWUiLCJybSIsInN0YXQiLCJkaXJuYW1lIiwiZXh0bmFtZSIsImlzQWJzb2x1dGUiLCJqb2luIiwicmVsYXRpdmUiLCJyZXNvbHZlIiwic2VwIiwid2luMzIiLCJidWlsZCIsImlzU2VjcmV0UGF0aCIsInJlc29sdmVQcm9qZWN0UGF0aCIsImRpZ2VzdCIsImVudHJpZXMiLCJoYXNoIiwibmFtZSIsImJ5dGVzIiwic29ydCIsImEiLCJiIiwiY29tcGFyZUNvZGVQb2ludCIsInVwZGF0ZSIsImxlZnQiLCJyaWdodCIsInN0YWJsZSIsInZhbHVlIiwiQXJyYXkiLCJpc0FycmF5IiwibWFwIiwiT2JqZWN0Iiwia2V5cyIsImtleSIsIkpTT04iLCJzdHJpbmdpZnkiLCJpbW11dGFibGVQcm9qZWN0IiwicHJvamVjdCIsImNsb25lIiwic3RydWN0dXJlZENsb25lIiwiZnJlZXplIiwiaXNGcm96ZW4iLCJjaGlsZCIsInZhbHVlcyIsInNlbWFudGljUHJvamVjdCIsInJvb3QiLCJncm91cCIsImdyb3VwcyIsInZpZGVvIiwicmVmZXJlbmNlcyIsInJlZnMiLCJTZXQiLCJhZGQiLCJlbnRyeSIsInJlZiIsInNldHVwIiwidGVhcmRvd24iLCJiZWZvcmVFYWNoIiwiZGVmaW5pdGlvbiIsImNhc2VzIiwiY2xlYW51cCIsIm1vZGUiLCJzdGVwIiwic3RlcHMiLCJ0eXBlIiwic2NyaXB0UGF0aCIsInBhdGgiLCJyZWwiLCJyZXBsYWNlIiwidGVzdCIsIkVycm9yIiwicmVzb2x2ZUxvY2FsSW1wb3J0IiwiaW1wb3J0ZXIiLCJzcGVjaWZpZXIiLCJwcm9qZWN0Um9vdCIsImNhbmRpZGF0ZSIsImV4dGVuc2lvbiIsImFsdGVybmF0aXZlcyIsInNsaWNlIiwiYWx0ZXJuYXRpdmUiLCJjYW5vbmljYWwiLCJpc0ZpbGUiLCJlcnJvciIsIl9jb2RlIiwiaW5jbHVkZXMiLCJjb2RlIiwiY2FwdHVyZUFuZENvbXBpbGUiLCJzb3VyY2VzIiwiTWFwIiwic2NyaXB0UmVmcyIsImJ1bmRsZXMiLCJydW50aW1lRW50cnkiLCJpbXBvcnQiLCJtZXRhIiwiZmlsZW5hbWUiLCJlbmRzV2l0aCIsIl9yZXN1bHQkb3V0cHV0RmlsZXMkIiwiY2Fub25pY2FsUm9vdCIsIm5vcm1hbGl6ZWRSZWYiLCJyZXN1bHQiLCJhYnNXb3JraW5nRGlyIiwiZW50cnlQb2ludHMiLCJidW5kbGUiLCJwbGF0Zm9ybSIsImZvcm1hdCIsInBhY2thZ2VzIiwid3JpdGUiLCJzb3VyY2VtYXAiLCJsb2dMZXZlbCIsInBsdWdpbnMiLCJidWlsZGVyIiwib25SZXNvbHZlIiwiZmlsdGVyIiwiYXJncyIsIm5hbWVzcGFjZSIsInN0YXJ0c1dpdGgiLCJleHRlcm5hbCIsImltcG9ydGVySXNSdW50aW1lIiwidGFyZ2V0IiwidW5kZWZpbmVkIiwib25Mb2FkIiwiX3NvdXJjZXMkZ2V0IiwiZ2V0Iiwic2V0Iiwic3VmZml4IiwidG9Mb3dlckNhc2UiLCJsb2FkZXIiLCJjb250ZW50cyIsInJlc29sdmVEaXIiLCJfc291cmNlcyRnZXQyIiwibWVzc2FnZSIsImNhdXNlIiwib3V0cHV0Iiwib3V0cHV0RmlsZXMiLCJCdWZmZXIiLCJmcm9tIiwiY3JlYXRlU25hcHNob3QiLCJydW5JZCIsImNhcHR1cmVSZWZzIiwiY2FwdHVyZWRQcm9qZWN0IiwiY2FwdHVyZWQiLCJhdHRlbXB0IiwidW5jaGFuZ2VkIiwiUHJvbWlzZSIsImFsbCIsImVxdWFscyIsImV2ZXJ5IiwiQm9vbGVhbiIsImxvY2tQYXRoIiwiZmluZ2VycHJpbnRTb3VyY2VzIiwiZmxhdE1hcCIsImZpbmdlcnByaW50Iiwic25hcHNob3RSZWxhdGl2ZSIsInNuYXBzaG90Um9vdCIsInJ1bkRpcmVjdG9yeSIsInJlY3Vyc2l2ZSIsInN0YWdpbmdSb290Iiwic2NyaXB0cyIsInNvdXJjZSIsImZpbmQiLCJ0b1N0cmluZyIsImZpbGVzIiwiYnVuZGxlUGF0aCIsImZsYWciLCJidW5kbGVSZWxhdGl2ZSIsInByb2plY3RKc29uIiwic2F2ZWRQYXRoIiwibWFuaWZlc3QiLCJpZCIsIm1hbmlmZXN0Qnl0ZXMiLCJmb3JjZSJdLCJzb3VyY2VzIjpbInNuYXBzaG90LnRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGNyZWF0ZUhhc2gsIHJhbmRvbVVVSUQgfSBmcm9tICdub2RlOmNyeXB0byc7XG5pbXBvcnQgeyByZWFkRmlsZSwgbWtkaXIsIHdyaXRlRmlsZSwgcmVuYW1lLCBybSwgc3RhdCB9IGZyb20gJ25vZGU6ZnMvcHJvbWlzZXMnO1xuaW1wb3J0IHsgZGlybmFtZSwgZXh0bmFtZSwgaXNBYnNvbHV0ZSwgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUsIHNlcCwgd2luMzIgfSBmcm9tICdub2RlOnBhdGgnO1xuaW1wb3J0IHsgYnVpbGQsIHR5cGUgTG9hZGVyIH0gZnJvbSAnZXNidWlsZCc7XG5pbXBvcnQgdHlwZSB7IFByb2plY3REZWZpbml0aW9uLCBTY3JpcHRSZWYgfSBmcm9tICcuLi9kb21haW4vZGVmaW5pdGlvbnMuanMnO1xuaW1wb3J0IHsgaXNTZWNyZXRQYXRoLCByZXNvbHZlUHJvamVjdFBhdGggfSBmcm9tICcuLi9wcm9qZWN0L3BhdGhzLmpzJztcblxuZXhwb3J0IGludGVyZmFjZSBQcm9qZWN0U25hcHNob3Qge1xuICBpZDogc3RyaW5nO1xuICBydW5JZDogc3RyaW5nO1xuICByb290OiBzdHJpbmc7XG4gIHByb2plY3Q6IFByb2plY3REZWZpbml0aW9uO1xuICBmaW5nZXJwcmludDogc3RyaW5nO1xuICBmaWxlczogUmVjb3JkPHN0cmluZywgc3RyaW5nPjtcbiAgaGFzaDogc3RyaW5nO1xuICBzY3JpcHRzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+O1xuICBidW5kbGVzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+O1xufVxuXG5pbnRlcmZhY2UgQ2FwdHVyZWRCdWlsZCB7XG4gIHNvdXJjZXM6IE1hcDxzdHJpbmcsIEJ1ZmZlcj47XG4gIHNjcmlwdFJlZnM6IFNldDxzdHJpbmc+O1xuICBidW5kbGVzOiBNYXA8c3RyaW5nLCBCdWZmZXI+O1xufVxuXG5mdW5jdGlvbiBkaWdlc3QoZW50cmllczogSXRlcmFibGU8W3N0cmluZywgQnVmZmVyXT4pOiBzdHJpbmcge1xuICBjb25zdCBoYXNoID0gY3JlYXRlSGFzaCgnc2hhMjU2Jyk7XG4gIGZvciAoY29uc3QgW25hbWUsIGJ5dGVzXSBvZiBbLi4uZW50cmllc10uc29ydCgoW2FdLCBbYl0pID0+IGNvbXBhcmVDb2RlUG9pbnQoYSwgYikpKSB7XG4gICAgaGFzaC51cGRhdGUobmFtZSkudXBkYXRlKCdcXDAnKS51cGRhdGUoYnl0ZXMpLnVwZGF0ZSgnXFwwJyk7XG4gIH1cbiAgcmV0dXJuIGhhc2guZGlnZXN0KCdoZXgnKTtcbn1cblxuZnVuY3Rpb24gY29tcGFyZUNvZGVQb2ludChsZWZ0OiBzdHJpbmcsIHJpZ2h0OiBzdHJpbmcpOiBudW1iZXIge1xuICByZXR1cm4gbGVmdCA8IHJpZ2h0ID8gLTEgOiBsZWZ0ID4gcmlnaHQgPyAxIDogMDtcbn1cblxuZnVuY3Rpb24gc3RhYmxlKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcbiAgaWYgKEFycmF5LmlzQXJyYXkodmFsdWUpKSByZXR1cm4gYFske3ZhbHVlLm1hcChzdGFibGUpLmpvaW4oJywnKX1dYDtcbiAgaWYgKHZhbHVlICYmIHR5cGVvZiB2YWx1ZSA9PT0gJ29iamVjdCcpIHJldHVybiBgeyR7T2JqZWN0LmtleXModmFsdWUpLnNvcnQoKS5tYXAoKGtleSkgPT4gYCR7SlNPTi5zdHJpbmdpZnkoa2V5KX06JHtzdGFibGUoKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldKX1gKS5qb2luKCcsJyl9fWA7XG4gIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSk7XG59XG5cbmZ1bmN0aW9uIGltbXV0YWJsZVByb2plY3QocHJvamVjdDogUHJvamVjdERlZmluaXRpb24pOiBQcm9qZWN0RGVmaW5pdGlvbiB7XG4gIGNvbnN0IGNsb25lID0gc3RydWN0dXJlZENsb25lKHByb2plY3QpO1xuICBjb25zdCBmcmVlemUgPSAodmFsdWU6IHVua25vd24pOiB2b2lkID0+IHtcbiAgICBpZiAodmFsdWUgJiYgdHlwZW9mIHZhbHVlID09PSAnb2JqZWN0JyAmJiAhT2JqZWN0LmlzRnJvemVuKHZhbHVlKSkge1xuICAgICAgT2JqZWN0LmZyZWV6ZSh2YWx1ZSk7XG4gICAgICBmb3IgKGNvbnN0IGNoaWxkIG9mIE9iamVjdC52YWx1ZXModmFsdWUpKSBmcmVlemUoY2hpbGQpO1xuICAgIH1cbiAgfTtcbiAgZnJlZXplKGNsb25lKTtcbiAgcmV0dXJuIGNsb25lO1xufVxuXG5mdW5jdGlvbiBzZW1hbnRpY1Byb2plY3QocHJvamVjdDogUHJvamVjdERlZmluaXRpb24pOiB1bmtub3duIHtcbiAgY29uc3QgY2xvbmUgPSBzdHJ1Y3R1cmVkQ2xvbmUocHJvamVjdCkgYXMgUHJvamVjdERlZmluaXRpb247XG4gIGRlbGV0ZSAoY2xvbmUgYXMgUGFydGlhbDxQcm9qZWN0RGVmaW5pdGlvbj4pLnJvb3Q7XG4gIGZvciAoY29uc3QgZ3JvdXAgb2YgT2JqZWN0LnZhbHVlcyhjbG9uZS5ncm91cHMpKSBkZWxldGUgKGdyb3VwIGFzIFBhcnRpYWw8dHlwZW9mIGdyb3VwPikudmlkZW87XG4gIHJldHVybiBjbG9uZTtcbn1cblxuZnVuY3Rpb24gcmVmZXJlbmNlcyhwcm9qZWN0OiBQcm9qZWN0RGVmaW5pdGlvbik6IHN0cmluZ1tdIHtcbiAgY29uc3QgcmVmcyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCBhZGQgPSAoZW50cnk6IFNjcmlwdFJlZikgPT4gcmVmcy5hZGQoZW50cnkucmVmKTtcbiAgZm9yIChjb25zdCBncm91cCBvZiBPYmplY3QudmFsdWVzKHByb2plY3QuZ3JvdXBzKSkgZm9yIChjb25zdCBlbnRyeSBvZiBbLi4uZ3JvdXAuc2V0dXAsIC4uLmdyb3VwLnRlYXJkb3duLCAuLi5ncm91cC5iZWZvcmVFYWNoXSkgYWRkKGVudHJ5KTtcbiAgZm9yIChjb25zdCBkZWZpbml0aW9uIG9mIE9iamVjdC52YWx1ZXMocHJvamVjdC5jYXNlcykpIHtcbiAgICBmb3IgKGNvbnN0IGVudHJ5IG9mIFsuLi5kZWZpbml0aW9uLmJlZm9yZUVhY2gsIC4uLmRlZmluaXRpb24uY2xlYW51cF0pIGFkZChlbnRyeSk7XG4gICAgaWYgKGRlZmluaXRpb24ubW9kZSA9PT0gJ3N0ZXBzJykgZm9yIChjb25zdCBzdGVwIG9mIGRlZmluaXRpb24uc3RlcHMpIGlmIChzdGVwLnR5cGUgPT09ICdzY3JpcHQnKSByZWZzLmFkZChzdGVwLnJlZik7XG4gIH1cbiAgcmV0dXJuIFsuLi5yZWZzXTtcbn1cblxuZnVuY3Rpb24gc2NyaXB0UGF0aChyb290OiBzdHJpbmcsIHBhdGg6IHN0cmluZyk6IHN0cmluZyB7XG4gIGNvbnN0IHJlbCA9IHJlbGF0aXZlKHJvb3QsIHBhdGgpLnJlcGxhY2UoL1xcXFwvZywgJy8nKTtcbiAgaWYgKCEvXnNjcmlwdHNcXC8oPzpmaXhlZHxnZW5lcmF0ZWQpXFwvLy50ZXN0KHJlbCkpIHRocm93IG5ldyBFcnJvcihgU2NyaXB0IGltcG9ydCBpcyBvdXRzaWRlIHNjcmlwdHMvZml4ZWQgb3Igc2NyaXB0cy9nZW5lcmF0ZWQ6ICR7cmVsfWApO1xuICByZXR1cm4gcmVsO1xufVxuXG5hc3luYyBmdW5jdGlvbiByZXNvbHZlTG9jYWxJbXBvcnQoaW1wb3J0ZXI6IHN0cmluZywgc3BlY2lmaWVyOiBzdHJpbmcsIHByb2plY3RSb290Pzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcbiAgY29uc3QgY2FuZGlkYXRlID0gcmVzb2x2ZShkaXJuYW1lKGltcG9ydGVyKSwgc3BlY2lmaWVyKTtcbiAgY29uc3QgZXh0ZW5zaW9uID0gZXh0bmFtZShjYW5kaWRhdGUpO1xuICBjb25zdCBhbHRlcm5hdGl2ZXMgPSBleHRlbnNpb24gPT09ICcuanMnID8gW2NhbmRpZGF0ZS5zbGljZSgwLCAtMykgKyAnLnRzJywgY2FuZGlkYXRlLnNsaWNlKDAsIC0zKSArICcudHN4JywgY2FuZGlkYXRlXVxuICAgIDogZXh0ZW5zaW9uID8gW2NhbmRpZGF0ZV0gOiBbYCR7Y2FuZGlkYXRlfS50c2AsIGAke2NhbmRpZGF0ZX0udHN4YCwgYCR7Y2FuZGlkYXRlfS5qc2AsIHJlc29sdmUoY2FuZGlkYXRlLCAnaW5kZXgudHMnKV07XG4gIGZvciAoY29uc3QgYWx0ZXJuYXRpdmUgb2YgYWx0ZXJuYXRpdmVzKSB7XG4gICAgY29uc3QgY2Fub25pY2FsID0gcHJvamVjdFJvb3RcbiAgICAgID8gYXdhaXQgcmVzb2x2ZVByb2plY3RQYXRoKHByb2plY3RSb290LCByZWxhdGl2ZShwcm9qZWN0Um9vdCwgYWx0ZXJuYXRpdmUpKVxuICAgICAgOiBhbHRlcm5hdGl2ZTtcbiAgICBpZiAocHJvamVjdFJvb3QpIHNjcmlwdFBhdGgocHJvamVjdFJvb3QsIGNhbm9uaWNhbCk7XG4gICAgdHJ5IHtcbiAgICAgIGlmICgoYXdhaXQgc3RhdChjYW5vbmljYWwpKS5pc0ZpbGUoKSkgcmV0dXJuIGNhbm9uaWNhbDtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgaWYgKCFbJ0VOT0VOVCcsICdFTk9URElSJ10uaW5jbHVkZXMoKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSA/PyAnJykpIHRocm93IGVycm9yO1xuICAgIH1cbiAgfVxuICB0aHJvdyBuZXcgRXJyb3IoYENvdWxkIG5vdCByZXNvbHZlIGxvY2FsIGltcG9ydCAnJHtzcGVjaWZpZXJ9JyBmcm9tICcke2ltcG9ydGVyfSc7IHRyaWVkICR7YWx0ZXJuYXRpdmVzLmpvaW4oJywgJyl9YCk7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIGNhcHR1cmVBbmRDb21waWxlKHByb2plY3RSb290OiBzdHJpbmcsIHJlZnM6IHN0cmluZ1tdKTogUHJvbWlzZTxDYXB0dXJlZEJ1aWxkPiB7XG4gIGNvbnN0IHNvdXJjZXMgPSBuZXcgTWFwPHN0cmluZywgQnVmZmVyPigpO1xuICBjb25zdCBzY3JpcHRSZWZzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IGJ1bmRsZXMgPSBuZXcgTWFwPHN0cmluZywgQnVmZmVyPigpO1xuICBjb25zdCBydW50aW1lRW50cnkgPSByZXNvbHZlKGltcG9ydC5tZXRhLmRpcm5hbWUsIGltcG9ydC5tZXRhLmZpbGVuYW1lLmVuZHNXaXRoKCcudHMnKSA/ICcuLi9ydW50aW1lLnRzJyA6ICcuLi9ydW50aW1lLmpzJyk7XG5cbiAgZm9yIChjb25zdCByZWYgb2YgcmVmcykge1xuICAgIGNvbnN0IGVudHJ5ID0gYXdhaXQgcmVzb2x2ZVByb2plY3RQYXRoKHByb2plY3RSb290LCByZWYpO1xuICAgIGNvbnN0IGNhbm9uaWNhbFJvb3QgPSBhd2FpdCByZXNvbHZlUHJvamVjdFBhdGgocHJvamVjdFJvb3QsICcuJyk7XG4gICAgY29uc3Qgbm9ybWFsaXplZFJlZiA9IHNjcmlwdFBhdGgoY2Fub25pY2FsUm9vdCwgZW50cnkpO1xuICAgIHNjcmlwdFJlZnMuYWRkKG5vcm1hbGl6ZWRSZWYpO1xuICAgIGxldCByZXN1bHQ7XG4gICAgdHJ5IHtcbiAgICAgIHJlc3VsdCA9IGF3YWl0IGJ1aWxkKHtcbiAgICAgIGFic1dvcmtpbmdEaXI6IHByb2plY3RSb290LFxuICAgICAgZW50cnlQb2ludHM6IFtlbnRyeV0sXG4gICAgICBidW5kbGU6IHRydWUsXG4gICAgICBwbGF0Zm9ybTogJ25vZGUnLFxuICAgICAgZm9ybWF0OiAnZXNtJyxcbiAgICAgIHBhY2thZ2VzOiAnZXh0ZXJuYWwnLFxuICAgICAgd3JpdGU6IGZhbHNlLFxuICAgICAgc291cmNlbWFwOiBmYWxzZSxcbiAgICAgIGxvZ0xldmVsOiAnc2lsZW50JyxcbiAgICAgIHBsdWdpbnM6IFt7XG4gICAgICAgIG5hbWU6ICdzbmFwc2hvdC1zb3VyY2VzJyxcbiAgICAgICAgc2V0dXAoYnVpbGRlcikge1xuICAgICAgICAgIGJ1aWxkZXIub25SZXNvbHZlKHsgZmlsdGVyOiAvLiovIH0sIGFzeW5jIChhcmdzKSA9PiB7XG4gICAgICAgICAgICBpZiAoIWFyZ3MuaW1wb3J0ZXIgJiYgYXJncy5wYXRoID09PSBlbnRyeSkgcmV0dXJuIHsgcGF0aDogZW50cnksIG5hbWVzcGFjZTogJ3NuYXBzaG90LXNvdXJjZScgfTtcbiAgICAgICAgICAgIGlmIChhcmdzLnBhdGggPT09ICdhdXRvdGVzdC9ydW50aW1lJykgcmV0dXJuIHsgcGF0aDogcnVudGltZUVudHJ5LCBuYW1lc3BhY2U6ICdhdXRvdGVzdC1ydW50aW1lJyB9O1xuICAgICAgICAgICAgaWYgKCFhcmdzLnBhdGguc3RhcnRzV2l0aCgnLicpICYmICFpc0Fic29sdXRlKGFyZ3MucGF0aCkgJiYgIXdpbjMyLmlzQWJzb2x1dGUoYXJncy5wYXRoKSkgcmV0dXJuIHsgcGF0aDogYXJncy5wYXRoLCBleHRlcm5hbDogdHJ1ZSB9O1xuICAgICAgICAgICAgY29uc3QgaW1wb3J0ZXJJc1J1bnRpbWUgPSBhcmdzLm5hbWVzcGFjZSA9PT0gJ2F1dG90ZXN0LXJ1bnRpbWUnIHx8IGFyZ3MuaW1wb3J0ZXIgPT09IHJ1bnRpbWVFbnRyeSB8fCBhcmdzLmltcG9ydGVyLmluY2x1ZGVzKGAke3NlcH1zcmMke3NlcH1kb21haW4ke3NlcH1gKTtcbiAgICAgICAgICAgIGNvbnN0IHRhcmdldCA9IGF3YWl0IHJlc29sdmVMb2NhbEltcG9ydChhcmdzLmltcG9ydGVyIHx8IGVudHJ5LCBhcmdzLnBhdGgsIGltcG9ydGVySXNSdW50aW1lID8gdW5kZWZpbmVkIDogY2Fub25pY2FsUm9vdCk7XG4gICAgICAgICAgICBpZiAoIWltcG9ydGVySXNSdW50aW1lKSBzY3JpcHRQYXRoKGNhbm9uaWNhbFJvb3QsIHRhcmdldCk7XG4gICAgICAgICAgICByZXR1cm4geyBwYXRoOiB0YXJnZXQsIG5hbWVzcGFjZTogaW1wb3J0ZXJJc1J1bnRpbWUgPyAnYXV0b3Rlc3QtcnVudGltZScgOiAnc25hcHNob3Qtc291cmNlJyB9O1xuICAgICAgICAgIH0pO1xuICAgICAgICAgIGJ1aWxkZXIub25Mb2FkKHsgZmlsdGVyOiAvLiovLCBuYW1lc3BhY2U6ICdzbmFwc2hvdC1zb3VyY2UnIH0sIGFzeW5jIChhcmdzKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBjYW5vbmljYWwgPSBhd2FpdCByZXNvbHZlUHJvamVjdFBhdGgocHJvamVjdFJvb3QsIHJlbGF0aXZlKHByb2plY3RSb290LCBhcmdzLnBhdGgpKTtcbiAgICAgICAgICAgIHNjcmlwdFBhdGgoY2Fub25pY2FsUm9vdCwgY2Fub25pY2FsKTtcbiAgICAgICAgICAgIGNvbnN0IGJ5dGVzID0gc291cmNlcy5nZXQoY2Fub25pY2FsKSA/PyBhd2FpdCByZWFkRmlsZShjYW5vbmljYWwpO1xuICAgICAgICAgICAgc291cmNlcy5zZXQoY2Fub25pY2FsLCBieXRlcyk7XG4gICAgICAgICAgICBjb25zdCBzdWZmaXggPSBleHRuYW1lKGNhbm9uaWNhbCkudG9Mb3dlckNhc2UoKTtcbiAgICAgICAgICAgIGNvbnN0IGxvYWRlcjogTG9hZGVyID0gc3VmZml4ID09PSAnLnRzeCcgPyAndHN4JyA6IHN1ZmZpeCA9PT0gJy5qc3gnID8gJ2pzeCcgOiBzdWZmaXggPT09ICcuanNvbicgPyAnanNvbicgOiBzdWZmaXggPT09ICcuanMnIHx8IHN1ZmZpeCA9PT0gJy5tanMnID8gJ2pzJyA6ICd0cyc7XG4gICAgICAgICAgICByZXR1cm4geyBjb250ZW50czogYnl0ZXMsIGxvYWRlciwgcmVzb2x2ZURpcjogZGlybmFtZShjYW5vbmljYWwpIH07XG4gICAgICAgICAgfSk7XG4gICAgICAgICAgYnVpbGRlci5vbkxvYWQoeyBmaWx0ZXI6IC8uKi8sIG5hbWVzcGFjZTogJ2F1dG90ZXN0LXJ1bnRpbWUnIH0sIGFzeW5jIChhcmdzKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBieXRlcyA9IHNvdXJjZXMuZ2V0KGFyZ3MucGF0aCkgPz8gYXdhaXQgcmVhZEZpbGUoYXJncy5wYXRoKTtcbiAgICAgICAgICAgIHNvdXJjZXMuc2V0KGFyZ3MucGF0aCwgYnl0ZXMpO1xuICAgICAgICAgICAgcmV0dXJuIHsgY29udGVudHM6IGJ5dGVzLCBsb2FkZXI6ICd0cycsIHJlc29sdmVEaXI6IGRpcm5hbWUoYXJncy5wYXRoKSB9O1xuICAgICAgICAgIH0pO1xuICAgICAgICB9LFxuICAgICAgfV0sXG4gICAgICB9KTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKGBDb21waWxlIHBoYXNlIGZhaWxlZCBmb3IgJHtyZWZ9OiAkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCB7IGNhdXNlOiBlcnJvciB9KTtcbiAgICB9XG4gICAgY29uc3Qgb3V0cHV0ID0gcmVzdWx0Lm91dHB1dEZpbGVzWzBdPy5jb250ZW50cztcbiAgICBpZiAoIW91dHB1dCkgdGhyb3cgbmV3IEVycm9yKGBDb21waWxlIHBoYXNlIGZhaWxlZCBmb3IgJHtyZWZ9OiBubyBKYXZhU2NyaXB0IG91dHB1dCB3YXMgcHJvZHVjZWRgKTtcbiAgICBidW5kbGVzLnNldChub3JtYWxpemVkUmVmLCBCdWZmZXIuZnJvbShvdXRwdXQpKTtcbiAgfVxuICByZXR1cm4geyBzb3VyY2VzLCBzY3JpcHRSZWZzLCBidW5kbGVzIH07XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjcmVhdGVTbmFwc2hvdChwcm9qZWN0OiBQcm9qZWN0RGVmaW5pdGlvbiwgcnVuSWQ6IHN0cmluZywgY2FwdHVyZVJlZnM6IHJlYWRvbmx5IHN0cmluZ1tdID0gW10pOiBQcm9taXNlPFByb2plY3RTbmFwc2hvdD4ge1xuICBjb25zdCBjYXB0dXJlZFByb2plY3QgPSBpbW11dGFibGVQcm9qZWN0KHByb2plY3QpO1xuICBpZiAoIS9eW0EtWmEtejAtOS5fLV0rJC8udGVzdChydW5JZCkgfHwgcnVuSWQgPT09ICcuJyB8fCBydW5JZCA9PT0gJy4uJykgdGhyb3cgbmV3IEVycm9yKCdJbnZhbGlkIHJ1biBJRCBmb3Igc25hcHNob3QnKTtcbiAgY29uc3QgcHJvamVjdFJvb3QgPSBhd2FpdCByZXNvbHZlUHJvamVjdFBhdGgoY2FwdHVyZWRQcm9qZWN0LnJvb3QsICcuJyk7XG4gIGNvbnN0IHJlZnMgPSBbLi4ubmV3IFNldChbLi4ucmVmZXJlbmNlcyhjYXB0dXJlZFByb2plY3QpLCAuLi5jYXB0dXJlUmVmc10pXTtcbiAgbGV0IGNhcHR1cmVkOiBDYXB0dXJlZEJ1aWxkIHwgdW5kZWZpbmVkO1xuICBmb3IgKGxldCBhdHRlbXB0ID0gMDsgYXR0ZW1wdCA8IDM7IGF0dGVtcHQrKykge1xuICAgIGNhcHR1cmVkID0gYXdhaXQgY2FwdHVyZUFuZENvbXBpbGUocHJvamVjdFJvb3QsIHJlZnMpO1xuICAgIGNvbnN0IHVuY2hhbmdlZCA9IGF3YWl0IFByb21pc2UuYWxsKFsuLi5jYXB0dXJlZC5zb3VyY2VzXS5tYXAoYXN5bmMgKFtwYXRoLCBieXRlc10pID0+IHtcbiAgICAgIHRyeSB7IHJldHVybiAoYXdhaXQgcmVhZEZpbGUocGF0aCkpLmVxdWFscyhieXRlcyk7IH0gY2F0Y2ggeyByZXR1cm4gZmFsc2U7IH1cbiAgICB9KSk7XG4gICAgaWYgKHVuY2hhbmdlZC5ldmVyeShCb29sZWFuKSkgYnJlYWs7XG4gICAgY2FwdHVyZWQgPSB1bmRlZmluZWQ7XG4gIH1cbiAgaWYgKCFjYXB0dXJlZCkgdGhyb3cgbmV3IEVycm9yKCdTbmFwc2hvdCBwaGFzZSBmYWlsZWQ6IHByb2plY3Qgc2NyaXB0cyBjaGFuZ2VkIHdoaWxlIHRoZSBzbmFwc2hvdCB3YXMgYmVpbmcgYnVpbHQnKTtcblxuICBjb25zdCBsb2NrUGF0aCA9IGF3YWl0IHJlc29sdmVQcm9qZWN0UGF0aChwcm9qZWN0Um9vdCwgJ3BhY2thZ2UtbG9jay5qc29uJyk7XG4gIHRyeSB7IGNhcHR1cmVkLnNvdXJjZXMuc2V0KGxvY2tQYXRoLCBhd2FpdCByZWFkRmlsZShsb2NrUGF0aCkpOyB9XG4gIGNhdGNoIChlcnJvcikgeyBpZiAoKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSAhPT0gJ0VOT0VOVCcpIHRocm93IGVycm9yOyB9XG4gIGNvbnN0IGZpbmdlcnByaW50U291cmNlcyA9IFsuLi5jYXB0dXJlZC5zb3VyY2VzXS5mbGF0TWFwKChbcGF0aCwgYnl0ZXNdKSA9PiB7XG4gICAgY29uc3QgcmVsID0gcGF0aCA9PT0gbG9ja1BhdGggPyAncGFja2FnZS1sb2NrLmpzb24nIDogcmVsYXRpdmUocHJvamVjdFJvb3QsIHBhdGgpLnJlcGxhY2UoL1xcXFwvZywgJy8nKTtcbiAgICByZXR1cm4gL15zY3JpcHRzXFwvKGZpeGVkfGdlbmVyYXRlZClcXC8vLnRlc3QocmVsKSB8fCByZWwgPT09ICdwYWNrYWdlLWxvY2suanNvbicgPyBbW3JlbCwgYnl0ZXNdIGFzIFtzdHJpbmcsIEJ1ZmZlcl1dIDogW107XG4gIH0pO1xuICBjb25zdCBmaW5nZXJwcmludCA9IGNyZWF0ZUhhc2goJ3NoYTI1NicpLnVwZGF0ZShzdGFibGUoc2VtYW50aWNQcm9qZWN0KGNhcHR1cmVkUHJvamVjdCkpKS51cGRhdGUoJ1xcMCcpLnVwZGF0ZShkaWdlc3QoZmluZ2VycHJpbnRTb3VyY2VzKSkuZGlnZXN0KCdoZXgnKTtcbiAgY29uc3QgaGFzaCA9IGZpbmdlcnByaW50O1xuICBjb25zdCBzbmFwc2hvdFJlbGF0aXZlID0gYC5hdXRvdGVzdC9ydW5zLyR7cnVuSWR9L3NuYXBzaG90YDtcbiAgY29uc3Qgc25hcHNob3RSb290ID0gYXdhaXQgcmVzb2x2ZVByb2plY3RQYXRoKHByb2plY3RSb290LCBzbmFwc2hvdFJlbGF0aXZlKTtcbiAgY29uc3QgcnVuRGlyZWN0b3J5ID0gZGlybmFtZShzbmFwc2hvdFJvb3QpO1xuICBhd2FpdCBta2RpcihydW5EaXJlY3RvcnksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICBjb25zdCBzdGFnaW5nUm9vdCA9IGpvaW4ocnVuRGlyZWN0b3J5LCBgLnNuYXBzaG90LSR7cmFuZG9tVVVJRCgpfWApO1xuICBhd2FpdCBta2RpcihzdGFnaW5nUm9vdCk7XG4gIGNvbnN0IHNjcmlwdHM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7fTtcbiAgZm9yIChjb25zdCByZWYgb2YgY2FwdHVyZWQuc2NyaXB0UmVmcykge1xuICAgIGNvbnN0IHNvdXJjZSA9IFsuLi5jYXB0dXJlZC5zb3VyY2VzXS5maW5kKChbcGF0aF0pID0+IHJlbGF0aXZlKHByb2plY3RSb290LCBwYXRoKS5yZXBsYWNlKC9cXFxcL2csICcvJykgPT09IHJlZik7XG4gICAgaWYgKHNvdXJjZSkgc2NyaXB0c1tyZWZdID0gc291cmNlWzFdLnRvU3RyaW5nKCd1dGY4Jyk7XG4gIH1cbiAgY29uc3QgYnVuZGxlczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICBjb25zdCBmaWxlczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICB0cnkge1xuICAgIGZvciAoY29uc3QgW3JlZiwgYnl0ZXNdIG9mIGNhcHR1cmVkLmJ1bmRsZXMpIHtcbiAgICAgIGNvbnN0IGJ1bmRsZVBhdGggPSByZXNvbHZlKHN0YWdpbmdSb290LCAnLmNvbXBpbGVkJywgYCR7Y3JlYXRlSGFzaCgnc2hhMjU2JykudXBkYXRlKHJlZikuZGlnZXN0KCdoZXgnKX0tJHtoYXNofS5tanNgKTtcbiAgICAgIGF3YWl0IG1rZGlyKGRpcm5hbWUoYnVuZGxlUGF0aCksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgYXdhaXQgd3JpdGVGaWxlKGJ1bmRsZVBhdGgsIGJ5dGVzLCB7IGZsYWc6ICd3eCcgfSk7XG4gICAgICBjb25zdCBidW5kbGVSZWxhdGl2ZSA9IHJlbGF0aXZlKHN0YWdpbmdSb290LCBidW5kbGVQYXRoKS5yZXBsYWNlKC9cXFxcL2csICcvJyk7XG4gICAgICBidW5kbGVzW3JlZl0gPSByZXNvbHZlKHNuYXBzaG90Um9vdCwgYnVuZGxlUmVsYXRpdmUpO1xuICAgICAgZmlsZXNbYnVuZGxlUmVsYXRpdmVdID0gY3JlYXRlSGFzaCgnc2hhMjU2JykudXBkYXRlKGJ5dGVzKS5kaWdlc3QoJ2hleCcpO1xuICAgIH1cbiAgICBjb25zdCBwcm9qZWN0SnNvbiA9IEJ1ZmZlci5mcm9tKEpTT04uc3RyaW5naWZ5KGNhcHR1cmVkUHJvamVjdCwgbnVsbCwgMikpO1xuICAgIGNhcHR1cmVkLnNvdXJjZXMuc2V0KCdwcm9qZWN0Lmpzb24nLCBwcm9qZWN0SnNvbik7XG4gICAgZm9yIChjb25zdCBbcGF0aCwgYnl0ZXNdIG9mIGNhcHR1cmVkLnNvdXJjZXMpIHtcbiAgICAgIGNvbnN0IHJlbCA9IHJlbGF0aXZlKHByb2plY3RSb290LCBwYXRoKTtcbiAgICAgIGNvbnN0IHNhdmVkUGF0aCA9IHBhdGggPT09ICdwcm9qZWN0Lmpzb24nID8gJ3Byb2plY3QuanNvbicgOiByZWwucmVwbGFjZSgvXFxcXC9nLCAnLycpO1xuICAgICAgaWYgKCEvXnNjcmlwdHNcXC8oZml4ZWR8Z2VuZXJhdGVkKVxcLy8udGVzdChzYXZlZFBhdGgpICYmIHNhdmVkUGF0aCAhPT0gJ3BhY2thZ2UtbG9jay5qc29uJyAmJiBzYXZlZFBhdGggIT09ICdwcm9qZWN0Lmpzb24nKSBjb250aW51ZTtcbiAgICAgIGlmIChpc1NlY3JldFBhdGgoc2F2ZWRQYXRoKSkgdGhyb3cgbmV3IEVycm9yKGBTZWNyZXQgc291cmNlIGNhbm5vdCBiZSBpbmNsdWRlZCBpbiBzbmFwc2hvdDogJHtzYXZlZFBhdGh9YCk7XG4gICAgICBjb25zdCB0YXJnZXQgPSByZXNvbHZlKHN0YWdpbmdSb290LCBzYXZlZFBhdGgpO1xuICAgICAgYXdhaXQgbWtkaXIoZGlybmFtZSh0YXJnZXQpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGF3YWl0IHdyaXRlRmlsZSh0YXJnZXQsIGJ5dGVzLCB7IGZsYWc6ICd3eCcgfSk7XG4gICAgICBmaWxlc1tzYXZlZFBhdGhdID0gY3JlYXRlSGFzaCgnc2hhMjU2JykudXBkYXRlKGJ5dGVzKS5kaWdlc3QoJ2hleCcpO1xuICAgIH1cbiAgICBjb25zdCBtYW5pZmVzdCA9IHsgaWQ6IHJ1bklkLCBmaW5nZXJwcmludCwgZmlsZXMgfTtcbiAgICBjb25zdCBtYW5pZmVzdEJ5dGVzID0gQnVmZmVyLmZyb20oSlNPTi5zdHJpbmdpZnkobWFuaWZlc3QsIG51bGwsIDIpKTtcbiAgICBhd2FpdCB3cml0ZUZpbGUoam9pbihzdGFnaW5nUm9vdCwgJ21hbmlmZXN0Lmpzb24nKSwgbWFuaWZlc3RCeXRlcywgeyBmbGFnOiAnd3gnIH0pO1xuICAgIGF3YWl0IHJlbmFtZShzdGFnaW5nUm9vdCwgc25hcHNob3RSb290KTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBhd2FpdCBybShzdGFnaW5nUm9vdCwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICAgIHRocm93IG5ldyBFcnJvcihgU25hcHNob3QgcGhhc2UgZmFpbGVkIGZvciBydW4gJyR7cnVuSWR9JzogJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwgeyBjYXVzZTogZXJyb3IgfSk7XG4gIH1cbiAgcmV0dXJuIHsgaWQ6IHJ1bklkLCBydW5JZCwgcm9vdDogc25hcHNob3RSb290LCBwcm9qZWN0OiBjYXB0dXJlZFByb2plY3QsIGZpbmdlcnByaW50LCBmaWxlcywgaGFzaCwgc2NyaXB0cywgYnVuZGxlcyB9O1xufVxuIl0sIm1hcHBpbmdzIjoiQUFBQSxTQUFTQSxVQUFVLEVBQUVDLFVBQVUsUUFBUSxhQUFhO0FBQ3BELFNBQVNDLFFBQVEsRUFBRUMsS0FBSyxFQUFFQyxTQUFTLEVBQUVDLE1BQU0sRUFBRUMsRUFBRSxFQUFFQyxJQUFJLFFBQVEsa0JBQWtCO0FBQy9FLFNBQVNDLE9BQU8sRUFBRUMsT0FBTyxFQUFFQyxVQUFVLEVBQUVDLElBQUksRUFBRUMsUUFBUSxFQUFFQyxPQUFPLEVBQUVDLEdBQUcsRUFBRUMsS0FBSyxRQUFRLFdBQVc7QUFDN0YsU0FBU0MsS0FBSyxRQUFxQixTQUFTO0FBRTVDLFNBQVNDLFlBQVksRUFBRUMsa0JBQWtCLFFBQVEscUJBQXFCO0FBb0J0RSxTQUFTQyxNQUFNQSxDQUFDQyxPQUFtQyxFQUFVO0VBQzNELE1BQU1DLElBQUksR0FBR3JCLFVBQVUsQ0FBQyxRQUFRLENBQUM7RUFDakMsS0FBSyxNQUFNLENBQUNzQixJQUFJLEVBQUVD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