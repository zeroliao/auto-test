import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface DevelopmentCommand {
  name: string;
  args: string[];
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const commands: DevelopmentCommand[] = [
  { name: 'backend', args: ['--import', 'tsx', '--watch', 'scripts/start.ts'] },
  { name: 'workbench', args: ['node_modules/vite/bin/vite.js', '--config', 'web/vite.config.ts', '--host', '127.0.0.1', '--strictPort'] },
];

async function main(): Promise<void> {
  const children = commands.map(({ name, args }) => {
    const child = spawn(process.execPath, args, { cwd: projectRoot, stdio: 'inherit' });
    child.on('error', (error) => {
      process.stderr.write(`${name} failed to start: ${error.message}\n`);
      process.exitCode = 1;
      void stop();
    });
    child.on('exit', (code) => {
      if (stopping) return;
      process.exitCode = code ?? 1;
      void stop();
    });
    return child;
  });

  let stopping = false;
  let stopPromise: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = Promise.all(children.map(stopChild)).then(() => undefined);
    return stopPromise;
  };

  const shutdown = () => { void stop(); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  await Promise.all(children.map((child) => new Promise<void>((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) resolveExit();
    else child.once('exit', () => resolveExit());
  })));
  process.off('SIGINT', shutdown);
  process.off('SIGTERM', shutdown);
  await stopPromise;
}

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return Promise.resolve();
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
  return new Promise((resolveExit) => child.once('exit', () => resolveExit()));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
