/** A merge wakes exactly the knowledge it puts out of date. */

import { describe, expect, it } from 'vitest';

import type { KnowledgeArtifact, KnowledgeCategory } from '../../src/contract/knowledge.js';
import { driftedCategories } from '../../src/triage/knowledge-drift.js';

const built = (category: KnowledgeCategory, ...paths: string[]): Pick<KnowledgeArtifact, 'category' | 'pointers'> => ({
  category,
  pointers: paths.map((path) => ({ path, note: 'n' })),
});
const edited = (...paths: string[]) => paths.map((path) => ({ path, moved: false }));

describe('driftedCategories', () => {
  const everything = [
    built('architecture', 'src/main.ts'),
    built('stack', 'package.json'),
    built('conventions', 'src/users/users.service.ts'),
    built('test-scaffold', 'tests/setup.ts'),
    built('deps', 'package-lock.json'),
  ];

  it('is empty when nothing mapped was touched', () => {
    expect(driftedCategories(everything, edited('README.md', 'src/other.ts', 'docs/package.json.md'))).toEqual([]);
  });

  it('fires on a path an artifact points at, a file or a directory above it', () => {
    expect(driftedCategories(everything, edited('src/users/users.service.ts'))).toEqual(['conventions']);
    expect(driftedCategories([built('design-system', 'src/ui/')], edited('src/ui/button.tsx'))).toEqual(['design-system']);
    expect(driftedCategories([built('design-system', 'src/ui')], edited('src/uikit/button.tsx'))).toEqual([]);
  });

  it('fires on a file whose kind decides a category', () => {
    expect(driftedCategories(everything, edited('packages/api/package.json'))).toEqual(['stack', 'test-scaffold', 'deps']);
    expect(driftedCategories(everything, edited('eslint.config.js'))).toEqual(['conventions']);
  });

  it('re-maps the architecture when source files move, not when one is edited', () => {
    expect(driftedCategories(everything, [{ path: 'src/new.ts', moved: true }])).toEqual(['architecture']);
    expect(driftedCategories(everything, [{ path: 'docs/new.md', moved: true }])).toEqual([]);
  });

  it('never proposes knowledge that was not built', () => {
    expect(driftedCategories([], edited('package.json'))).toEqual([]);
    expect(driftedCategories([built('stack')], edited('package.json', 'eslint.config.js'))).toEqual(['stack']);
  });
});
