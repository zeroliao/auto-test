import Fastify, { type FastifyInstance } from 'fastify';
import type { ApplicationService } from '../app/service.js';
import { registerRoutes } from './routes.js';
import { readFile, realpath } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LocalServerOptions { port?: number }
export interface LocalServer { url: string; close(): Promise<void> }

export async function createServer(application: ApplicationService, options: LocalServerOptions = {}): Promise<LocalServer> {
  const port = options.port ?? 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('Port must be between 0 and 65535');
  const server: FastifyInstance = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  server.setErrorHandler((error, _request, reply) => {
    const status = error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    return reply.code(status).send({ error: status < 500 ? 'Invalid request' : 'Internal server error' });
  });
  server.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackHost(request.headers.host)) return reply.code(403).send({ error: 'Local requests only' });
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    const origin = request.headers.origin;
    if (!origin || origin !== `http://${request.headers.host}`) return reply.code(403).send({ error: 'Same-origin requests required' });
  });
  registerRoutes(server, application);
  server.get<{ Params: { '*': string } }>('/*', async (request, reply) => {
    const path = request.params['*'];
    if (path.startsWith('api/')) return reply.code(404).send({ error: 'API route not found' });
    for (const location of [join(application.root, 'dist', 'web'), fileURLToPath(new URL('../../dist/web/', import.meta.url)), fileURLToPath(new URL('./web/', import.meta.url))]) {
      try {
        const root = await realpath(location);
        const file = await realpath(resolve(root, !path || !extname(path) ? 'index.html' : path));
        const rel = relative(root, file);
        if (rel === '..' || rel.startsWith(`..${sep}`)) continue;
        const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
        if (!types[extname(file)]) return reply.code(404).send();
        reply.header('content-type', types[extname(file)]).header('x-content-type-options', 'nosniff');
        return reply.send(await readFile(file));
      } catch { /* Try the source or bundled application location. */ }
    }
    return reply.code(404).send({ error: 'Web assets are unavailable; build the application first' });
  });
  const address = await server.listen({ host: '127.0.0.1', port });
  return { url: address, close: () => server.close() };
}

function isLoopbackHost(value: string | undefined): boolean {
  if (!value) return false;
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(`http://${value}`).hostname); }
  catch { return false; }
}
