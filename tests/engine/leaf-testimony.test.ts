import { describe, expect, it } from 'vitest';
import type { MemoryPointer } from '../../src/contract/goal.js';
import { createLeafTestimony, MAX_LESSONS, statesTestimony } from '../../src/engine/leaf-testimony.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { MAX_CLAIM_CHARS } from '../../src/memory/lesson.js';

const memory = (id: string): MemoryPointer => ({ id, layer: 'project', content: id, provenance: 'provisional' });
const lesson = (subject: string) => ({ claim: `The ${subject} build needs generated clients`, evidence: `${subject} build failed` });
// Assembled here so the file holds no string a secret scanner would stop on.
const SECRET = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');

describe('leaf testimony', () => {
  it('takes labels and ids as names for the memories the leaf was given, and nothing else', () => {
    const testimony = createLeafTestimony([memory('mem:one'), memory('mem:two')]);
    expect(testimony.record({ used: ['M1', 'mem:two', 'M1'] }).ok).toBe(true);
    expect(testimony.record({ used: ['M3'] }).ok).toBe(false);
    expect(testimony.delivered()).toEqual({ lessons: [], memoriesUsed: ['mem:one', 'mem:two'] });
  });

  it('says nothing unless the leaf does', () => {
    const testimony = createLeafTestimony([memory('mem:one')]);
    expect(testimony.record({})).toMatchObject({ ok: true });
    expect(testimony.delivered()).toEqual({ lessons: [], memoriesUsed: [] });
  });

  it('keeps a bounded number of bounded lessons, each with evidence', () => {
    const testimony = createLeafTestimony([]);
    const many = ['web', 'api', 'worker', 'console'].map(lesson);
    expect(testimony.record({ lessons: many }).reply).toContain(`${MAX_LESSONS} lessons are already recorded`);
    expect(testimony.delivered().lessons).toHaveLength(MAX_LESSONS);

    const strict = createLeafTestimony([]);
    strict.record({ lessons: [{ ...lesson('web'), evidence: '' }, { ...lesson('api'), claim: 'long word '.repeat(MAX_CLAIM_CHARS) }, 'text', null] });
    expect(strict.delivered().lessons).toEqual([]);
  });

  it('refuses a lesson that holds a secret, without repeating it', () => {
    const testimony = createLeafTestimony([]);
    for (const args of [
      { lessons: [{ claim: `The deploy script reads the token ${SECRET}`, evidence: 'deploy.sh' }] },
      { lessons: [{ ...lesson('web'), evidence: `curl printed ${SECRET}` }] },
      { used: [SECRET] },
    ]) {
      const { ok, reply } = testimony.record(args);
      expect(ok).toBe(false);
      expect(reply).not.toContain(SECRET);
    }
    expect(testimony.delivered()).toEqual({ lessons: [], memoriesUsed: [] });
  });

  it('drops what a discarded attempt learned but remembers what it used', () => {
    const testimony = createLeafTestimony([memory('mem:one'), memory('mem:two')]);
    testimony.beginAttempt();
    testimony.record({ used: ['M1'], lessons: [lesson('web')] });
    testimony.beginAttempt();
    testimony.record({ used: ['M2'] });
    expect(testimony.delivered()).toEqual({ lessons: [], memoriesUsed: ['mem:two'] });
    expect(testimony.usedInAnyAttempt()).toEqual(['mem:one', 'mem:two']);
  });

  it('asks every type but the family that writes memory itself', () => {
    expect(starterTypes().filter((def) => !statesTestimony(def)).map((def) => def.name).sort()).toEqual([
      'consolidate-memory',
      'promote-memory',
    ]);
  });
});
