import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApplication } from '../src/app/composition.js';
import type { FixtureManifest } from '../src/fixtures/catalog.js';
import { generateFixtures } from '../src/fixtures/generate.js';
import { startFixtureSite } from '../src/fixtures/server.js';
import { createServer } from '../src/server/app.js';

export interface StartProjectOptions { webPort?: number; fixturePort?: number }
export interface RunningProject { webURL: string; fixtureURL: string; close(): Promise<void> }

export async function startProject(rootPath = process.cwd(), options: StartProjectOptions = {}): Promise<RunningProject> {
  const root = resolve(rootPath);
  const fixturePort = options.fixturePort ?? 4174;
  const fixtureDirectory = join(root, '.autotest', 'fixtures');
  const manifestPath = join(fixtureDirectory, 'manifest.json');
  try { await access(manifestPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await generateFixtures(fixtureDirectory, { includeMatrix: true, baseURL: `http://127.0.0.1:${fixturePort}` });
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as FixtureManifest;
  const application = await createApplication(root);
  let fixtureSite: Awaited<ReturnType<typeof startFixtureSite>> | undefined;
  let webServer: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    fixtureSite = await startFixtureSite(manifest, { port: fixturePort });
    webServer = await createServer(application, { port: options.webPort ?? 4173 });
  } catch (error) {
    await Promise.allSettled([
      ...(webServer ? [webServer.close()] : []),
      ...(fixtureSite ? [fixtureSite.close()] : []),
      application.close(),
    ]);
    throw error;
  }

  let closePromise: Promise<void> | undefined;
  return {
    webURL: webServer.url,
    fixtureURL: fixtureSite.baseURL,
    close() {
      closePromise ??= (async () => {
        const results = await Promise.allSettled([webServer!.close(), fixtureSite!.close(), application.close()]);
        const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
        if (errors.length) throw new AggregateError(errors, 'Failed to stop all project services');
      })();
      return closePromise;
    },
  };
}

async function main(): Promise<void> {
  const running = await startProject();
  process.stdout.write(`Workbench: ${running.webURL}\nFixture site: ${running.fixtureURL}\nPress Ctrl+C to stop both services.\n`);

  await new Promise<void>((resolveShutdown, rejectShutdown) => {
    let stopping = false;
    const shutdown = () => {
      if (stopping) return;
      stopping = true;
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      void running.close().then(resolveShutdown, rejectShutdown);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
