import type { FastifyInstance } from 'fastify';
import type { ApplicationService } from '../app/service.js';
import type { ServerResponse } from 'node:http';

export function registerEventRoutes(server: FastifyInstance, application: ApplicationService): void {
  const streams = new Set<ServerResponse>();
  server.addHook('preClose', async () => { for (const stream of streams) stream.end(); streams.clear(); });
  server.get<{ Params: { runId: string }; Headers: { 'last-event-id'?: string }; Querystring: { after?: string } }>('/api/runs/:runId/events', async (request, reply) => {
    const { runId } = request.params;
    if (!(await application.getRun(runId)) && !(await application.listRuns()).some((item) => item.runId === runId)) return reply.code(404).send({ error: 'Run not found' });
    const raw = request.headers['last-event-id'] ?? request.query.after ?? '0';
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return reply.code(400).send({ error: 'Invalid event sequence' });
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
    });
    streams.add(reply.raw);
    let after = parsed;
    let closed = false;
    reply.raw.on('close', () => { closed = true; streams.delete(reply.raw); });
    while (!closed) {
      const events = await application.events(runId, after);
      for (const event of events) {
        const data = JSON.stringify(event);
        if (!reply.raw.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${data}\n\n`)) { closed = true; break; }
        after = Math.max(after, event.seq);
      }
      const runs = await application.listRuns();
      const run = runs.find((item) => item.runId === runId);
      if (!run || run.status === 'completed') {
        for (const event of await application.events(runId, after)) {
          if (!reply.raw.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)) break;
        }
        break;
      }
      if (!closed) await new Promise((resolve) => {
        const timer = setTimeout(done, 500);
        function done() { reply.raw.off('close', onClose); resolve(undefined); }
        function onClose() { clearTimeout(timer); closed = true; done(); }
        reply.raw.once('close', onClose);
      });
    }
    reply.raw.end();
  });
}
