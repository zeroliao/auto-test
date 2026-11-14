import { InputNameSchema, type CaseDefinition, type InputDefinition, type InputType, type Json, type ManagedVariables, type ScriptRef, type Step } from './definitions.js';

export function ensureDescriptionInputs(description: string, inputs: Record<string, InputDefinition> = {}): Record<string, InputDefinition> {
  const next = { ...inputs };
  for (const match of description.matchAll(/\$\{\s*inputs\.([A-Za-z_]\w*)\s*\}/g)) {
    const name = match[1]!;
    if (InputNameSchema.safeParse(name).success && !Object.hasOwn(next, name)) next[name] = { type: 'string', default: '' };
  }
  return next;
}

export function valueMatchesInput(value: Json, field: { type: InputType; items?: InputType }): boolean {
  if (field.type === 'array') return Array.isArray(value) && (!field.items || value.every(item => valueMatchesInput(item, { type: field.items! })));
  if (field.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  return typeof value === field.type;
}

export function variableMatchesInput(variable: ManagedVariables[string], field: InputDefinition): boolean {
  return variable.type === field.type && Boolean(variable.secret) === Boolean(field.secret)
    && (variable.secret || valueMatchesInput(variable.value, field));
}

export function inputDefaultIssues(definition: CaseDefinition, variables: ManagedVariables): string[] {
  const issues: string[] = [];
  for (const [name, field] of Object.entries(definition.inputs ?? {})) {
    if (field.default !== undefined && !valueMatchesInput(field.default, field)) issues.push(`参数 ${name} 的默认值需要 ${field.type}${field.items ? `<${field.items}>` : ''}`);
    if (field.defaultVariable) {
      const variable = Object.hasOwn(variables, field.defaultVariable) ? variables[field.defaultVariable] : undefined;
      if (!variable) issues.push(`参数 ${name} 引用的变量 ${field.defaultVariable} 不存在`);
      else if (!variableMatchesInput(variable, field)) issues.push(`参数 ${name} 与变量 ${field.defaultVariable} 的类型不匹配`);
    }
  }
  return issues;
}

export function caseInputIssues(definition: CaseDefinition, variables: ManagedVariables, inherited: Iterable<string> = []): string[] {
  const issues = new Set(inputDefaultIssues(definition, variables));
  const fields = definition.inputs ?? {};
  function check(reference: string, path: string, locals: Set<string>, allowSecret: boolean) {
    const parts = reference.split('.');
    const explicitlyInput = parts[0] === 'inputs';
    if (!explicitlyInput && locals.has(parts[0]!)) return;
    const name = (explicitlyInput ? parts[1] : parts[0]) ?? '';
    if (!Object.hasOwn(fields, name)) issues.add(`${path} 引用了未声明的参数 ${reference}`);
    else if (fields[name]?.secret && !allowSecret) issues.add(`${path} 的敏感参数 ${name} 需要使用 valueRef 或传给子用例的敏感参数`);
  }

  function scan(value: unknown, path: string, locals: Set<string>, modelText = false, childArgs = false) {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/\$\{([^}]+)\}/g)) check(match[1]!.trim(), path, locals, modelText || (childArgs && match[0] === value));
      if (modelText) for (const match of value.matchAll(/(?<![\w.])inputs\.[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g)) check(match[0], path, locals, true);
    } else if (Array.isArray(value)) value.forEach((item, index) => scan(item, `${path}[${index + 1}]`, locals, modelText, childArgs));
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
      if (key === 'valueRef' && typeof item === 'string' && !item.includes('$' + '{')) check(item, `${path}.${key}`, locals, true);
      else scan(item, `${path}.${key}`, locals, modelText, childArgs);
    }
  }

  function scripts(items: ScriptRef[], path: string, locals: Set<string>) {
    items.forEach((script, index) => {
      scan(script.args, `${path}[${index + 1}]`, locals);
      if (script.saveAs) locals.add(script.saveAs);
    });
  }

  function steps(items: Step[], path: string, locals: Set<string>) {
    items.forEach((step, index) => {
      const at = `${path}[${index + 1}]`;
      if (step.type === 'foreach') {
        scan(step.items, `${at}.items`, locals);
        steps(step.steps, `${at}.steps`, new Set([...locals, step.as]));
      } else if (step.type === 'script') scripts([step], at, locals);
      else if (step.type === 'ai') scan(step.instruction, at, locals, true);
      else if (step.type === 'case') scan(step.args, at, locals, false, true);
      else scan(step, at, locals);
    });
  }

  const locals = new Set(inherited);
  scripts(definition.beforeEach, '前置脚本', locals);
  if (definition.mode === 'natural') {
    scan(definition.description, '操作描述', locals, true);
  } else steps(definition.steps, '执行步骤', locals);
  scripts(definition.cleanup, '清理脚本', locals);
  return [...issues];
}
