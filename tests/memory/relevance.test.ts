import { describe, expect, it } from 'vitest';
import { lexicalRelevance, MAX_RETRIEVED } from '../../src/memory/relevance.js';
import { projectMemory } from '../../src/memory/ledger.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import { stem } from '../../src/memory/terms.js';

const score = async (topic: string, content: string, scope: string[] = []): Promise<number> =>
  (await lexicalRelevance({ topic, scope }, [content]))[0]!;

/** Child titles as a planner writes them, each with a lesson that does or does not bear on it. */
const RELATED: [title: string, lesson: string, scope?: string[]][] = [
  [
    'Add a retry with backoff to the webhook delivery worker',
    'Webhook deliveries must be idempotent because the worker retries on a lost lease (evidence: src/delivery/worker.ts re-leases after 60s)',
  ],
  [
    'Implement PostgresJobQueue lease renewal',
    'Lease renewal needs its own pg connection; sharing the pool deadlocks under load (evidence: jobs.test.ts hung with pool size 1)',
  ],
  [
    'Write migration tests for the users table',
    'Migrations run in filename order, so a new one must sort after the last (evidence: db/migrations/0009_roles.sql ran before 0010)',
    ['db/migrations/'],
  ],
  [
    'Validate uploaded CSV headers before import',
    'CSV imports arrive with a byte-order mark, so the first header never matches (evidence: fixture import/bom.csv)',
  ],
  [
    'Render the invoice PDF totals in the account currency',
    'Invoice totals are stored in minor units; divide only when rendering (evidence: Invoice.totalMinor)',
  ],
  [
    'Handle session expiry in the login form',
    'Expired sessions return 419, not 401 (evidence: auth middleware, login form test)',
  ],
  ['Refactor eventStore subscriptions', 'Event store subscriptions replay from zero after a reconnect (evidence: store.ts)'],
];

const UNRELATED: [title: string, lesson: string, scope?: string[]][] = [
  [
    'Add a retry with backoff to the webhook delivery worker',
    'CSV imports arrive with a byte-order mark, so the first header never matches (evidence: fixture import/bom.csv)',
  ],
  [
    'Implement the settings page',
    'Implement new modules by adding a file and a function that handles the change (evidence: code)',
  ],
  [
    'Write migration tests for the users table',
    'The tests need DATABASE_URL set or the whole suite skips silently (evidence: vitest output)',
  ],
  [
    'Render the invoice PDF totals in the account currency',
    'Expired sessions return 419, not 401 (evidence: auth middleware, login form test)',
  ],
  [
    'Add a search box to the customer list that filters by name, region, plan, owner, and signup date',
    'The region name shown in reports comes from billing, never from the shipping address (evidence: reports.ts)',
  ],
  // The one shared word is not enough when the cited path is outside the goal's scope.
  [
    'Cache the product catalogue response',
    'Catalogue images are resized at upload (evidence: src/images/resize.ts)',
    ['src/catalogue/api/'],
  ],
];

describe('lexical relevance', () => {
  it.each(RELATED)('finds "%s" from a lesson on its subject', async (title, lesson, scope) => {
    expect(await score(title, lesson, scope)).toBeGreaterThan(0);
  });

  it.each(UNRELATED)('does not bring an off-subject lesson to "%s"', async (title, lesson, scope) => {
    expect(await score(title, lesson, scope)).toBe(0);
  });

  it('lets one shared term through when the lesson cites a path in scope', async () => {
    const lesson = 'Responses are cached per tenant (evidence: src/catalogue/api/cache.ts:20)';
    expect(await score('Cache the product images', lesson, ['src/images/'])).toBe(0);
    expect(await score('Cache the product images', lesson, ['src/catalogue/api/'])).toBeGreaterThan(0);
  });

  it('does not treat a whole top-level directory as a shared path', async () => {
    const lesson = 'Responses are cached per tenant (evidence: src/catalogue/api/cache.ts)';
    expect(await score('Cache the product images', lesson, ['src/'])).toBe(0);
  });

  it('folds the inflections of a word onto one stem', () => {
    for (const family of [
      ['retry', 'retries', 'retrying', 'retried'],
      ['migrate', 'migration', 'migrations', 'migrating'],
      ['cache', 'caches', 'cached', 'caching'],
      ['validate', 'validation', 'validated'],
      ['query', 'queries'],
      ['run', 'runner', 'running'],
    ]) {
      expect(new Set(family.map(stem)).size, family.join(' ')).toBe(1);
    }
  });
});

describe('retrieval order', () => {
  const written = (id: string, content: string, provenance: 'provisional' | 'trusted' = 'provisional'): FactoryEvent => ({
    type: 'memory-written',
    at: 1,
    goalId: 'g',
    pointer: { id, layer: 'project', content, provenance },
  });

  it('puts the closest match first, then trusted, then newest', async () => {
    const view = projectMemory([
      written('older', 'webhook retries use a queue'),
      written('trusted', 'webhook retries use a lease', 'trusted'),
      written('newer', 'webhook retries use a timer'),
      written('closest', 'webhook delivery retries back off'),
    ]);
    const found = await view.query('webhook delivery retries', []);
    expect(found.map((pointer) => pointer.id)).toEqual(['closest', 'trusted', 'newer', 'older']);
  });

  it('bounds what one goal is given', async () => {
    const view = projectMemory(
      Array.from({ length: 20 }, (_, index) => written(`m${index}`, `webhook retries case ${index}`)),
    );
    expect(await view.query('webhook retries', [])).toHaveLength(MAX_RETRIEVED);
  });

  it('uses a supplied scorer in place of the lexical one', async () => {
    const view = projectMemory([written('a', 'nothing in common'), written('b', 'also nothing')], {
      relevance: async (_query, contents) => contents.map((content) => (content.startsWith('also') ? 0.9 : 0)),
    });
    expect((await view.query('webhook retries', [])).map((pointer) => pointer.id)).toEqual(['b']);
  });
});
