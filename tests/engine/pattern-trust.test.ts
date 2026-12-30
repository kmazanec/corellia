import { describe, expect, it } from 'vitest';
import type { FactoryEvent, EventStore } from '../../src/contract/events.js';
import type { PatternStore, SplitMemo } from '../../src/contract/pattern.js';
import { promotePatternTrust } from '../../src/engine/pattern-trust.js';

const KEY = 'deliver-intent:production:area-code:list+text => characterize, implement(1)';

class OrderedEventStore implements EventStore {
  readonly events: FactoryEvent[] = [];
  constructor(private readonly order: string[]) {}

  async append(e: FactoryEvent): Promise<void> {
    this.order.push(`append:${e.type}`);
    this.events.push(e);
  }

  async list(): Promise<FactoryEvent[]> {
    return [...this.events];
  }
}

class OrderedPatternStore implements PatternStore {
  private memo: SplitMemo;

  constructor(private readonly order: string[], memo: Partial<SplitMemo> = {}) {
    this.memo = { shape: KEY, status: 'provisional', uses: 1, successes: 1, failures: 0, ...memo };
  }

  async match(): Promise<never> {
    throw new Error('a signature is for one exact split, not for the best of its shape');
  }

  async find(shape: string): Promise<SplitMemo | null> {
    this.order.push('find');
    return shape === this.memo.shape ? this.memo : null;
  }

  async record(): Promise<void> {
    throw new Error('not used');
  }

  async promote(_shape: string, to: 'provisional' | 'trusted'): Promise<void> {
    this.order.push(`promote:${to}`);
    this.memo = { ...this.memo, status: to };
  }

  async list(): Promise<SplitMemo[]> {
    return [this.memo];
  }
}

describe('promotePatternTrust', () => {
  it('appends the trust event before mutating the pattern store', async () => {
    const order: string[] = [];
    const patterns = new OrderedPatternStore(order);
    const store = new OrderedEventStore(order);

    const result = await promotePatternTrust({
      patterns,
      store,
      now: () => 123,
      goalId: 'g1',
      shape: KEY,
      to: 'trusted',
      signer: 'keith',
      rationale: 'human reviewed repeated success',
    });

    expect(result).toEqual({ ok: true, changed: true });
    expect(order).toEqual([
      'find',
      'append:pattern-trust-signed',
      'promote:trusted',
    ]);
    expect(store.events[0]).toMatchObject({
      type: 'pattern-trust-signed',
      from: 'provisional',
      to: 'trusted',
      signer: 'keith',
    });
  });

  it('does not append an event when the memo is already at the target status', async () => {
    const order: string[] = [];
    const patterns = new OrderedPatternStore(order);
    const store = new OrderedEventStore(order);
    await patterns.promote(KEY, 'trusted');

    const result = await promotePatternTrust({
      patterns,
      store,
      now: () => 123,
      goalId: 'g1',
      shape: KEY,
      to: 'trusted',
      signer: 'keith',
      rationale: 'already trusted',
    });

    expect(result).toEqual({ ok: true, changed: false });
    expect(store.events).toHaveLength(0);
  });

  it('refuses to sign a split that fails, or a memo no goal is matched against, but always lets trust be withdrawn', async () => {
    const oldKey = 'deliver-intent|{}|auth user';
    const change = (patterns: PatternStore, shape: string, to: 'provisional' | 'trusted') =>
      promotePatternTrust({
        patterns, store: new OrderedEventStore([]), now: () => 1, goalId: 'g1', shape, to, signer: 'keith', rationale: 'r',
      });

    expect(await change(new OrderedPatternStore([], { failures: 1 }), KEY, 'trusted')).toMatchObject({ ok: false });
    expect(await change(new OrderedPatternStore([], { shape: oldKey }), oldKey, 'trusted')).toMatchObject({ ok: false });
    expect(await change(new OrderedPatternStore([], { status: 'trusted', failures: 5 }), KEY, 'provisional')).toEqual({ ok: true, changed: true });
    expect(await change(new OrderedPatternStore([], { shape: oldKey, status: 'trusted' }), oldKey, 'provisional')).toEqual({ ok: true, changed: true });
  });
});
