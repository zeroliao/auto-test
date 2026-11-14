import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { z } from 'zod';
import type { Page } from 'playwright';
import { AssertionSchema, TargetSchema, type Assertion, type Json } from '../domain/definitions.js';
import type { Action, CaseContext } from '../domain/execution.js';
import { exactTarget, resolveLocator, selectMostLikelyMatch, stableActionTarget, usesDomOrder } from './locators.js';
import { resolveRawLocator } from './frames.js';
import { typeCredential } from './input.js';
import { observePage } from './observe.js';

const roleNames = ['alert', 'button', 'checkbox', 'combobox', 'dialog', 'heading', 'link', 'list', 'listitem', 'main', 'navigation', 'option', 'radio', 'region', 'row', 'searchbox', 'status', 'tab', 'tabpanel', 'textbox'];
const ActionSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('navigate'), url: z.string().url() }).strict(),
  z.object({ op: z.literal('click'), target: TargetSchema }).strict(),
  z.object({ op: z.literal('type'), target: TargetSchema, value: z.string().optional(), valueRef: z.string().optional(), secret: z.boolean().optional(), clear: z.boolean().optional(), blur: z.boolean().optional() }).strict().refine((action) => Number(action.value !== undefined) + Number(action.valueRef !== undefined) === 1),
  z.object({ op: z.literal('press'), target: TargetSchema, key: z.string().min(1) }).strict(),
  z.object({ op: z.literal('select'), target: TargetSchema, values: z.array(z.string()) }).strict(),
  z.object({ op: z.literal('check'), target: TargetSchema, checked: z.boolean() }).strict(),
  z.object({ op: z.literal('upload'), target: TargetSchema, files: z.array(z.string()).min(1) }).strict(),
  z.object({ op: z.literal('wait'), target: TargetSchema, state: z.enum(['visible', 'hidden', 'attached', 'detached']) }).strict(),
  z.object({ op: z.literal('assert'), assertion: AssertionSchema }).strict(),
  z.object({ op: z.literal('observe'), screenshot: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('handoff'), reason: z.string().min(1) }).strict(),
]);
const roles = new Set(roleNames);
function targetIsValid(target: z.infer<typeof TargetSchema>): boolean { return target.element.by !== 'role' || roles.has(target.element.role); }
function inside(path: string, root: string): boolean { const part = relative(root, path); return part === '' || (!part.startsWith(`..${sep}`) && part !== '..' && !isAbsolute(part)); }
function resolveValueReference(reference: string, vars: Record<string, Json>): unknown {
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(reference)) throw new Error(`Invalid input reference: ${reference}`);
  const first = reference.split('.')[0]!;
  const inputs = vars.inputs;
  let value: unknown = !Object.hasOwn(vars, first) && inputs && typeof inputs === 'object' && Object.hasOwn(inputs, first) ? inputs : vars;
  for (const part of reference.split('.')) {
    if (part === '__proto__' || part === 'prototype' || part === 'constructor' || value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) {
      throw new Error(`Input reference must resolve to a string`);
    }
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

export function createTools(ctx: Pick<CaseContext, 'page' | 'executionId' | 'vars'> & { pageId?: string; projectRoot?: string; runDir?: string; resolveSecret?: (ref: string) => string | undefined; markSensitive?: (value: string) => void | Promise<void>; isSensitive?: () => boolean; redact?: <T>(value: T) => T; assert?: (assertion: Assertion) => Promise<{ status: string; evidence: Json }>; handoff?: (reason: string) => Promise<void> }, options: { timeoutMs?: number; maxObservedElements?: number; maxObservedFrames?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? 60_000;
  ctx.page.setDefaultTimeout(timeoutMs);
  return { async execute(input, executionOptions?): Promise<Json> {
    const executionId = ctx.executionId;
    let action: Action;
    let sensitiveInput = false;
    try {
      action = ActionSchema.parse(input) as Action;
      if ('target' in action && !targetIsValid(action.target)) throw new Error(`Unsupported ARIA role: ${action.target.element.by === 'role' ? action.target.element.role : ''}`);
      if (action.op === 'navigate') { await ctx.page.goto(action.url, { timeout: timeoutMs }); return { status: 'passed', executionId, url: ctx.page.url() }; }
      if (action.op === 'observe') return Object.assign({}, await observePage(ctx.page, { screenshot: !ctx.isSensitive?.() && action.screenshot, pageId: ctx.pageId, maxElements: options.maxObservedElements, maxFrames: options.maxObservedFrames }), { executionId }) as Json;
      if (action.op === 'handoff') { await ctx.handoff?.(action.reason); return { status: 'passed', executionId }; }
      if (action.op === 'assert') return ctx.assert ? { ...await ctx.assert(action.assertion), executionId } : { status: 'error', executionId, error: 'Assertion handler is unavailable' };
      if (action.op === 'wait') {
        const matches = action.state === 'visible' ? resolveLocator(ctx.page, action.target) : resolveRawLocator(ctx.page, action.target);
        await matches.first().waitFor({ state: action.state, timeout: timeoutMs });
        return { status: 'passed', executionId };
      }
      const matches = resolveLocator(ctx.page, action.target);
      if (executionOptions?.waitForTarget) await matches.first().waitFor({ state: 'visible', timeout: timeoutMs });
      const exact = exactTarget(action.target);
      const locator = await selectMostLikelyMatch(matches, {
        exactMatch: exact ? resolveLocator(ctx.page, exact) : undefined,
        preferEnabled: true,
        requireVisibleMatch: !executionOptions?.waitForTarget,
      });
      const resolvedTarget = usesDomOrder(action.target) && !executionOptions?.waitForTarget
        ? await stableActionTarget(ctx.page, action.target, locator).catch(() => undefined)
        : undefined;
      const passed = { status: 'passed', executionId, ...(resolvedTarget ? { resolvedTarget: resolvedTarget as Json } : {}) };
      if (action.op === 'type') {
        const secretValue = action.valueRef === undefined ? undefined : ctx.resolveSecret?.(action.valueRef);
        sensitiveInput = action.secret === true || secretValue !== undefined || (await locator.getAttribute('type'))?.toLowerCase() === 'password';
        const value = action.value ?? secretValue ?? resolveValueReference(action.valueRef!, ctx.vars);
        if (typeof value !== 'string') throw new Error('Input reference must resolve to a string');
        if (sensitiveInput) await ctx.markSensitive?.(value);
        await typeCredential(locator, value, action);
        return { ...passed, ...(sensitiveInput ? { sensitiveInput: true, value: { matches: (await locator.inputValue()).length === value.length } } : { value: await locator.inputValue() }) };
      }
      if (action.op === 'press') {
        try { await locator.press(action.key, { timeout: timeoutMs }); return passed; }
        catch (error) { return { status: 'error', executionId, uncertain: true, error: error instanceof Error ? (ctx.redact?.(error.message) ?? error.message).slice(0, 500) : 'Press outcome is uncertain' }; }
      }
      if (action.op === 'select') { await locator.selectOption(action.values, { timeout: timeoutMs }); return passed; }
      if (action.op === 'check') { action.checked ? await locator.check({ timeout: timeoutMs }) : await locator.uncheck({ timeout: timeoutMs }); return passed; }
      if (action.op === 'upload') {
        const roots = [ctx.projectRoot, ctx.runDir].filter((root): root is string => !!root);
        if (!roots.length) throw new Error('Upload paths must be inside the project or run directory');
        const [canonicalRoots, canonicalFiles] = await Promise.all([
          Promise.all(roots.map((root) => realpath(root))),
          Promise.all(action.files.map((file) => realpath(file))),
        ]);
        if (canonicalFiles.some((file) => !canonicalRoots.some((root) => inside(file, root)))) throw new Error('Upload paths must be inside the project or run directory');
        await locator.setInputFiles(canonicalFiles, { timeout: timeoutMs }); return passed;
      }
      if (action.op === 'click') {
        try { await locator.click({ timeout: timeoutMs }); return passed; }
        catch (error) { return { status: 'error', executionId, uncertain: true, error: error instanceof Error ? (ctx.redact?.(error.message) ?? error.message).slice(0, 500) : 'Click outcome is uncertain' }; }
      }
      return { status: 'error', executionId, error: 'Unsupported action' };
    } catch (error) { return { status: 'error', executionId, error: sensitiveInput ? 'Sensitive input could not be filled' : error instanceof Error ? (ctx.redact?.(error.message) ?? error.message).slice(0, 500) : 'Tool action failed' }; }
  } } satisfies CaseContext['tools'];
}
