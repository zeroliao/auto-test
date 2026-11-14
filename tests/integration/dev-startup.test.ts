import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';

describe('development startup', () => {
  let launcher: ChildProcess | undefined;

  afterEach(async () => {
    if (launcher) await stopLauncher(launcher);
    launcher = undefined;
  });

  it('serves the hot-reloading workbench, API, and fixture site together', async () => {
    const command = process.platform === 'win32' ? 'cmd.exe' : 'npm';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm start'] : ['start'];
    launcher = spawn(command, args, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    launcher.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    launcher.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });

    let responses: { workbench: Response; hmrClient: Response; api: Response; fixture: Response } | undefined;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (launcher.exitCode !== null) throw new Error(`Development services exited early.\n${output}`);
      try {
        const [workbench, hmrClient, api, fixture] = await Promise.all([
          fetch('http://127.0.0.1:5173/'),
          fetch('http://127.0.0.1:5173/@vite/client'),
          fetch('http://127.0.0.1:5173/api/project'),
          fetch('http://127.0.0.1:4174/health'),
        ]);
        if ([workbench, hmrClient, api, fixture].every((response) => response.ok)) {
          responses = { workbench, hmrClient, api, fixture };
          break;
        }
      } catch {
        await delay(250);
      }
    }

    expect(responses, `Development services did not become ready.\n${output}`).toBeDefined();
    expect(await responses!.workbench.text()).toContain('/@vite/client');
    expect(await responses!.hmrClient.text()).toContain('WebSocket');
    expect(await responses!.api.json()).toHaveProperty('project');
    expect(await responses!.fixture.json()).toEqual({ status: 'ok' });
  });
});

async function stopLauncher(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    await new Promise<void>((resolve) => killer.once('exit', () => resolve()));
  } else {
    child.kill('SIGTERM');
  }
  await Promise.race([
    new Promise<void>((resolve) => child.once('exit', () => resolve())),
    delay(5_000),
  ]);
}
