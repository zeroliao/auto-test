import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CaseResult, RunResult, RuntimeEvent } from '../domain/execution.js';
import { EventStore, redactKnownSecrets } from './events.js';
import { renderJUnit } from './junit.js';
import { localizeEventData, localizeEventType, localizeFailure, localizeStatus } from './summary.js';

export interface WriteReportOptions { events?: RuntimeEvent[]; snapshot?: unknown; artifacts?: Record<string, string[]>; secrets?: readonly string[] }
const esc = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function iterations(item: CaseResult): string {
  const rows = item.iterations ?? [];
  const rowLabel = item.rowIndex ? `<p>输入数据第 ${item.rowIndex} 行</p>` : '';
  if (!rows.length) return rowLabel;
  return rowLabel + `<details><summary>迭代与子用例结果（${rows.length}）</summary><ul>${rows.map(row =>
    `<li>${esc([row.step, row.label, row.caseId, localizeStatus(row.status), row.reason].filter(Boolean).join(' · '))}<ul>${(row.assertions ?? []).map(assertion =>
      `<li>${esc(localizeStatus(assertion.status))} · ${esc(JSON.stringify(assertion.evidence))}</li>`).join('')}</ul></li>`).join('')}</ul></details>`;
}

export async function writeReports(run: RunResult, dir: string, options: WriteReportOptions = {}): Promise<void> {
  await mkdir(join(dir, 'artifacts'), { recursive: true });
  await mkdir(join(dir, 'snapshot'), { recursive: true });
  const result = redactKnownSecrets({ ...run, cases: run.cases.map((item) => ({ ...item, artifacts: options.artifacts?.[item.executionId] ?? item.artifacts, usage: { inputTokens: item.usage.inputTokens, outputTokens: item.usage.outputTokens } })) }, options.secrets);
  await writeFile(join(dir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  const events = redactKnownSecrets(options.events ?? await new EventStore(dir).readAfter(0), options.secrets);
  await writeFile(join(dir, 'events.ndjson'), events.length ? `${events.map((event) => JSON.stringify(event)).join('\n')}\n` : '', 'utf8');
  const rows = result.cases.map((item) => `<tr><td>${esc(item.groupId)}</td><td>${esc(item.caseId)}</td><td>${esc(localizeStatus(item.status))}</td><td>${esc(item.reason ? localizeFailure(item.reason) : '')}</td><td>${item.usage.inputTokens ?? '未知'}/${item.usage.outputTokens ?? '未知'}</td><td>${esc(item.sourceVersion ?? '')}${item.parentExecutionId ? ` → ${esc(item.parentExecutionId)}` : ''}<ul>${item.assertions.map((assertion) => `<li>${esc(localizeStatus(assertion.status))}: ${esc(JSON.stringify(assertion.evidence))}</li>`).join('')}</ul><ol>${(item.executionSummary ?? []).map((step) => `<li>${esc(step.seq)}. ${esc(step.purpose)}：${esc(step.result)}${step.reason ? `；${esc(localizeFailure(step.reason))}` : ''}${step.fixSuggestion ? `；建议：${esc(step.fixSuggestion)}` : ''}</li>`).join('')}</ol>${iterations(item)}${item.artifacts.map((artifact) => `<a href="${esc(artifact)}">${esc(artifact)}</a>`).join(' ')}</td></tr>`).join('\n');
  const logs = events.map((event) => `<li><time>${esc(event.at)}</time> ${esc(localizeEventType(event.type))}：${esc(JSON.stringify(localizeEventData(event.data)))}</li>`).join('\n');
  const repairs = (result.repairs ?? []).map((item) => `<tr><td>${esc(item.groupId)}</td><td>${esc(item.caseId)}</td><td>${esc(item.originalExecutionId)}</td><td>${esc(item.attempt?.executionId ?? '')}</td><td>${esc(item.attempt ? localizeStatus(item.attempt.status) : '已诊断')}</td><td>${esc(JSON.stringify(item.diagnosis))}${item.candidate ? `；候选版本 ${esc(item.candidate.version)}` : ''}</td></tr>`).join('\n');
  await writeFile(join(dir, 'report.html'), `<!doctype html><html><head><meta charset="utf-8"><title>运行报告 ${esc(result.runId)}</title></head><body><main><h1>运行报告 ${esc(result.runId)}</h1><table><thead><tr><th>分组</th><th>用例</th><th>状态</th><th>原因</th><th>模型令牌（输入/输出）</th><th>执行步骤、产物与断言证据</th></tr></thead><tbody>${rows}</tbody></table><h2>独立修复尝试</h2><table><thead><tr><th>分组</th><th>用例</th><th>原执行</th><th>修复执行</th><th>状态</th><th>诊断与候选版本</th></tr></thead><tbody>${repairs}</tbody></table><h2>分组问题</h2><ul>${result.groupIssues.map((issue) => `<li>${esc(issue.groupId)} ${esc(issue.phase === 'setup' ? '初始化' : '清理')}: ${esc(localizeFailure(issue.message))}</li>`).join('')}</ul><h2>运行事件</h2><ul>${logs}</ul></main></body></html>`, 'utf8');
  await writeFile(join(dir, 'junit.xml'), renderJUnit(result), 'utf8');
  if (options.snapshot !== undefined) await writeFile(join(dir, 'snapshot', 'snapshot.json'), `${JSON.stringify(redactKnownSecrets(options.snapshot, options.secrets), null, 2)}\n`, 'utf8');
}
