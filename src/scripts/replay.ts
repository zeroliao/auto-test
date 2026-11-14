import type { Assertion, ScriptRef, WorkflowStep } from '../domain/definitions.js';
import type { Action, CaseContext } from '../domain/execution.js';

import { resolveVariables } from '../project/variables.js';

export type ReplayProgramEntry =
  | { type: 'action'; action: Action }
  | { type: 'script'; ref: ScriptRef }
  | { type: 'workflow'; step: WorkflowStep }
  | { type: 'ai'; instruction: string; reason: string };
export type ReplayContext = Pick<CaseContext, 'signal' | 'tools' | 'assert' | 'vars' | 'groupVars' | 'replay'>;

/** Runtime-only replay executor. Keep compiler and package dependencies out of snapshot bundles. */
export async function executeReplayProgram(ctx: ReplayContext, program: readonly ReplayProgramEntry[]): Promise<void> {
  if (ctx.signal.aborted) throw Object.assign(new Error('Replay execution was aborted'), { name: 'AbortError' });
  for (const entry of program) {
    if (ctx.signal.aborted) throw Object.assign(new Error('Replay execution was aborted'), { name: 'AbortError' });
    if (entry.type === 'workflow') {
      if (!ctx.replay?.runWorkflow) throw new Error('Workflow replay is not configured');
      if (!await ctx.replay.runWorkflow(entry.step, ctx as CaseContext)) return;
      continue;
    }
    if (entry.type === 'ai') {
      if (!ctx.replay?.runAI) throw new Error(`AI replay step is not configured: ${entry.reason}`);
      await ctx.replay.runAI(entry.instruction, ctx as CaseContext);
      continue;
    }
    if (entry.type === 'script') {
      if (!ctx.replay?.runScript) throw new Error(`Fixed script replay runner is not configured for ${entry.ref.ref}`);
      await ctx.replay.runScript(entry.ref, ctx as CaseContext);
      continue;
    }
    if (entry.action.op === 'assert') {
      if (ctx.replay?.skipAssertions) continue;
      const result = await ctx.assert(resolveVariables(entry.action.assertion, { ...ctx.groupVars, ...ctx.vars }, {}) as Assertion);
      if (result.status !== 'passed') throw new Error(`Replay assertion ${result.status}: ${JSON.stringify(result.evidence)}`);
      continue;
    }
    const result = await ctx.tools.execute(entry.action, { waitForTarget: true });
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.status !== 'passed') throw new Error(`Replay action failed: ${JSON.stringify(result)}`);
  }
}
