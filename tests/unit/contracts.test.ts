import { describe, expect, it } from 'vitest';
import { CaseSchema, GroupSchema, ProjectSchema } from '../../src/domain/definitions.js';
import { caseInputIssues, ensureDescriptionInputs } from '../../src/domain/input-contract.js';

describe('definition contracts', () => {
  it('defaults a group to serial shared execution and rejects impossible concurrency', () => {
    const group = GroupSchema.parse({ id: 'g', name: '组', cases: ['c'] });
    expect([group.execution, group.concurrency, group.session]).toEqual(['serial', 1, 'shared']);
    expect(() => GroupSchema.parse({ ...group, concurrency: 0 })).toThrow();
  });

  it('adds missing string parameters referenced by a natural-language description', () => {
    expect(ensureDescriptionInputs('Add ${inputs.customer} then ${ inputs.count } and ${inputs.customer}', { existing: { type: 'number' } })).toEqual({
      existing: { type: 'number' },
      customer: { type: 'string', default: '' },
      count: { type: 'string', default: '' },
    });
  });

  it('does not treat legacy expected-result references as execution inputs', () => {
    const legacy = CaseSchema.parse({ id: 'c', name: 'Case', mode: 'natural', description: 'Do it', expected: '${inputs.oldResult}' });
    expect(caseInputIssues(legacy, {})).toEqual([]);
  });

  it('defaults optional case behavior and rejects mixed natural and step content', () => {
    const natural = CaseSchema.parse({ id: 'c', name: 'Case', mode: 'natural', description: 'Do it' });
    expect([natural.enabled, natural.beforeEach, natural.cleanup, natural.allowReplaySideEffects]).toEqual([true, [], [], false]);
    expect(() => CaseSchema.parse({ ...natural, steps: [] })).toThrow();
  });

  it('rejects unknown fields and validates project collections', () => {
    expect(() => GroupSchema.parse({ id: 'g', name: 'Group', cases: [], extra: true })).toThrow();
    const project = ProjectSchema.parse({ root: '.', baseURL: 'http://127.0.0.1:3000' });
    expect([project.maxGroups, project.maxCases]).toEqual([2, 4]);
  });

  it('defaults model retry attempts to ten and preserves explicit settings', () => {
    const defaults = ProjectSchema.parse({ root: '.', baseURL: 'http://127.0.0.1:3000' });
    const explicit = ProjectSchema.parse({ root: '.', baseURL: 'http://127.0.0.1:3000', execution: { model: { retryAttempts: 4 } } });
    expect(defaults.execution.model.retryAttempts).toBe(10);
    expect(explicit.execution.model.retryAttempts).toBe(4);
  });

  it('accepts mixed script, ai and assertion steps without allowing natural fields', () => {
    const definition = { id: 'c', name: 'Case', mode: 'steps', steps: [
      { type: 'script', ref: 'scripts/fixed/login.ts' },
      { type: 'ai', instruction: 'Open customers' },
      { type: 'assert', kind: 'text', text: 'Customers', state: 'visible' },
      { type: 'assert', kind: 'url', matches: '/customers' },
    ] };
    expect(CaseSchema.parse(definition).mode).toBe('steps');
    expect(() => CaseSchema.parse({ ...definition, description: 'Natural text' })).toThrow();
  });
});
