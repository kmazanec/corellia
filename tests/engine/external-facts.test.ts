/**
 * Facts on record: re-checked against their source when they are old, looked up
 * when a split needs one that is missing, and handed to the goals that rely on
 * them.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ChildPlan } from '../../src/contract/decision.js';
import type { ExternalFact } from '../../src/contract/external-fact.js';
import type { ExternalNeeds } from '../../src/contract/external-needs.js';
import { openExternalWorld } from '../../src/engine/external/world.js';
import { validateSplit } from '../../src/engine/split-validation.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { stubWeb } from '../helpers/stub-web.js';
import { makeGoal } from './stubs.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const SOURCE = 'https://www.example.gov/tax';
const PASSAGE = 'The standard deduction is $15,750 for single filers.';
const DECLARED = { id: 'deduction', question: 'What is the 2025 standard deduction for a single filer?' };

function fact(readAt: number, overrides: Partial<ExternalFact> = {}): ExternalFact {
  return {
    id: 'deduction',
    claim: 'The 2025 standard deduction for a single filer is $15,750.',
    value: '15750',
    source: {
      url: SOURCE,
      sha256: createHash('sha256').update(PASSAGE).digest('hex'),
      retrievedAt: readAt,
      excerpt: PASSAGE,
    },
    confidence: 'high',
    ...overrides,
  };
}

async function openWith(opts: { recorded?: ExternalFact[]; sourceSays?: string | null; needs?: ExternalNeeds }) {
  const store = new InMemoryEventStore();
  for (const recorded of opts.recorded ?? []) {
    await store.append({ type: 'fact-grounded', at: recorded.source.retrievedAt, goalId: 'earlier', fact: recorded });
  }
  const served = opts.sourceSays === undefined ? PASSAGE : opts.sourceSays;
  const web = stubWeb(
    served === null ? {} : { [SOURCE]: { headers: { 'content-type': 'text/plain' }, body: served } },
  );
  const open = () =>
    openExternalWorld({
      config: { needs: opts.needs ?? {}, web: web.deps },
      rootGoalId: 'root',
      store,
      now: () => NOW,
    });
  return { world: open(), reopen: open, store, web };
}

const outcomes = async (store: InMemoryEventStore) =>
  (await store.list({ type: 'fact-checked' })).map((e) => (e.type === 'fact-checked' ? e.outcome : ''));

describe('reading a fact back', () => {
  it('relies on a recent one without fetching anything', async () => {
    const { world, web } = await openWith({ recorded: [fact(NOW - 5 * DAY)] });
    expect(await world.evidence.factById('deduction')).toMatchObject({ standing: 'current' });
    expect(await world.evidence.factById('unknown')).toBeNull();
    expect(web.requests).toHaveLength(0);
  });

  it.each<[string, string | null, string, string]>([
    ['the same body', PASSAGE, 'unchanged', 'current'],
    ['a new body that still has the passage', `Updated. ${PASSAGE}`, 'still-cited', 'current'],
    ['a body without the passage', 'The standard deduction is $16,100.', 'changed', 'changed'],
    ['nothing', null, 'unreachable', 'unreachable'],
  ])('re-reads the source of an old one: %s', async (_name, sourceSays, outcome, standing) => {
    const { world, reopen, store, web } = await openWith({ recorded: [fact(NOW - 40 * DAY)], sourceSays });
    const [first, second] = await Promise.all([
      world.evidence.factById('deduction'),
      world.evidence.factById('deduction'),
    ]);
    expect(first?.standing).toBe(standing);
    expect(second).toEqual(first);
    expect(await outcomes(store)).toEqual([outcome]);
    expect(web.requests).toHaveLength(1);

    // The outcome outlives the tree.
    expect((await reopen().evidence.factById('deduction'))?.standing).toBe(standing);
  });

  it('a renewed fact is not fetched again by the next tree', async () => {
    const { world, reopen, web } = await openWith({ recorded: [fact(NOW - 40 * DAY)] });
    await world.evidence.factById('deduction');
    await reopen().evidence.factById('deduction');
    expect(web.requests).toHaveLength(1);
  });

  it('a changed fact is usable again once it has been looked up again', async () => {
    const { world, reopen, store } = await openWith({
      recorded: [fact(NOW - 40 * DAY)],
      sourceSays: 'The standard deduction is $16,100.',
    });
    await world.evidence.factById('deduction');
    await store.append({ type: 'fact-grounded', at: NOW, goalId: 'again', fact: fact(NOW, { value: '16100' }) });
    expect(await reopen().evidence.factById('deduction')).toMatchObject({
      standing: 'current',
      fact: { value: '16100' },
    });
  });
});

describe('what a goal is told', () => {
  const builder = makeGoal({ id: 'b', parentId: 'root', type: 'implement', spec: { externalFacts: [DECLARED] } });

  it('gives a child the facts it declared, with their source', async () => {
    const { world } = await openWith({ recorded: [fact(NOW)] });
    const [memory] = (await world.withFacts(builder)).memories;
    expect(memory).toMatchObject({ id: 'fact:deduction', provenance: 'trusted' });
    for (const part of ['15750', SOURCE, PASSAGE]) expect(memory?.content).toContain(part);

    const bystander = makeGoal({ id: 'c', parentId: 'root', type: 'implement' });
    expect((await world.withFacts(bystander)).memories).toEqual([]);
  });

  it('marks an unreachable or low-confidence one provisional, and a changed one unusable', async () => {
    const old = fact(NOW - 40 * DAY);
    const provenance = async (opts: Parameters<typeof openWith>[0]) =>
      (await (await openWith(opts)).world.withFacts(builder)).memories[0];
    expect((await provenance({ recorded: [old], sourceSays: null }))?.provenance).toBe('provisional');
    expect((await provenance({ recorded: [fact(NOW, { confidence: 'low' })] }))?.provenance).toBe('provisional');
    const changed = await provenance({ recorded: [old], sourceSays: 'gone' });
    expect(changed?.provenance).toBe('provisional');
    expect(changed?.content).toContain('must not be used');
  });

  it('gives the root the commission’s needs and everything already on record', async () => {
    const { world, web } = await openWith({
      recorded: [fact(NOW), fact(NOW - 40 * DAY, { id: 'old-one' })],
      needs: { assets: [{ url: 'https://example.com/a.pdf', path: 'public/a.pdf' }], facts: [DECLARED] },
    });
    const memories = (await world.withFacts(makeGoal({ id: 'root' }))).memories;
    expect(memories.map((m) => m.id)).toEqual(['external-needs', 'fact:deduction', 'fact:old-one']);
    expect(memories[0]?.content).toContain('public/a.pdf');
    expect(memories[2]?.content).toContain('due to be checked');
    // Listing what is known does not re-read every source.
    expect(web.requests).toHaveLength(0);
  });
});

describe('looking up what a split needs', () => {
  const registry = createRegistry(starterTypes());
  const plan = (localId: string, overrides: Partial<ChildPlan> = {}): ChildPlan => ({
    localId,
    type: 'implement',
    title: localId,
    spec: { description: 'build it' },
    scope: ['src/'],
    budgetShare: 0.5,
    dependsOn: [],
    ...overrides,
  });
  const root = makeGoal({ id: 'root' });
  const needing = plan('calc', { spec: { externalFacts: [DECLARED] } });
  const valid = (children: ChildPlan[]) =>
    validateSplit(children, (type) => (registry.has(type) ? registry.get(type) : undefined));

  it('adds one lookup, ahead of only the children that declared the fact', async () => {
    const { world } = await openWith({});
    const children = await world.withLookups(root, [needing, plan('ui')]);
    expect(children.map((c) => [c.localId, c.type, c.dependsOn])).toEqual([
      ['ground-deduction', 'ground-fact', []],
      ['calc', 'implement', ['ground-deduction']],
      ['ui', 'implement', []],
    ]);
    expect(children[0]?.spec).toEqual(DECLARED);
    expect(valid(children)).toBeNull();
  });

  it('adds none for a fact on record, and one again when its source has changed', async () => {
    const known = await openWith({ recorded: [fact(NOW)] });
    expect(await known.world.withLookups(root, [needing])).toEqual([needing]);
    const changed = await openWith({ recorded: [fact(NOW - 40 * DAY)], sourceSays: 'gone' });
    expect((await changed.world.withLookups(root, [needing]))[0]?.type).toBe('ground-fact');
  });

  it('looks up a commissioned fact even when no child mentions it, but only under the root', async () => {
    const { world } = await openWith({ needs: { facts: [DECLARED] } });
    expect((await world.withLookups(root, [plan('ui')])).map((c) => c.type)).toEqual(['ground-fact', 'implement']);
    const nested = makeGoal({ id: 'n', parentId: 'root' });
    expect(await world.withLookups(nested, [plan('ui')])).toEqual([plan('ui')]);
  });

  it('uses a lookup the decomposer planned, without letting it wait on what waits for it', async () => {
    const { world } = await openWith({});
    const own = plan('find-it', { type: 'ground-fact', spec: DECLARED, scope: [], dependsOn: ['calc'] });
    const children = await world.withLookups(root, [needing, own]);
    expect(children.map((c) => [c.localId, c.dependsOn])).toEqual([
      ['calc', ['find-it']],
      ['find-it', []],
    ]);
    expect(valid(children)).toBeNull();
  });

  it('does not collide with a sibling’s name', async () => {
    const { world } = await openWith({});
    const children = await world.withLookups(root, [needing, plan('ground-deduction')]);
    expect(children.map((c) => c.localId)).toEqual(['ground-deduction-2', 'calc', 'ground-deduction']);
    expect(valid(children)).toBeNull();
  });
});
