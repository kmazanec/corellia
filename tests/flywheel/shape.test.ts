import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import honestPartial from '../../commissions/example-honest-partial.js';
import wordCount from '../../commissions/example-word-count.js';
import liveTail from '../../commissions/observability-live-tail.js';
import type { Goal } from '../../src/contract/goal.js';
import { readPatternKey } from '../../src/flywheel/pattern-key.js';
import { specShape } from '../../src/flywheel/shape.js';

const PROSE_AND_LIST = { description: 'What to build', constraints: ['Done when: it works'] };

function goal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 'g1',
    type: 'deliver-intent',
    parentId: null,
    title: 'Add user auth',
    spec: PROSE_AND_LIST,
    intent: 'production',
    scope: ['src/auth/', 'tests/auth/'],
    budget: { attempts: 5, tokens: 1000, toolCalls: 50, wallClockMs: 60_000 },
    memories: [],
    ...overrides,
  };
}

const fixture = (path: string) => readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');

describe('specShape: one job, described by different people', () => {
  const base = specShape(goal());

  it.each<[string, Partial<Goal>]>([
    ['another title', { title: 'Let people sign in with a password' }],
    ['another spec text', { spec: { description: 'Sign-in, please', constraints: ['a', 'b', 'c'] } }],
    ['other names for the spec fields', { spec: { goal: 'Sign-in', acceptance: ['works'] } }],
    ['another directory', { scope: ['src/billing/', 'tests/billing/'] }],
    ['tests left unsaid', { scope: ['src/auth/'] }],
    ['a manifest listed too', { scope: ['src/auth/', 'tests/auth/', 'package.json'] }],
    ['a path without its slash', { scope: ['src/auth'] }],
    ['a glob', { scope: ['./src/auth/**'] }],
  ])('does not change with %s', (_, overrides) => {
    expect(specShape(goal(overrides))).toBe(base);
  });

  it('reads a spec that is only prose the same with and without a field name', () => {
    expect(specShape(goal({ spec: 'Add sign-in' }))).toBe(specShape(goal({ spec: { description: 'Add sign-in' } })));
  });
});

describe('specShape: different jobs', () => {
  const production = 'deliver-intent:production';

  it.each<[string, Goal, { emptyRepo?: boolean }, string]>([
    ['a feature in one area', goal({ scope: (JSON.parse(fixture('scope-escape/scope.json')) as { scope: string[] }).scope }), {}, `${production}:area-code:list+text`],
    ['a change to one file', goal({ scope: ['src/tax/engine.ts'] }), {}, `${production}:file-code:list+text`],
    ['a change across the source tree', goal({ scope: ['src/', 'tests/'] }), {}, `${production}:wide-code:list+text`],
    ['work anywhere in the repo', goal({ scope: [] }), {}, `${production}:whole-repo:list+text`],
    ['a whole new project', goal({ scope: [] }), { emptyRepo: true }, `${production}:new-project:whole-repo:list+text`],
    ['a user interface', goal({ scope: ['src/components/button.tsx'] }), {}, `${production}:file-ui:list+text`],
    ['an interface and what serves it', goal({ scope: ['src/', 'public/'] }), {}, `${production}:wide-code+ui:list+text`],
    ['a data migration', goal({ scope: ['db/migrations/'] }), {}, `${production}:area-schema:list+text`],
    ['documentation only', goal({ scope: ['docs/'] }), {}, `${production}:docs:list+text`],
    ['tests only', goal({ scope: ['tests/auth.test.ts'] }), {}, `${production}:tests:list+text`],
    ['a throwaway spike', goal({ intent: 'spike' }), {}, 'deliver-intent:spike:area-code:list+text'],
    ['work on the factory itself', goal({ type: 'improve-factory' }), {}, 'improve-factory:production:area-code:list+text'],
    ['a map of a repo', goal({ type: 'map-repo', scope: [], spec: {} }), {}, 'map-repo:production:whole-repo:empty'],
    ['a dive into one region', goal({ type: 'deep-dive-region', spec: { region: 'src/auth' } }), {}, 'deep-dive-region:production:area-code:text'],
  ])('%s', (_, subject, target, shape) => {
    expect(specShape(subject, target)).toBe(shape);
    expect(readPatternKey(`${shape} => implement`)?.goalShape).toBe(shape);
  });

  it('gives every one of those jobs a shape of its own', () => {
    const jobs: [Partial<Goal>, { emptyRepo?: boolean }?][] = [
      [{ scope: ['src/billing/'] }],
      [{ scope: ['src/tax/engine.ts'] }],
      [{ scope: ['src/', 'tests/'] }],
      [{ scope: [] }],
      [{ scope: [] }, { emptyRepo: true }],
      [{ scope: ['src/components/button.tsx'] }],
      [{ scope: ['src/', 'public/'] }],
      [{ scope: ['db/migrations/'] }],
      [{ scope: ['docs/'] }],
      [{ scope: ['tests/auth.test.ts'] }],
      [{ intent: 'spike' }],
      [{ type: 'improve-factory' }],
    ];
    expect(new Set(jobs.map(([overrides, target]) => specShape(goal(overrides), target))).size).toBe(jobs.length);
  });

  it('tells the commissions in this repo apart by what they touch', () => {
    const shapeOf = ({ commission }: typeof wordCount) => specShape(goal({ spec: commission.spec, scope: commission.scope }));
    // Two small command-line tools, each in a directory of its own.
    expect(shapeOf(wordCount)).toBe(shapeOf(honestPartial));
    // A change across the event log, its scripts and its docs.
    expect(shapeOf(liveTail)).toBe(`${production}:wide-code+docs:list+text`);
  });

  it('tells a spec with structure from one without', () => {
    const specs = [null, {}, [], 42, 'prose', { description: 'prose' }, { files: [] }, { ...PROSE_AND_LIST, owner: { team: 'x' } }];
    const shapes = specs.map((spec) => specShape(goal({ spec })));
    expect(shapes.filter((shape) => readPatternKey(`${shape} => implement`) === null)).toEqual([]);
    expect(shapes.map((shape) => shape.split(':').at(-1))).toEqual([
      'bare-nothing', 'empty', 'bare-list', 'bare-value', 'text', 'text', 'list', 'fields+list+text',
    ]);
  });
});
