import { z } from 'zod';

export const JsonSchema: z.ZodType<Json> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number(), z.string(), z.array(JsonSchema), z.record(z.string(), JsonSchema),
]));

export const ScriptRefSchema = z.object({
  ref: z.string().min(1),
  args: z.record(z.string(), JsonSchema).optional(),
  saveAs: z.string().min(1).optional(),
}).strict();

export const FrameTargetSchema = z.object({ selector: z.string().min(1) }).strict();
export const ElementTargetSchema = z.union([
  z.object({ by: z.literal('role'), role: z.string(), name: z.string(), exact: z.boolean().optional() }).strict(),
  z.object({ by: z.enum(['label', 'text', 'testId', 'css']), value: z.string(), exact: z.boolean().optional() }).strict(),
]);
export const TargetSchema = z.object({ frames: z.array(FrameTargetSchema).optional(), element: ElementTargetSchema }).strict();

export const AssertionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string(), state: z.enum(['visible', 'hidden']), target: TargetSchema.optional() }).strict(),
  z.object({ kind: z.literal('url'), matches: z.string() }).strict(),
  z.object({ kind: z.literal('value'), target: TargetSchema, equals: z.string() }).strict(),
  z.object({ kind: z.literal('count'), target: TargetSchema, equals: z.number().int().nonnegative() }).strict(),
  z.object({ kind: z.literal('state'), target: TargetSchema, state: z.enum(['visible', 'hidden', 'enabled', 'disabled', 'checked']) }).strict(),
  z.object({ kind: z.literal('semantic'), expected: z.string(), screenshot: z.boolean().optional() }).strict(),
]);

const AtomicStepSchema = z.union([
  z.object({ type: z.literal('script'), ref: z.string().min(1), args: z.record(z.string(), JsonSchema).optional(), saveAs: z.string().min(1).optional() }).strict(),
  z.object({ type: z.literal('ai'), instruction: z.string().min(1) }).strict(),
  z.object({ type: z.literal('assert'), kind: z.literal('text'), text: z.string(), state: z.enum(['visible', 'hidden']), target: TargetSchema.optional() }).strict(),
  z.object({ type: z.literal('assert'), kind: z.literal('url'), matches: z.string() }).strict(),
  z.object({ type: z.literal('assert'), kind: z.literal('value'), target: TargetSchema, equals: z.string() }).strict(),
  z.object({ type: z.literal('assert'), kind: z.literal('count'), target: TargetSchema, equals: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('assert'), kind: z.literal('state'), target: TargetSchema, state: z.enum(['visible', 'hidden', 'enabled', 'disabled', 'checked']) }).strict(),
  z.object({ type: z.literal('assert'), kind: z.literal('semantic'), expected: z.string(), screenshot: z.boolean().optional() }).strict(),
]);

export const InputNameSchema = z.string().regex(/^[A-Za-z_]\w*$/).refine((name) => !['__proto__', 'prototype', 'constructor'].includes(name));
export const InputValuesSchema = z.record(InputNameSchema, JsonSchema);
export const InputVariableBindingsSchema = z.record(InputNameSchema, InputNameSchema);
export const RunBindingsSchema = z.object({
  profile: InputNameSchema.optional(),
  inputs: z.record(z.string().min(1), InputValuesSchema).optional(),
  inputVariables: z.record(z.string().min(1), InputVariableBindingsSchema).optional(),
}).strict();
const InputProfileSchema = z.object({
  values: InputValuesSchema.optional(),
  file: z.string().min(1).optional(),
  secrets: z.record(InputNameSchema, z.union([
    z.object({ env: z.string().regex(/^[A-Za-z_]\w*$/) }).strict(),
    z.object({ local: InputNameSchema }).strict(),
  ])).optional(),
}).strict();
export const InputTypeSchema = z.enum(['string', 'number', 'boolean', 'object', 'array']);
export const InputDefinitionSchema = z.object({
  type: InputTypeSchema,
  required: z.boolean().optional(),
  secret: z.boolean().optional(),
  default: JsonSchema.optional(),
  defaultVariable: InputNameSchema.optional(),
  items: InputTypeSchema.optional(),
}).strict().refine((input) => (!input.secret || (input.type === 'string' && input.default === undefined)) && (!input.items || input.type === 'array') && (input.default === undefined || !input.defaultVariable), '参数的默认值只能选填一个来源，敏感参数应引用密钥变量');

export const ManagedVariableSchema = z.union([
  z.object({ type: InputTypeSchema, value: JsonSchema, secret: z.literal(false).optional() }).strict(),
  z.object({ type: z.literal('string'), secret: z.literal(true), binding: z.union([
    z.object({ local: InputNameSchema }).strict(),
    z.object({ env: InputNameSchema }).strict(),
  ]) }).strict(),
]);
export const ManagedVariablesSchema = z.record(InputNameSchema, ManagedVariableSchema);
export type ManagedVariables = z.infer<typeof ManagedVariablesSchema>;
export type InputDefinition = z.infer<typeof InputDefinitionSchema>;
export type InputType = z.infer<typeof InputTypeSchema>;

const CaseStepSchema = z.object({ type: z.literal('case'), ref: z.string().min(1), args: InputValuesSchema.optional() }).strict();
export type CaseStep = z.infer<typeof CaseStepSchema>;
export type ForEachStep = {
  type: 'foreach'; items: Json; as: string; steps: Step[]; onError?: 'stop' | 'continue'; allowEmpty?: boolean; key?: string;
};
export type Step = z.infer<typeof AtomicStepSchema> | CaseStep | ForEachStep;
export type WorkflowStep = CaseStep | ForEachStep;
const ForEachStepSchema: z.ZodType<ForEachStep> = z.object({
  type: z.literal('foreach'),
  items: JsonSchema,
  as: InputNameSchema.refine((name) => name !== 'inputs' && name !== 'env'),
  steps: z.array(z.lazy(() => StepSchema)).min(1),
  onError: z.enum(['stop', 'continue']).optional(),
  allowEmpty: z.boolean().optional(),
  key: InputNameSchema.optional(),
}).strict();
export const StepSchema: z.ZodType<Step> = z.union([AtomicStepSchema, CaseStepSchema, ForEachStepSchema]);

export function* walkSteps(steps: readonly Step[]): Generator<Step> {
  for (const step of steps) {
    yield step;
    if (step.type === 'foreach') yield* walkSteps(step.steps);
  }
}

const CaseCommonSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  beforeEach: z.array(ScriptRefSchema).default([]),
  cleanup: z.array(ScriptRefSchema).default([]),
  timeoutMs: z.number().int().positive().optional(),
  allowReplaySideEffects: z.boolean().default(false),
  inputs: z.record(InputNameSchema, InputDefinitionSchema).optional(),
  logging: z.object({ success: z.boolean().default(false), failure: z.boolean().default(true) }).strict().default({ success: false, failure: true }).optional(),
});

export const CaseSchema = z.discriminatedUnion('mode', [
  CaseCommonSchema.extend({ mode: z.literal('natural'), description: z.string().min(1), expected: z.string().optional() }).strict(),
  CaseCommonSchema.extend({ mode: z.literal('steps'), steps: z.array(StepSchema).min(1) }).strict(),
]);

export const RepairPolicySchema = z.object({
  enabled: z.boolean().default(false),
  maxAttempts: z.number().int().nonnegative().default(0),
  allowSideEffects: z.boolean().default(false),
}).strict();

export const GroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  session: z.enum(['shared', 'isolated']).default('shared'),
  execution: z.enum(['serial', 'parallel']).default('serial'),
  concurrency: z.number().int().positive().default(1),
  setup: z.array(ScriptRefSchema).default([]),
  teardown: z.array(ScriptRefSchema).default([]),
  beforeEach: z.array(ScriptRefSchema).default([]),
  cases: z.array(z.string().min(1)),
  failFast: z.boolean().default(false),
  video: z.boolean().default(false),
  repair: RepairPolicySchema.default({ enabled: false, maxAttempts: 0, allowSideEffects: false }),
  sessionStorage: z.array(z.object({ origin: z.string().url(), keys: z.array(z.string()) }).strict()).default([]),
}).strict().superRefine((group, context) => {
  if (group.execution === 'serial' && group.concurrency !== 1) {
    context.addIssue({ code: 'custom', message: 'Serial groups must have concurrency 1', path: ['concurrency'] });
  }
});

export const ModelConfigSchema = z.object({
  adapter: z.string().min(1),
  baseURL: z.string().url(),
  model: z.string().min(1),
  apiKeyEnv: z.string().min(1).optional(),
  vision: z.boolean().default(false),
  tools: z.boolean().default(true),
}).strict();

export const ModelRoutesSchema = z.object({
  text: z.string().min(1).optional(),
  vision: z.string().min(1).optional(),
}).strict();

export const ExecutionConfigSchema = z.object({
  agent: z.object({
    maxTurns: z.number().int().positive().default(60),
    maxOutputTokens: z.number().int().positive().default(4096),
  }).strict().default({ maxTurns: 60, maxOutputTokens: 4096 }),
  model: z.object({
    assertionOutputTokens: z.number().int().positive().default(1200),
    diagnosisOutputTokens: z.number().int().positive().default(1600),
    retryAttempts: z.number().int().positive().default(10),
    retryInitialDelayMs: z.number().int().nonnegative().default(250),
  }).strict().default({ assertionOutputTokens: 1200, diagnosisOutputTokens: 1600, retryAttempts: 10, retryInitialDelayMs: 250 }),
  observation: z.object({
    maxElements: z.number().int().positive().default(500),
    maxFrames: z.number().int().positive().default(100),
  }).strict().default({ maxElements: 500, maxFrames: 100 }),
}).strict().default({
  agent: { maxTurns: 60, maxOutputTokens: 4096 },
  model: { assertionOutputTokens: 1200, diagnosisOutputTokens: 1600, retryAttempts: 10, retryInitialDelayMs: 250 },
  observation: { maxElements: 500, maxFrames: 100 },
});

export const ProjectSchema = z.object({
  root: z.string().min(1),
  baseURL: z.string().url(),
  cases: z.record(z.string(), CaseSchema).default({}),
  groups: z.record(z.string(), GroupSchema).default({}),
  models: z.record(z.string(), ModelConfigSchema).default({}),
  modelRoutes: ModelRoutesSchema.optional(),
  inputProfiles: z.record(InputNameSchema, InputProfileSchema).optional(),
  defaultModel: z.string().optional(),
  maxGroups: z.number().int().positive().default(2),
  maxCases: z.number().int().positive().default(4),
  timeouts: z.record(z.string(), z.number().positive()).default({}),
  execution: ExecutionConfigSchema,
  repair: RepairPolicySchema.default({ enabled: false, maxAttempts: 0, allowSideEffects: false }),
}).strict();

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type ScriptRef = z.infer<typeof ScriptRefSchema>;
export type FrameTarget = z.infer<typeof FrameTargetSchema>;
export type ElementTarget = z.infer<typeof ElementTargetSchema>;
export type Target = z.infer<typeof TargetSchema>;
export type Assertion = z.infer<typeof AssertionSchema>;
export type RunBindings = z.infer<typeof RunBindingsSchema>;
export type CaseDefinition = z.infer<typeof CaseSchema>;
export type GroupDefinition = z.infer<typeof GroupSchema>;
export type RepairPolicy = z.infer<typeof RepairPolicySchema>;
export type ModelConfig = z.infer<typeof ModelConfigSchema>;
export type ProjectDefinition = z.infer<typeof ProjectSchema>;
