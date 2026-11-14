import { expect } from '@playwright/test';
import type { Locator } from 'playwright';
import type { Assertion, Json, Step } from '../domain/definitions.js';
import type { AssertionResult, CaseContext } from '../domain/execution.js';
import { exactTarget, resolveLocator, selectMostLikelyMatch } from '../browser/locators.js';
import { resolveRawLocator } from '../browser/frames.js';
import type { ProjectSnapshot } from '../scripts/snapshot.js';
import type { ModelAdapter } from '../domain/model.js';
import { runAgent as runControlledAgent } from '../models/agent.js';
import { assertSemantic as runSemanticAssertion } from '../models/semantic.js';

export interface StepRunnerDependencies {
  snapshot?: ProjectSnapshot;
  runFixedScript?: (ref: string | { ref: string; args?: Record<string, Json>; saveAs?: string }, ctx: CaseContext, args?: Record<string, Json>) => Promise<Json>;
  runAgent?: (instruction: string, ctx: CaseContext, expected?: string) => Promise<Json>;
  assertSemantic?: (expected: string, ctx: CaseContext, screenshot?: boolean) => Promise<AssertionResult>;
  model?: ModelAdapter;
  maxAgentTurns?: number;
  maxAgentOutputTokens?: number;
  assertionOutputTokens?: number;
  timeoutMs?: number;
  semanticOutputTokens?: number;
  maxObservedElements?: number;
  maxObservedFrames?: number;
}

function evidence(expected: Json, observed: Json): Json { return { expected, observed }; }

async function assertionLocator(assertion: Exclude<Assertion, { kind: 'semantic' | 'url' }>, ctx: CaseContext): Promise<Locator> {
  const { target } = assertion;
  if (!target && assertion.kind === 'text') {
    const matches = ctx.page.getByText(assertion.text).filter({ visible: assertion.state === 'visible' });
    return selectMostLikelyMatch(matches, { exactMatch: ctx.page.getByText(assertion.text, { exact: true }).and(matches) });
  }
  if (!target) throw new Error('Target has no match');
  if (assertion.kind === 'count') return resolveRawLocator(ctx.page, target);
  const resolve = (assertion.kind === 'text' || assertion.kind === 'state') && assertion.state === 'hidden'
    ? resolveRawLocator : resolveLocator;
  const exact = exactTarget(target);
  return selectMostLikelyMatch(resolve(ctx.page, target), {
    exactMatch: exact ? resolve(ctx.page, exact) : undefined,
    requireVisibleMatch: resolve === resolveLocator && assertion.kind !== 'text',
  });
}

async function deterministicAssertion(assertion: Assertion, ctx: CaseContext, timeoutMs: number, locator?: Locator): Promise<AssertionResult> {
  if (assertion.kind === 'semantic') throw new Error('Semantic assertion must use its configured provider');
  let observed: Json = null;
  let matched = false;
  if (assertion.kind === 'url') {
    const pattern = new RegExp(assertion.matches);
    await expect.poll(() => ctx.page.url(), { timeout: timeoutMs }).toMatch(pattern);
    observed = ctx.page.url();
    matched = true;
    return { status: 'passed', evidence: evidence(assertion.matches, observed) };
  }
  if (!locator) throw new Error('Target has no match');
  if (assertion.kind === 'text') {
    await expect(locator).toHaveText(assertion.text, { timeout: timeoutMs });
    if (assertion.state === 'visible') await expect(locator).toBeVisible({ timeout: timeoutMs });
    else await expect(locator).toBeHidden({ timeout: timeoutMs });
    observed = (await locator.textContent()) ?? null;
    return { status: 'passed', evidence: evidence({ text: assertion.text, state: assertion.state }, observed) };
  }
  if (assertion.kind === 'value') {
    const secret = await locator.evaluate((node) => node instanceof HTMLInputElement && node.type === 'password');
    await expect(locator).toHaveValue(assertion.equals, { timeout: timeoutMs });
    observed = secret ? '[REDACTED]' : await locator.inputValue();
    return { status: 'passed', evidence: evidence(secret ? '[REDACTED]' : assertion.equals, observed) };
  }
  if (assertion.kind === 'count') {
    await expect.poll(() => locator.count(), { timeout: timeoutMs }).toBe(assertion.equals);
    observed = await locator.count();
    return { status: 'passed', evidence: evidence(assertion.equals, observed) };
  }
  switch (assertion.state) {
    case 'visible': await expect(locator).toBeVisible({ timeout: timeoutMs }); observed = true; break;
    case 'hidden': await expect(locator).toBeHidden({ timeout: timeoutMs }); observed = false; break;
    case 'enabled': await expect(locator).toBeEnabled({ timeout: timeoutMs }); observed = true; break;
    case 'disabled': await expect(locator).toBeDisabled({ timeout: timeoutMs }); observed = false; break;
    case 'checked': await expect(locator).toBeChecked({ timeout: timeoutMs }); observed = true; break;
  }
  matched = true;
  return { status: matched ? 'passed' : 'failed', evidence: evidence(assertion.state, observed) };
}

export async function runAssertion(assertion: Assertion, ctx: CaseContext, deps: StepRunnerDependencies = {}): Promise<AssertionResult> {
  if (assertion.kind === 'semantic') {
    if (deps.assertSemantic) return deps.assertSemantic(assertion.expected, ctx, assertion.screenshot);
    if (deps.model) return runSemanticAssertion(assertion.expected, ctx, { model: deps.model, screenshot: assertion.screenshot, maxOutputTokens: deps.semanticOutputTokens, maxElements: deps.maxObservedElements, maxFrames: deps.maxObservedFrames });
    return { status: 'pending', evidence: { expected: assertion.expected, reason: 'Semantic assertion provider is not configured' } };
  }
  let locator: Locator | undefined;
  try {
    if (assertion.kind !== 'url') locator = await assertionLocator(assertion, ctx);
    return await deterministicAssertion(assertion, ctx, deps.timeoutMs ?? 30_000, locator);
  }
  catch (error) {
    if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), { name: 'AbortError', cause: error });
    if (error instanceof Error && /ambiguous|no visible match|Unsupported ARIA role/.test(error.message)) throw error;
    let expected: Json = assertion.kind === 'text' ? { text: assertion.text, state: assertion.state }
      : assertion.kind === 'url' ? assertion.matches
      : assertion.kind === 'value' || assertion.kind === 'count' ? assertion.equals : assertion.state;
    let observed: Json = error instanceof Error ? error.message : 'Assertion did not match';
    try {
      if (assertion.kind === 'url') observed = ctx.page.url();
      else if (locator) {
        if (assertion.kind === 'count') observed = await locator.count();
        else if (assertion.kind === 'text') observed = await locator.count() ? await locator.textContent() : null;
        else if (assertion.kind === 'value') {
          const secret = await locator.evaluate((node) => node instanceof HTMLInputElement && node.type === 'password');
          if (secret) expected = '[REDACTED]';
          observed = secret ? '[REDACTED]' : await locator.inputValue();
        } else if (assertion.state === 'visible' || assertion.state === 'hidden') observed = await locator.isVisible();
        else if (assertion.state === 'enabled' || assertion.state === 'disabled') observed = await locator.isEnabled();
        else observed = await locator.isChecked();
      }
    } catch { /* Keep the assertion error when no safe observation is available. */ }
    return { status: 'failed', evidence: evidence(expected, observed) };
  }
}

export async function runStep(step: Step, ctx: CaseContext, deps: StepRunnerDependencies = {}): Promise<Json> {
  if (step.type === 'script') {
    if (!deps.runFixedScript) throw new Error(`Fixed script runner is not configured for ${step.ref}`);
    return deps.runFixedScript({ ref: step.ref, args: step.args, saveAs: step.saveAs }, ctx, step.args);
  }
  if (step.type === 'ai') {
    if (deps.runAgent) return deps.runAgent(step.instruction, ctx);
    if (deps.model) {
      const result = await runControlledAgent(step.instruction, ctx, { model: deps.model, maxTurns: deps.maxAgentTurns, maxOutputTokens: deps.maxAgentOutputTokens, assertionOutputTokens: deps.assertionOutputTokens, maxObservedElements: deps.maxObservedElements, maxObservedFrames: deps.maxObservedFrames });
      return { assertions: result.assertions as unknown as Json, plan: result.plan, usage: result.usage as unknown as Json, modelCalls: result.modelCalls };
    }
    throw new Error('AI runner is not configured');
  }
  if (step.type === 'foreach' || step.type === 'case') throw new Error('Workflow steps require a case runner');
  return await runAssertion(step, ctx, deps) as unknown as Json;
}

export async function runNaturalAgent(instruction: string, ctx: CaseContext, deps: StepRunnerDependencies = {}): Promise<{ assertions: AssertionResult[]; plan: Json; usage: { inputTokens: number | null; outputTokens: number | null }; modelCalls: number }> {
  if (deps.model) return runControlledAgent(instruction, ctx, { model: deps.model, assertions: false, finishAfterFinalStep: true, maxTurns: deps.maxAgentTurns, maxOutputTokens: deps.maxAgentOutputTokens, assertionOutputTokens: deps.assertionOutputTokens, maxObservedElements: deps.maxObservedElements, maxObservedFrames: deps.maxObservedFrames });
  if (!deps.runAgent) throw new Error('AI runner is not configured');
  const result = await deps.runAgent(instruction, ctx);
  if (result !== null && typeof result === 'object' && !Array.isArray(result) && Array.isArray(result.assertions)) {
    const usage = 'usage' in result && result.usage !== null && typeof result.usage === 'object' && !Array.isArray(result.usage) ? result.usage as unknown as { inputTokens: number | null; outputTokens: number | null } : { inputTokens: null, outputTokens: null };
    const modelCalls = 'modelCalls' in result && typeof result.modelCalls === 'number' ? result.modelCalls : 0;
    return { assertions: [], plan: 'plan' in result ? result.plan as Json : result, usage, modelCalls };
  }
  return { assertions: [], plan: result, usage: { inputTokens: null, outputTokens: null }, modelCalls: 0 };
}
