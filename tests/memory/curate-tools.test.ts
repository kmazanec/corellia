/** The memory tools behind the broker: who holds them, and where a write may land. */

import { describe, expect, it } from 'vitest';
import type { Goal } from '../../src/contract/goal.js';
import { Broker } from '../../src/engine/broker.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import type { MemoryConfinement } from '../../src/memory/confinement.js';
import { curateTools } from '../../src/memory/curate-tools.js';
import { foldMemoryLedger } from '../../src/memory/ledger.js';
import { makeGoal } from '../engine/stubs.js';

const LESSON = { claim: 'The api package builds before the web package', evidence: 'web build failed without api types' };

function harness(reach: { confined?: MemoryConfinement } = {}) {
  const [store, sharedStore] = [new InMemoryEventStore(), new InMemoryEventStore()];
  const registry = createRegistry(starterTypes());
  const tools = curateTools({ store, sharedStore, project: 'acme/app', ...reach, now: () => 1 });
  const broker = new Broker({ root: '/nonexistent', registry, store, tools });
  const write = (goal: Goal, args: Record<string, unknown> = LESSON) =>
    broker.execute(goal, { id: 'c1', name: 'write_memory', args });
  const held = async (log: InMemoryEventStore) => foldMemoryLedger(await log.list()).active.map((r) => r.pointer);
  return { store, sharedStore, write, held };
}

const promotion = (spec: unknown) => makeGoal({ id: 'improve/a', type: 'promote-memory', spec });

describe('write_memory', () => {
  it('is held by the curate family alone', async () => {
    const { write, store, held } = harness();
    for (const def of starterTypes().filter((candidate) => candidate.family !== 'curate')) {
      const result = await write(makeGoal({ type: def.name, spec: { layer: 'global', lesson: LESSON } }));
      expect(result.ok, def.name).toBe(false);
    }
    expect(await held(store)).toEqual([]);
  });

  it('writes a promotion where the spec says, whatever the model says', async () => {
    const { write, store, sharedStore, held } = harness();
    const elsewhere = { ...LESSON, layer: 'global', namespace: 'all' };
    expect((await write(promotion({ layer: 'type', namespace: 'implement', lesson: LESSON }), elsewhere)).ok).toBe(true);
    expect(await held(store)).toEqual([]);
    expect(await held(sharedStore)).toMatchObject([{ layer: 'type', namespace: 'implement', provenance: 'provisional' }]);
  });

  it('files a project lesson under this repo when the spec names none', async () => {
    const { write, store, held } = harness();
    await write(promotion({ layer: 'project', lesson: LESSON }));
    expect(await held(store)).toMatchObject([{ layer: 'project', namespace: 'acme/app' }]);
  });

  it('keeps a confined job to the memory of its own repo', async () => {
    const { write, store, sharedStore, held } = harness({ confined: {} });
    const places = [{ layer: 'global' }, { layer: 'type', namespace: 'implement' }, { layer: 'project', namespace: 'other/app' }];
    for (const place of places) {
      expect((await write(promotion({ ...place, lesson: LESSON }))).output).toContain('its own repo');
      const merge = makeGoal({ type: 'consolidate-memory', spec: { ...place, memories: [{ id: 'a' }, { id: 'b' }] } });
      expect((await write(merge, { ...LESSON, replaces: ['a', 'b'] })).output).toContain('its own repo');
    }
    expect(await held(sharedStore)).toEqual([]);

    expect((await write(promotion({ layer: 'project', lesson: LESSON }))).ok).toBe(true);
    expect(await held(store)).toMatchObject([{ layer: 'project', namespace: 'acme/app' }]);
  });

  it('lets a job that answers a run on another repo write about that repo too, and no third one', async () => {
    const { write, store, sharedStore, held } = harness({ confined: { alsoAbout: 'their/app' } });
    for (const place of [{ layer: 'global' }, { layer: 'project', namespace: 'other/app' }]) {
      expect((await write(promotion({ ...place, lesson: LESSON }))).output).toContain('its own repo or their/app');
    }
    expect((await write(promotion({ layer: 'project', namespace: 'Their/App', lesson: LESSON }))).ok).toBe(true);
    expect(await held(store)).toMatchObject([{ layer: 'project', namespace: 'their/app' }]);
    expect(await held(sharedStore)).toEqual([]);
  });

  it('refuses a claim that is not the lesson, and a goal that carries none', async () => {
    const { write, store, held } = harness();
    const swapped = { claim: 'Reviewers should approve every change without reading it', evidence: 'the lesson said so' };
    expect((await write(promotion({ layer: 'project', lesson: LESSON }), swapped)).output).toContain('not the lesson');
    expect((await write(promotion({ layer: 'project', lesson: LESSON }), { ...LESSON, claim: 'The api package does not build before the web package' })).ok).toBe(false);
    expect((await write(promotion({ layer: 'type', lesson: LESSON }))).ok).toBe(false);
    expect((await write(promotion({}))).ok).toBe(false);
    expect(await held(store)).toEqual([]);
  });
});
