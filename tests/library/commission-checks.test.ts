import { describe, expect, it } from 'vitest';
import type { AcceptanceCriterion } from '../../src/library/acceptance-criteria.js';
import { optionalChecksProblem, withCommissionChecks } from '../../src/library/commission-checks.js';

const authored: AcceptanceCriterion[] = [{ id: 'tested', claim: 'tests pass', check: { script: 'test' } }];
const checksAdded = (goal: Parameters<typeof withCommissionChecks>[1], criteria = authored) =>
  withCommissionChecks(criteria, goal).slice(criteria.length).map((criterion) => criterion.check);

describe('withCommissionChecks', () => {
  it('adds what the author left out, and not what the author cited', () => {
    const declaredScripts = { test: 'npm-script:test', smoke: 'checks/smoke.mjs' };
    expect(checksAdded({ declaredScripts })).toEqual([{ script: 'smoke' }]);
  });

  it('binds a declared capture, but not the script that serves it', () => {
    expect(
      checksAdded({
        declaredScripts: { serve: 'npm-script:serve' },
        declaredCaptures: {
          health: { kind: 'drive-endpoint', startScript: 'serve', port: 4000, method: 'GET', path: '/', outputPath: 'out/health' },
        },
      }),
    ).toEqual([{ capture: 'health' }]);
  });

  it('leaves optional checks and an unauthored round alone', () => {
    const declaredScripts = { smoke: 'checks/smoke.mjs' };
    expect(checksAdded({ declaredScripts, optionalChecks: ['smoke'] })).toEqual([]);
    expect(withCommissionChecks([], { declaredScripts })).toEqual([]);
  });

  it('keeps its own id when the author has already used that id for something else', () => {
    const squatter: AcceptanceCriterion = { id: 'declared-script:smoke', claim: 'a file', check: { file: 'README.md' } };
    const ids = withCommissionChecks([squatter], { declaredScripts: { smoke: 'checks/smoke.mjs' } }).map((c) => c.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('optionalChecksProblem', () => {
  it('refuses a name the commission does not declare', () => {
    const declared = { declaredScripts: { smoke: 'checks/smoke.mjs' } };
    expect(optionalChecksProblem(['smoke'], declared)).toBeNull();
    expect(optionalChecksProblem(['smokes'], declared)).toContain('"smokes"');
    expect(optionalChecksProblem('smoke', declared)).toContain('must be a list');
  });
});
