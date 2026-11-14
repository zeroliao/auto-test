import type { RunResult, Status } from '../domain/execution.js';

export function summarizeRun(run: Pick<RunResult, 'cases'> & Partial<Pick<RunResult, 'repairs'>>): { exitCode: 0 | 1 | 2; counts: Record<Status, number>; repairCounts: Record<Status, number> } {
  const counts: Record<Status, number> = { passed: 0, failed: 0, error: 0, blocked: 0, skipped: 0, pending: 0, cancelled: 0 };
  for (const result of run.cases) counts[result.status]++;
  const repairCounts: Record<Status, number> = { passed: 0, failed: 0, error: 0, blocked: 0, skipped: 0, pending: 0, cancelled: 0 };
  for (const repair of run.repairs ?? []) if (repair.attempt) repairCounts[repair.attempt.status]++;
  const exitCode = run.cases.length === 0 ? 2 : counts.passed === run.cases.length ? 0 : 1;
  return { exitCode, counts, repairCounts };
}
