export function CodeEditor({ label, value, onChange, readOnly = false }: { label: string; value: string; onChange?(value: string): void; readOnly?: boolean }) {
  return <div className="code-editor"><pre className="line-numbers" aria-hidden="true">{value.split('\n').map((_, index) => index + 1).join('\n')}</pre><textarea className="code" spellCheck={false} aria-label={label} value={value} readOnly={readOnly} onChange={(event) => onChange?.(event.target.value)}/></div>;
}
export function ScriptDiff({ before, after }: { before: string; after: string }) {
  const oldLines = before.split('\n'); const newLines = after.split('\n');
  return <div className="diff" aria-label="候选脚本差异">
    <section aria-label="对照版本源代码"><h3>比较版本</h3><pre>{oldLines.map((line, index) => <div className={line !== newLines[index] ? 'changed' : ''} key={index}>{index + 1} {line || ' '}</div>)}</pre></section>
    <section aria-label="当前候选"><h3>当前候选</h3><pre>{newLines.map((line, index) => <div className={line !== oldLines[index] ? 'changed' : ''} key={index}>{index + 1} {line || ' '}</div>)}</pre></section>
  </div>;
}
