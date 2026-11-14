import { glob, readFile, realpath } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ApplicationService } from '../app/service.js';
import { isSecretPath, resolveProjectPath } from '../project/paths.js';

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`));
}

export function registerFileRoutes(server: FastifyInstance, application: ApplicationService): void {
  server.get<{ Querystring: { path?: string } }>('/api/files', async (request, reply) => {
    const path = request.query.path;
    if (!path || !allowedSource(path)) return reply.code(400).send({ error: 'Invalid project file path' });
    try { return await application.repository.readFile(path); }
    catch (error) { return reply.code(400).send({ error: safeMessage(error) }); }
  });

  server.put<{ Body: { path?: unknown; content?: unknown; expectedEtag?: unknown } }>('/api/files', async (request, reply) => {
    const { path, content, expectedEtag } = request.body ?? {};
    if (typeof path !== 'string' || !allowedSource(path) || path.replace(/\\/g, '/').startsWith('scripts/generated/') || typeof content !== 'string' || (expectedEtag !== null && typeof expectedEtag !== 'string')) {
      return reply.code(400).send({ error: 'Expected path, content and expectedEtag' });
    }
    try { return await application.repository.writeFile(path, content, expectedEtag); }
    catch (error) {
      const message = safeMessage(error);
      return reply.code(/etag conflict/i.test(message) ? 409 : 400).send({ error: message });
    }
  });

  server.get<{ Params: { runId: string; format: string } }>('/api/runs/:runId/reports/:format', async (request, reply) => {
    const { runId, format } = request.params;
    const reports: Record<string, { name: string; type: string }> = { html: { name: 'report.html', type: 'text/html; charset=utf-8' }, json: { name: 'result.json', type: 'application/json' }, junit: { name: 'junit.xml', type: 'application/xml' } };
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(runId) || !reports[format]) return reply.code(400).send({ error: 'Invalid report identifier' });
    if (!await application.getRun(runId)) return reply.code(404).send({ error: 'Run not found' });
    try {
      const root = await realpath(resolve(application.root, '.autotest', 'runs', runId));
      const file = await realpath(resolve(root, reports[format].name));
      if (!inside(root, file)) return reply.code(404).send({ error: 'Report not found' });
      reply.header('content-type', reports[format].type).header('x-content-type-options', 'nosniff').header('content-disposition', `attachment; filename="${runId}-${reports[format].name}"`);
      return reply.send(await readFile(file));
    } catch { return reply.code(404).send({ error: 'Report not found' }); }
  });

  server.get<{ Params: { runId: string; artifactId: string } }>('/api/runs/:runId/artifacts/:artifactId', async (request, reply) => {
    const { runId, artifactId } = request.params;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(runId) || !/^[A-Za-z0-9_-]{1,128}$/.test(artifactId)) return reply.code(400).send({ error: 'Invalid artifact identifier' });
    const run = await application.getRun(runId);
    if (!run) return reply.code(404).send({ error: 'Run not found' });
    const artifacts = [...run.cases.flatMap((item) => item.artifacts), ...(run.repairs ?? []).flatMap((item) => item.attempt?.artifacts ?? [])];
    const artifact = artifacts.find((item) => item.split(/[\\/]/).at(-1)?.replace(/\.[^.]+$/, '') === artifactId);
    if (!artifact) return reply.code(404).send({ error: 'Artifact not found' });
    const extension = extname(artifact).toLowerCase();
    const contentTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.zip': 'application/zip', '.webm': 'video/webm' };
    if (!contentTypes[extension]) return reply.code(404).send({ error: 'Artifact type is not downloadable' });
    try {
      const root = await realpath(resolve(application.root, '.autotest', 'runs', runId));
      const target = await realpath(resolve(root, artifact));
      if (!inside(root, target)) return reply.code(404).send({ error: 'Artifact not found' });
      const content = await readFile(target);
      reply.header('content-type', contentTypes[extension]);
      reply.header('content-disposition', `attachment; filename="${artifactId}${extension}"`);
      reply.header('x-content-type-options', 'nosniff');
      return reply.send(content);
    } catch { return reply.code(404).send({ error: 'Artifact not found' }); }
  });
}

function allowedSource(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (normalized.split('/').some((part) => !part || part === '.' || part === '..') || isSecretPath(path)) return false;
  return /^(?:autotest\.(?:config\.ts|ya?ml)|(?:cases|groups)\/.+\.ya?ml|scripts\/(?:fixed|generated)\/.+\.(?:ts|js|json))$/.test(normalized);
}

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message.replace(/[\r\n]/g, ' ') : 'Request failed';
}

export async function resolveReadableProjectPath(root: string, path: string): Promise<string> {
  const absolute = await resolveProjectPath(root, path);
  if (isSecretPath(relative(await realpath(root), absolute))) throw new Error('Secret files cannot be read');
  return absolute;
}

export async function projectFiles(application: ApplicationService): Promise<Array<{ path: string; etag: string }>> {
  const paths: string[] = [];
  for (const pattern of ['autotest.config.ts', 'autotest.yaml', 'autotest.yml', 'cases/**/*.yaml', 'cases/**/*.yml', 'groups/**/*.yaml', 'groups/**/*.yml', 'scripts/fixed/**/*.{ts,js}', 'scripts/generated/**/*.{ts,json}']) {
    for await (const path of glob(pattern, { cwd: application.root })) if (allowedSource(path)) paths.push(path.replace(/\\/g, '/'));
  }
  return Promise.all([...new Set(paths)].sort().map(async (path) => ({ path, etag: (await application.repository.readFile(path)).etag })));
}
