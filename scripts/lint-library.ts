/**
 * Strict library lint gate — runs lintLibrary with default options (checkSkills
 * enabled) against starterTypes(), and checks that GOAL-TYPES.md describes those
 * types as they are. Exits non-zero on any violation so the
 * "npm test" chain (npm run lint && vitest run) enforces skill-file coverage as
 * a real gate, not just a unit assertion.
 *
 * Run via:  npm run lint
 * Chained:  npm test  (= npm run lint && vitest run)
 */

import { readFileSync } from 'node:fs';

import { lintLibrary } from '../src/library/constitution.js';
import { checkGoalTypeDoc } from '../src/library/goal-type-doc.js';
import { starterTypes } from '../src/library/starter-types.js';

const types = starterTypes();
const goalTypes = readFileSync(new URL('../GOAL-TYPES.md', import.meta.url), 'utf-8');
const violations = [...lintLibrary(types), ...checkGoalTypeDoc(goalTypes, types)];

if (violations.length === 0) {
  console.log('library lint: ok');
  process.exit(0);
} else {
  console.error('library lint: FAILED');
  for (const v of violations) {
    console.error(`  • ${v}`);
  }
  process.exit(1);
}
