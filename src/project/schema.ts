import { parseDocument } from 'yaml';
import { ProjectSchema, walkSteps, type ProjectDefinition } from '../domain/definitions.js';

export function parseProjectYaml(source: string): ProjectDefinition {
  return ProjectSchema.parse(parseProjectYamlValue(source));
}

export function parseProjectYamlValue(source: string): unknown {
  const document = parseDocument(source, { uniqueKeys: true, prettyErrors: true });
  if (document.errors.length) throw new Error(`Invalid project YAML: ${document.errors.map((item) => item.message).join('; ')}`);
  return document.toJS();
}

export function parseEntityYaml<T>(source: string, schema: { parse(value: unknown): T }): T {
  return schema.parse(parseProjectYamlValue(source));
}

export function validateProject(value: unknown): ProjectDefinition {
  return ProjectSchema.parse(value);
}

export function validateProjectReferences(project: ProjectDefinition): void {
  const caseIds = new Set<string>();
  const groupIds = new Set<string>();
  const caseKeys: Array<[string, string]> = [];
  const groupKeys: Array<[string, string]> = [];
  for (const [key, definition] of Object.entries(project.cases)) {
    if (caseIds.has(definition.id)) throw new Error(`Duplicate case ID: ${definition.id}`);
    caseIds.add(definition.id);
    caseKeys.push([key, definition.id]);
  }
  for (const [key, group] of Object.entries(project.groups)) {
    if (groupIds.has(group.id)) throw new Error(`Duplicate group ID: ${group.id}`);
    groupIds.add(group.id);
    groupKeys.push([key, group.id]);
    for (const caseId of group.cases) if (!caseIds.has(caseId)) throw new Error(`Group '${group.id}' references missing case '${caseId}'`);
  }
  for (const [key, id] of caseKeys) if (key !== id) throw new Error(`Case key '${key}' must match ID '${id}'`);
  for (const [key, id] of groupKeys) if (key !== id) throw new Error(`Group key '${key}' must match ID '${id}'`);
  const visited = new Set<string>();
  function visit(id: string, ancestors: string[]) {
    if (ancestors.includes(id)) throw new Error(`Circular case reference: ${[...ancestors, id].join(' → ')}`);
    if (visited.has(id)) return;
    const definition = project.cases[id];
    if (definition?.mode === 'steps') {
      for (const step of walkSteps(definition.steps)) {
        if (step.type !== 'case') continue;
        if (!Object.hasOwn(project.cases, step.ref) || !project.cases[step.ref]?.enabled) throw new Error(`Case '${id}' references unavailable case '${step.ref}'`);
        visit(step.ref, [...ancestors, id]);
      }
    }
    visited.add(id);
  }
  for (const id of caseIds) visit(id, []);
  if (project.defaultModel && !Object.hasOwn(project.models, project.defaultModel)) {
    throw new Error(`Default model '${project.defaultModel}' does not exist`);
  }
  for (const [capability, modelId] of Object.entries(project.modelRoutes ?? {})) {
    if (!Object.hasOwn(project.models, modelId)) {
      throw new Error(`${capability} model route references missing model '${modelId}'`);
    }
  }
}
