import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FixtureManifest } from './catalog.js';
import { FixtureState, type Customer } from './state.js';

class RequestError extends Error { constructor(readonly status: number, message: string) { super(message); } }
async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let source = '';
  for await (const chunk of request) {
    source += String(chunk);
    if (Buffer.byteLength(source) > 65_536) throw new RequestError(413, 'Request body is too large');
  }
  try {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new RequestError(400, 'Expected a JSON object'); }
}
function namespace(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w.-]{1,100}$/.test(value)) throw new RequestError(400, 'A valid namespace is required');
  return value;
}
function customerInput(value: Record<string, unknown>): Pick<Customer, 'name' | 'email'> {
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200 || typeof value.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) || value.email.length > 320) throw new RequestError(400, 'Valid name and email are required');
  return { name: value.name.trim(), email: value.email };
}
function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(status === 204 ? undefined : JSON.stringify(value));
}
async function listen(server: Server, port: number): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stop(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}

export async function startFixtureSite(manifest: FixtureManifest, options: { port?: number; framePort?: number } = {}): Promise<{ baseURL: string; frameURL: string; close(): Promise<void> }> {
  const state = new FixtureState();
  let baseURL = '';
  let frameURL = '';
  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const method = request.method;
    if (url.pathname === '/health' && method === 'GET') { json(response, 200, { status: 'ok' }); return; }
    if (url.pathname === '/api/test/reset' && method === 'POST') {
      const value = await body(request); state.reset(namespace(value.namespace)); json(response, 200, { reset: true }); return;
    }
    if (url.pathname === '/api/login' && method === 'POST') {
      const value = await body(request);
      const name = namespace(value.namespace ?? url.searchParams.get('namespace') ?? 'default');
      if (value.username !== 'demo' || value.password !== 'demo-password') { json(response, 401, { error: 'Invalid credentials' }); return; }
      const data = state.namespace(name);
      data.authenticated = true; data.loginCount++;
      response.setHeader('set-cookie', `fixture-auth=${encodeURIComponent(name)}:${data.authGeneration}; Path=/; SameSite=Lax`);
      json(response, 200, { authenticated: true, username: 'demo' }); return;
    }
    if (url.pathname.startsWith('/api/test/')) {
      const name = namespace(url.searchParams.get('namespace') ?? 'default');
      const data = state.namespace(name);
      if (url.pathname === '/api/test/stats') { json(response, 200, { loginCount: data.loginCount, authenticated: data.authenticated, customers: data.customers.size }); return; }
      if (url.pathname === '/api/test/expire' || url.pathname === '/api/test/logout') { data.authenticated = false; data.authGeneration++; json(response, 200, { authenticated: false }); return; }
      if (url.pathname === '/api/test/auth') {
        const expectedCookie = `fixture-auth=${encodeURIComponent(name)}:${data.authGeneration}`;
        const cookie = (request.headers.cookie ?? '').split(';').some((item) => item.trim() === expectedCookie);
        const token = request.headers['x-fixture-token'] === 'fixture-session';
        json(response, 200, { authenticated: data.authenticated && (cookie || token) }); return;
      }
      if (url.pathname === '/api/test/challenge') {
        const value = await body(request);
        const verified = ['captcha', 'sms'].includes(String(value.kind)) ? value.code === '123456' : ['qr', 'sso'].includes(String(value.kind));
        if (verified) data.codes.add(String(value.kind));
        json(response, verified ? 200 : 401, { verified, kind: value.kind }); return;
      }
      if (url.pathname === '/api/test/unavailable' || url.pathname === '/api/test/cleanup-failure') { json(response, 503, { error: url.pathname.endsWith('cleanup-failure') ? 'Cleanup unavailable' : 'Service unavailable' }); return; }
    }
    if (url.pathname === '/api/session' && method === 'GET') {
      json(response, 200, { authenticated: state.namespace(namespace(url.searchParams.get('namespace') ?? 'default')).authenticated }); return;
    }
    const customerRoute = /^\/api\/customers(?:\/([0-9]+))?$/.exec(url.pathname);
    if (customerRoute) {
      const data = state.namespace(namespace(url.searchParams.get('namespace') ?? 'default'));
      const id = customerRoute[1];
      if (!id && method === 'GET') { json(response, 200, [...data.customers.values()]); return; }
      if (!id && method === 'POST') {
        const input = customerInput(await body(request)); const customer = { id: String(data.nextId++), ...input };
        data.customers.set(customer.id, customer); json(response, 201, customer); return;
      }
      if (id && ['GET', 'PUT', 'PATCH', 'DELETE'].includes(method ?? '')) {
        const current = data.customers.get(id);
        if (!current) { json(response, 404, { error: 'Customer not found' }); return; }
        if (method === 'GET') { json(response, 200, current); return; }
        if (method === 'DELETE') { data.customers.delete(id); json(response, 204, null); return; }
        const input = await body(request);
        const updated = { id, ...customerInput(method === 'PATCH' ? { ...current, ...input } : input) };
        data.customers.set(id, updated); json(response, 200, updated); return;
      }
      json(response, 405, { error: 'Method not allowed' }); return;
    }
    if (method === 'GET') {
      const scenario = manifest.scenarios.find(({ path }) => path === (url.pathname === '/' ? '/login' : url.pathname));
      if (scenario) {
        const html = (await readFile(join(manifest.htmlDir, `${scenario.id}.html`), 'utf8')).replaceAll('{{query}}', url.search).replaceAll('{{frameURL}}', frameURL).replaceAll('{{baseURL}}', baseURL);
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(html); return;
      }
    }
    json(response, 404, { error: 'Not found' });
  }
  const makeServer = () => createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) json(response, error instanceof RequestError ? error.status : 500, { error: error instanceof RequestError ? error.message : 'Fixture server error' });
      else response.end();
    });
  });
  const main = makeServer(); const frame = makeServer();
  try {
    baseURL = await listen(main, options.port ?? manifest.site.port);
    frameURL = await listen(frame, options.framePort ?? manifest.site.framePort);
    return { baseURL, frameURL, async close() { await Promise.all([stop(main), stop(frame)]); } };
  } catch (error) { await Promise.all([stop(main), stop(frame)]); throw error; }
}
