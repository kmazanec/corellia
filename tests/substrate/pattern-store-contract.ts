/**
 * The behaviour every pattern store must share. Each implementation's test file
 * calls {@link describePatternStoreContract} with a factory; the in-memory store
 * is the reference and the Postgres store must match it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PatternStore } from '../../src/contract/pattern.js';

export interface PatternStoreHarness {
  store: PatternStore;
  /** Put a row in place as an earlier process left it, whatever its key looks like. */
  seed(row: { shape: string; status: 'provisional' | 'trusted'; uses: number; successes: number; failures: number }): Promise<void>;
  close(): Promise<void>;
}

const FEATURE = 'deliver-intent:production:area-code:list+text';
const PLAIN = `${FEATURE} => implement`;
const CAREFUL = `${FEATURE} => characterize, implement+(1)`;
const DOCS = 'deliver-intent:production:docs:list+text => write-docs';
const TITLE_WORD_KEY = 'deliver-intent|constraints,description|add auth user';

export function describePatternStoreContract(name: string, open: () => Promise<PatternStoreHarness>): void {
  describe(`pattern store contract: ${name}`, () => {
    let harness: PatternStoreHarness;
    let store: PatternStore;

    beforeEach(async () => {
      harness = await open();
      store = harness.store;
    });
    afterEach(async () => {
      await harness.close();
    });

    it('is empty at first', async () => {
      expect(await store.list()).toEqual([]);
      expect(await store.match(FEATURE)).toBeNull();
      expect(await store.find(PLAIN)).toBeNull();
    });

    it('keeps a tally for each split of a shape, and never signs one itself', async () => {
      await store.record(PLAIN, 'success');
      await store.record(PLAIN, 'failure');
      for (let i = 0; i < 5; i++) await store.record(CAREFUL, 'success');

      expect(await store.list()).toEqual([
        { shape: CAREFUL, status: 'provisional', uses: 5, successes: 5, failures: 0 },
        { shape: PLAIN, status: 'provisional', uses: 2, successes: 1, failures: 1 },
      ]);
      expect(await store.find(PLAIN)).toMatchObject({ successes: 1, failures: 1 });
    });

    it('offers the split that works, read into its steps, and only to goals of its shape', async () => {
      await store.record(PLAIN, 'success');
      await store.record(CAREFUL, 'success');
      await store.record(PLAIN, 'failure');
      await store.record(DOCS, 'success');

      expect(await store.match(FEATURE)).toEqual({
        shape: CAREFUL,
        goalShape: FEATURE,
        steps: [
          { type: 'characterize', many: false, after: [] },
          { type: 'implement', many: true, after: [0] },
        ],
        status: 'provisional',
        uses: 1,
        successes: 1,
        failures: 0,
      });
      expect(await store.match('deliver-intent:production:area')).toBeNull();
    });

    it('never offers a split whose tree failed', async () => {
      await store.record(PLAIN, 'failure');
      expect(await store.match(FEATURE)).toBeNull();
    });

    it('offers a signed split first until its failures catch up, and keeps the signature', async () => {
      await store.record(PLAIN, 'success');
      await store.record(CAREFUL, 'success');
      await store.record(CAREFUL, 'success');
      await store.promote(PLAIN, 'trusted');
      expect(await store.match(FEATURE)).toMatchObject({ shape: PLAIN, status: 'trusted' });

      await store.record(PLAIN, 'failure');
      expect(await store.match(FEATURE)).toMatchObject({ shape: CAREFUL, status: 'provisional' });
      expect(await store.find(PLAIN)).toMatchObject({ status: 'trusted' });

      await store.promote(PLAIN, 'provisional');
      expect(await store.find(PLAIN)).toMatchObject({ status: 'provisional', successes: 1, failures: 1 });
    });

    it('does nothing when asked to sign a split it has never seen', async () => {
      await store.promote(PLAIN, 'trusted');
      expect(await store.list()).toEqual([]);
    });

    it('stores nothing but patterns', async () => {
      await expect(store.record('Bill Acme for src/acme/invoices.ts', 'success')).rejects.toThrow('not a goal shape');
      await expect(store.record(TITLE_WORD_KEY, 'success')).rejects.toThrow('not a goal shape');
      expect(await store.list()).toEqual([]);
    });

    it('keeps a row whose key it cannot read, and offers it to no goal', async () => {
      await harness.seed({ shape: TITLE_WORD_KEY, status: 'trusted', uses: 4, successes: 4, failures: 0 });
      await store.record(PLAIN, 'success');

      expect((await store.list()).map((memo) => memo.shape)).toEqual([PLAIN, TITLE_WORD_KEY]);
      expect(await store.find(TITLE_WORD_KEY)).toMatchObject({ status: 'trusted', successes: 4 });
      expect(await store.match(FEATURE)).toMatchObject({ shape: PLAIN });
      expect(await store.match(TITLE_WORD_KEY)).toBeNull();
    });
  });
}
