import type { RunResult, Status } from '../domain/execution.js';

const failureElement: Record<Status, 'failure' | 'error' | 'skipped' | null> = {
  passed: null, failed: 'failure', error: 'error', blocked: 'error', pending: 'error', skipped: 'skipped', cancelled: 'error',
};
const xml = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

export function renderJUnit(run: RunResult): string {
  const failures = run.cases.filter((item) => failureElement[item.status] === 'failure').length;
  const runIssues = [...run.groupIssues.map((issue) => ({ name: `${issue.groupId}:${issue.phase}`, message: issue.message })), ...(run.errors.length ? [{ name: 'run-errors', message: run.errors.join('\n') }] : [])];
  const errors = run.cases.filter((item) => failureElement[item.status] === 'error').length + runIssues.length;
  const skipped = run.cases.filter((item) => failureElement[item.status] === 'skipped').length;
  const cases = run.cases.map((item) => {
    const outcome = failureElement[item.status];
    const content = outcome === 'skipped' ? '<skipped/>' : outcome ? `<${outcome} message="${xml(item.reason ?? item.status)}">${xml(item.reason ?? item.status)}</${outcome}>` : '';
    return `  <testcase classname="${xml(item.groupId)}" name="${xml(item.caseId)}" time="${Math.max(0, item.activeMs) / 1000}">${content}</testcase>`;
  }).join('\n');
  const issues = runIssues.map((issue) => `  <testcase classname="run" name="${xml(issue.name)}"><error message="${xml(issue.message)}">${xml(issue.message)}</error></testcase>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${xml(run.runId)}" tests="${run.cases.length + runIssues.length}" failures="${failures}" errors="${errors}" skipped="${skipped}">\n${cases}\n${issues}\n</testsuite>\n`;
}
