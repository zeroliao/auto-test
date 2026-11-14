import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';

export interface CapturedModelRequest { url: string; headers: IncomingMessage['headers']; body: any }

export async function startModelServer(handler: (request: CapturedModelRequest, response: ServerResponse) => void | Promise<void>) {
  const requests: CapturedModelRequest[] = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let body: any;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = undefined; }
    const captured = { url: request.url ?? '/', headers: request.headers, body };
    requests.push(captured);
    await handler(captured, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Model stub failed to bind');
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`, requests,
    async close() { server.close(); server.closeAllConnections(); await once(server, 'close'); },
  };
}

export function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
