import { readFileSync } from 'node:fs';

export interface FixtureScenario {
  id: string;
  path: string;
  tags: string[];
  expected: string;
  parallelSafe: boolean;
  testFile?: string;
  resetNamespace?: string;
  requiresModel?: boolean;
}

export interface FixtureManifest {
  version: 1;
  outDir: string;
  htmlDir: string;
  site: { host: '127.0.0.1'; port: number; framePort: number };
  scenarios: FixtureScenario[];
}

export const scenarios: FixtureScenario[] = [
  { id: 'login', path: '/login', tags: ['baseline', 'login'], expected: 'Welcome, demo', parallelSafe: true },
  { id: 'keyboard-login', path: '/keyboard-login', tags: ['baseline', 'login', 'keyboard'], expected: 'Welcome, demo', parallelSafe: true },
  { id: 'customers', path: '/customers', tags: ['baseline', 'crud'], expected: 'Customer created', parallelSafe: true },
  { id: 'browser-input', path: '/browser-input', tags: ['browser', 'input'], expected: 'Input ready', parallelSafe: true },
  { id: 'frame-host', path: '/frame-host', tags: ['browser', 'frames'], expected: 'Frame ready', parallelSafe: true },
  { id: 'frame-inner', path: '/frame-inner', tags: ['browser', 'frames'], expected: 'Frame ready', parallelSafe: true },
  { id: 'frame-input', path: '/frame-input', tags: ['browser', 'frames'], expected: 'Frame ready', parallelSafe: true },
];

export const matrixScenarios: FixtureScenario[] = JSON.parse(readFileSync(new URL('../../fixtures/matrix.json', import.meta.url), 'utf8')) as FixtureScenario[];
