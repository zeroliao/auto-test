import { valueMatchesInput, variableMatchesInput } from '../domain/input-contract.js';
import { readFile } from 'node:fs/promises';
import { InputValuesSchema, walkSteps, type CaseDefinition, type Json, type ManagedVariables, type ProjectDefinition, type RunBindings } from '../domain/definitions.js';
import { resolveProjectPath, isSecretPath } from './paths.js';
import { relative } from 'node:path';

export class InputBindingError extends Error {}

export function caseClosure(project: ProjectDefinition, ids: readonly string[]): Record<string, CaseDefinition> {
  const cases = new Map<string, CaseDefinition>();
  function visit(id: string) {
    if (cases.has(id)) return;
    const definition = Object.hasOwn(project.cases, id) ? project.cases[id] : undefined;
    if (!definition) throw new Error(`Unknown case '${id}'`);
    cases.set(id, definition);
    if (definition.mode === 'steps') for (const step of walkSteps(definition.steps)) if (step.type === 'case') visit(step.ref);
  }
  ids.forEach(visit);
  return Object.fromEntries(cases);
}

export interface InputProfile {
  values: Record<string, Json>;
  secrets: Record<string, string>;
  variables?: ManagedVariables;
  variableSecrets?: Record<string, string>;
}

export async function loadInputProfile(project: ProjectDefinition, profile: string | undefined, secret: (binding: { env: string } | { local: string }) => Promise<string | undefined>): Promise<InputProfile> {
  const definition = profile && Object.hasOwn(project.inputProfiles ?? {}, profile) ? project.inputProfiles?.[profile] : undefined;
  if (profile && !definition) throw new InputBindingError(`未知参数集 ${profile}`);
  let fileValues: Record<string, Json> = {};
  if (definition?.file) {
    try {
      const path = await resolveProjectPath(project.root, definition.file);
      if (isSecretPath(relative(project.root, path))) throw new Error();
      fileValues = InputValuesSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    } catch {
      throw new InputBindingError(`参数集 ${profile} 的数据文件无法读取，需提供项目内的 JSON 对象。`);
    }
  }
  const secrets = await Promise.all(Object.entries(definition?.secrets ?? {}).map(async ([name, binding]) => [name, await secret(binding)] as const));
  return { values: { ...fileValues, ...definition?.values }, secrets: Object.fromEntries(secrets.filter((entry): entry is readonly [string, string] => !!entry[1])) };
}

export interface BoundInputs { values: Record<string, Json>; secrets: Record<string, string> }

export function bindInputs(definition: CaseDefinition, profile: InputProfile, overrides: Record<string, Json> = {}, requiredSecrets: readonly string[] = [], variableOverrides: Record<string, string> = {}): BoundInputs {
  const fields: NonNullable<CaseDefinition['inputs']> = { ...Object.fromEntries(requiredSecrets.map(name => [name, { type: 'string' as const, required: true, secret: true }])), ...definition.inputs };
  const values: Record<string, Json> = {};
  const secrets: Record<string, string> = {};
  const issues = [...new Set([...Object.keys(overrides), ...Object.keys(variableOverrides)])].filter(name => !Object.hasOwn(fields, name)).map(name => `${name} 未声明`);
  for (const [name, field] of Object.entries(fields)) {
    const sensitive = field.secret || requiredSecrets.includes(name);
    if (Object.hasOwn(overrides, name) && Object.hasOwn(variableOverrides, name)) {
      issues.push(`${name} 同时指定了手动值和管理变量`);
      continue;
    }
    const variableName = variableOverrides[name] ?? (!Object.hasOwn(overrides, name)
      && !Object.hasOwn(profile.values, name) && !Object.hasOwn(profile.secrets, name) ? field.defaultVariable : undefined);
    if (variableName !== undefined) {
      const variable = Object.hasOwn(profile.variables ?? {}, variableName) ? profile.variables?.[variableName] : undefined;
      if (!variable) issues.push(`${name} 引用的变量 ${variableName} 不存在`);
      else if (!variableMatchesInput(variable, { ...field, secret: sensitive })) issues.push(`${name} 与变量 ${variableName} 的类型不匹配`);
      else if (variable.secret) {
        const value = profile.variableSecrets?.[variableName];
        if (value === undefined) issues.push(`${name} 引用的变量 ${variableName} 缺少密钥绑定`);
        else secrets[`inputs.${name}`] = value;
      } else values[name] = variable.value;
      continue;
    }
    if (sensitive) {
      if (Object.hasOwn(overrides, name) || Object.hasOwn(profile.values, name)) issues.push(`${name} 请使用密钥绑定`);
      const value = Object.hasOwn(profile.secrets, name) ? profile.secrets[name] : undefined;
      if (value !== undefined) secrets[`inputs.${name}`] = value;
      else if (field.required || requiredSecrets.includes(name)) issues.push(`${name} 缺少密钥绑定`);
      continue;
    }
    if (Object.hasOwn(profile.secrets, name)) { issues.push(`${name} 必须声明为敏感参数`); continue; }
    const value = Object.hasOwn(overrides, name) ? overrides[name] : Object.hasOwn(profile.values, name) ? profile.values[name] : field.default;
    if (value === undefined) {
      if (field.required) issues.push(`${name} 为必填参数`);
    } else if (!valueMatchesInput(value, field)) {
      issues.push(`${name} 需要 ${field.type}${field.items ? `<${field.items}>` : ''}`);
    } else values[name] = value;
  }
  if (issues.length) throw new InputBindingError(`用例 ${definition.id} 的输入有误：${issues.join('、')}`);
  return { values, secrets };
}

export function bindRunInputs(definition: CaseDefinition, profile: InputProfile, request: RunBindings, requiredSecrets?: readonly string[], row: Record<string, Json> = {}, rowVariables: Record<string, string> = {}): BoundInputs {
  const variables = Object.fromEntries(Object.entries(caseVariableOverrides(request, definition.id) ?? {}).filter(([name]) => !Object.hasOwn(row, name)));
  const literalOverrides = Object.fromEntries(Object.entries(caseOverrides(request, definition.id) ?? {}).filter(([name]) => !Object.hasOwn(rowVariables, name)));
  return bindInputs(definition, profile, { ...literalOverrides, ...row }, requiredSecrets, { ...variables, ...rowVariables });
}

export function caseOverrides(bindings: RunBindings, caseId: string): Record<string, Json> | undefined {
  return Object.hasOwn(bindings.inputs ?? {}, caseId) ? bindings.inputs?.[caseId] : undefined;
}

export function caseVariableOverrides(bindings: RunBindings, caseId: string): Record<string, string> | undefined {
  return Object.hasOwn(bindings.inputVariables ?? {}, caseId) ? bindings.inputVariables?.[caseId] : undefined;
}
