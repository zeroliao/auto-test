import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { InputValuesSchema, RunBindingsSchema } from '../domain/definitions.js';
import { createApplication } from '../app/composition.js';
import type { RunRequest, RunResult } from '../domain/execution.js';
import { generateFixtures } from '../fixtures/generate.js';
import { startFixtureSite } from '../fixtures/server.js';
import type { FixtureManifest } from '../fixtures/catalog.js';
import { summarizeRun } from '../reports/result.js';

export interface CommandIO { stdout(text: string): void; stderr(text: string): void; cwd: string }
const defaultIO: CommandIO = { stdout: (text) => process.stdout.write(text), stderr: (text) => process.stderr.write(text), cwd: process.cwd() };
const selectionSchema = z.array(z.object({ caseId: z.string().min(1), version: z.string().regex(/^[a-f0-9]{64}$/), groupId: z.string().min(1).optional(), ...RunBindingsSchema.shape }).strict()).min(1);

export async function executeCommand(args: string[], io: CommandIO = defaultIO): Promise<0 | 1 | 2> {
  const options = parse(args); const [command, subcommand] = options.positionals;
  const root = resolve(io.cwd, one(options, 'root') ?? '.');
  if (!command || command === 'help' || options.flags.has('help')) { io.stdout('autotest run | scripts validate|enable | web | fixtures generate|serve | report <run-id>\nOptions: --root <project>\n'); return 0; }
  if (command === 'fixtures') {
    if (subcommand === 'generate') { const manifest = await generateFixtures(resolve(root, one(options, 'out') ?? '.autotest/fixtures'), { includeMatrix: true }); io.stdout(`${JSON.stringify(manifest)}\n`); return 0; }
    if (subcommand === 'serve') { const path = resolve(root, one(options, 'manifest') ?? '.autotest/fixtures/manifest.json'); const manifest = JSON.parse(await readFile(path, 'utf8')) as FixtureManifest; const site = await startFixtureSite(manifest, { port: port(options, 0) }); io.stdout(`${site.baseURL}\n`); await untilInterrupted(site.close); return 0; }
    throw new Error('Expected fixtures generate or serve');
  }
  const application = await createApplication(root);
  let localServer: { url: string; close(): Promise<void> } | undefined;
  try {
    if (command === 'report') { if (!subcommand || options.positionals.length !== 2) throw new Error('Expected report <run-id>'); io.stdout(`${await application.reportPath(subcommand)}\n`); return 0; }
    if (command === 'web') { const { createServer } = await import('../server/app.js'); localServer = await createServer(application, { port: port(options, 4173) }); io.stdout(`${localServer.url}\n`); await untilInterrupted(async () => { await application.close(); await localServer?.close(); localServer = undefined; }); return 0; }
    if (command === 'scripts') {
      const path = one(options, 'selection'); if (!path) throw new Error('--selection is required');
      const selections = selectionSchema.parse(JSON.parse(await readFile(resolve(io.cwd, path), 'utf8')));
      if (subcommand === 'validate') { const results = await application.validateVersions(selections); io.stdout(`${JSON.stringify(results)}\n`); return results.every((result) => result.cases.length && !result.errors.length && !result.groupIssues.length && summarizeRun(result).exitCode === 0) ? 0 : 1; }
      if (subcommand === 'enable') { const strategy = one(options, 'strategy'); if (strategy !== 'direct' && strategy !== 'validated') throw new Error('--strategy must be direct or validated'); const results = await application.activateVersions(selections, strategy); io.stdout(`${JSON.stringify(results)}\n`); return results.every((result) => result.enabled) ? 0 : 1; }
      throw new Error('Expected scripts validate or enable');
    }
    if (command !== 'run') throw new Error(`Unknown command '${command}'`);
    const mode = one(options, 'mode'); if (mode && !['auto', 'model', 'replay'].includes(mode)) throw new Error('--mode must be auto, model, or replay');
    const request: RunRequest = { ...(options.values.group ? { groupIds: options.values.group } : {}), ...(options.values.case ? { caseIds: options.values.case } : {}), ...(options.flags.has('standalone') ? { standalone: true } : {}), ...(options.flags.has('headed') ? { headed: true } : {}), ...(mode ? { mode: mode as RunRequest['mode'] } : {}) };
    const inputFile = one(options, 'inputs');
    const rowsFile = one(options, 'rows');
    const profile = one(options, 'profile');
    const bindings = RunBindingsSchema.parse({
      profile, inputs: inputFile ? JSON.parse(await readFile(resolve(io.cwd, inputFile), 'utf8')) : undefined,
    });
    if (rowsFile) request.rows = z.record(z.string().min(1), z.array(InputValuesSchema).min(1)).parse(JSON.parse(await readFile(resolve(io.cwd, rowsFile), 'utf8')));
    const run = await application.run({ ...request, ...bindings });
    io.stdout(`Run ${run.runId}\n`);
    let interrupted = false; let deadline: ReturnType<typeof setTimeout> | undefined;
    const interrupt = () => {
      if (interrupted) { process.exitCode = 130; process.exit(130); }
      interrupted = true; application.cancelRun(run.runId); io.stderr('Cancellation requested; waiting for cleanup.\n');
      deadline = setTimeout(() => { io.stderr('Cleanup deadline exceeded; existing results remain on disk.\n'); process.exit(130); }, 15_000);
    };
    process.on('SIGINT', interrupt);
    let startingServer = false;
    const monitor = setInterval(() => {
      if (startingServer || localServer || !application.handoffs.list().some((entry) => entry.runId === run.runId && entry.status === 'waiting')) return;
      startingServer = true;
      void import('../server/app.js').then(({ createServer }) => createServer(application, { port: 0 })).then((server) => { localServer = server; io.stdout(`Handoff control: ${server.url}\n`); }).catch((error: unknown) => io.stderr(formatCliError(error))).finally(() => { startingServer = false; });
    }, 100);
    try { const result = await run.completion; io.stdout(`${JSON.stringify(result)}\n`); return exitCode(result); }
    finally { clearInterval(monitor); process.off('SIGINT', interrupt); if (deadline) clearTimeout(deadline); while (startingServer) await new Promise((done) => setTimeout(done, 10)); }
  } finally { await localServer?.close(); await application.close(); }
}

function exitCode(result: RunResult): 0 | 1 | 2 { if (result.errors.length && !result.cases.length) return 2; if (result.errors.length || result.groupIssues.length || result.cases.some((item) => item.cleanup.status === 'error')) return 1; if (result.cases.length && result.cases.every((item) => item.status === 'passed' || item.status === 'skipped')) return 0; return summarizeRun(result).exitCode; }
export function formatCliError(error: unknown): string { return `autotest: ${error instanceof Error ? error.message : 'Command failed'}\n`; }
interface Options { positionals: string[]; values: Record<string, string[]>; flags: Set<string> }
function parse(args: string[]): Options {
  const options: Options = { positionals: [], values: {}, flags: new Set() };
  const flags = new Set(['help', 'headed', 'standalone']); const values = new Set(['root', 'group', 'case', 'mode', 'selection', 'strategy', 'port', 'out', 'manifest', 'inputs', 'profile', 'rows']);
  for (let i = 0; i < args.length; i++) {
    const value = args[i]!; if (!value.startsWith('--')) { options.positionals.push(value); continue; }
    const key = value.slice(2); if (flags.has(key)) { options.flags.add(key); continue; }
    if (!values.has(key)) throw new Error(`Unknown option '${value}'`);
    const next = args[++i]; if (!next || next.startsWith('--')) throw new Error(`Missing value for ${value}`);
    (options.values[key] ??= []).push(next);
  }
  for (const [key, list] of Object.entries(options.values)) if (!['group', 'case'].includes(key) && list.length !== 1) throw new Error(`Option --${key} must be supplied once`);
  return options;
}
function one(options: Options, key: string): string | undefined { return options.values[key]?.[0]; }
function port(options: Options, fallback: number): number { const value = one(options, 'port'); const parsed = value === undefined ? fallback : Number(value); if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) throw new Error('Invalid port'); return parsed; }
function untilInterrupted(close: () => Promise<void>): Promise<void> { return new Promise((resolveResult, reject) => { const stop = () => { process.off('SIGINT', stop); void close().then(resolveResult, reject); }; process.on('SIGINT', stop); }); }
