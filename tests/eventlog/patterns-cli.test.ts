import { describe, it, expect } from 'vitest';
import {
  parseTrustArgs,
  runTrust,
  runPatternsList,
  OPERATOR_GOAL_ID,
} from '../../src/eventlog/patterns-cli.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import type { LogsConsole } from '../../src/eventlog/logs-cli.js';

const SHAPE = 'deliver-intent:production:area-code:list+text';
const KEY = `${SHAPE} => characterize, implement+(1)`;

function captureIo(): { io: LogsConsole; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { log: (l) => out.push(l), error: (l) => err.push(l) }, out, err };
}

async function seededStore(): Promise<InMemoryPatternStore> {
  const patterns = new InMemoryPatternStore();
  await patterns.record(KEY, 'success');
  await patterns.record(KEY, 'success');
  return patterns;
}

describe('parseTrustArgs', () => {
  it('reads the key positionally and --by / --rationale flags', () => {
    expect(parseTrustArgs([KEY, '--by', 'keith', '--rationale', 'proved out'])).toEqual({
      shape: KEY,
      by: 'keith',
      rationale: 'proved out',
    });
  });

  it('leaves by/rationale undefined when absent', () => {
    expect(parseTrustArgs([KEY])).toEqual({ shape: KEY, by: undefined, rationale: undefined });
  });
});

describe('runTrust — promotion (the authority gap)', () => {
  it('appends a pattern-trust-signed event with signer provenance and promotes the memo', async () => {
    const patterns = await seededStore();
    const store = new InMemoryEventStore();
    const { io, out } = captureIo();

    const code = await runTrust(
      'trusted',
      { shape: KEY, by: 'keith', rationale: 'reviewed the recurrence' },
      patterns,
      store,
      io,
      () => 42,
    );

    expect(code).toBe(0);

    const signed = await store.list({ type: 'pattern-trust-signed' });
    expect(signed).toHaveLength(1);
    expect(signed[0]).toMatchObject({
      type: 'pattern-trust-signed',
      shape: KEY,
      from: 'provisional',
      to: 'trusted',
      signer: 'keith',
      rationale: 'reviewed the recurrence',
      goalId: OPERATOR_GOAL_ID,
    });

    // Store actually promoted.
    expect((await patterns.find(KEY))?.status).toBe('trusted');
    expect(out.join('\n')).toContain('signed off by keith');
  });

  it('refuses an anonymous promotion — --by is required', async () => {
    const patterns = await seededStore();
    const store = new InMemoryEventStore();
    const { io, err } = captureIo();

    const code = await runTrust('trusted', { shape: KEY, by: undefined, rationale: undefined }, patterns, store, io);

    expect(code).toBe(2);
    expect(err.join('\n')).toContain('--by');
    expect(await store.list({ type: 'pattern-trust-signed' })).toHaveLength(0);
  });

  it('reports a clear error when the key is unknown, appending nothing', async () => {
    const patterns = new InMemoryPatternStore(); // empty
    const store = new InMemoryEventStore();
    const { io, err } = captureIo();

    const code = await runTrust('trusted', { shape: 'ghost', by: 'keith', rationale: undefined }, patterns, store, io);

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('No split memo recorded');
    expect(await store.list({ type: 'pattern-trust-signed' })).toHaveLength(0);
  });

  it('is a no-op (no event) when the memo is already at the target plane', async () => {
    const patterns = await seededStore();
    await patterns.promote(KEY, 'trusted');
    const store = new InMemoryEventStore();
    const { io, out } = captureIo();

    const code = await runTrust('trusted', { shape: KEY, by: 'keith', rationale: undefined }, patterns, store, io);

    expect(code).toBe(0);
    expect(await store.list({ type: 'pattern-trust-signed' })).toHaveLength(0);
    expect(out.join('\n')).toContain('already trusted');
  });
});

describe('runTrust — demotion mirrors promotion', () => {
  it('demotes a trusted memo back to provisional with signed provenance', async () => {
    const patterns = await seededStore();
    await patterns.promote(KEY, 'trusted');
    const store = new InMemoryEventStore();
    const { io } = captureIo();

    const code = await runTrust('provisional', { shape: KEY, by: 'keith', rationale: 'golden divergence' }, patterns, store, io, () => 7);

    expect(code).toBe(0);
    expect((await patterns.find(KEY))?.status).toBe('provisional');
    const signed = await store.list({ type: 'pattern-trust-signed' });
    expect(signed[0]).toMatchObject({ from: 'trusted', to: 'provisional', signer: 'keith' });
  });
});

describe('runPatternsList', () => {
  async function listed(patterns: InMemoryPatternStore): Promise<string> {
    const { io, out } = captureIo();
    expect(await runPatternsList(patterns, io)).toBe(0);
    return out.join('\n');
  }

  it('puts what is ready to sign first, with its steps, its record and the command that signs it', async () => {
    const text = await listed(await seededStore());
    expect(text).toContain('Ready to sign (1)');
    expect(text).toContain(`Goals of shape  ${SHAPE}`);
    expect(text).toContain('split into      characterize, implement+(1)');
    expect(text).toContain('2 delivered, 0 failed');
    expect(text).toContain(`corellia trust "${KEY}" --by <name>`);
    expect(text.indexOf('Ready to sign')).toBeLessThan(text.indexOf('1 split memo(s)'));
  });

  it('says when nothing is ready, and marks a signed split that has stopped working', async () => {
    const patterns = await seededStore();
    await patterns.promote(KEY, 'trusted');
    for (let i = 0; i < 2; i++) await patterns.record(KEY, 'failure');
    const text = await listed(patterns);
    expect(text).toContain('Nothing is ready to sign');
    expect(text).toMatch(/trusted .* 2 +2 +deliver-intent.*set aside/);
  });

  it('lists memos under a key nothing is matched against apart from the rest', async () => {
    const text = await listed(
      InMemoryPatternStore.fromMemos([
        { shape: 'deliver-intent|{}|auth user', status: 'trusted', uses: 9, successes: 9, failures: 0 },
      ]),
    );
    expect(text).toContain('Nothing is ready to sign');
    expect(text).toContain('1 memo(s) under a key no goal is matched against');
    expect(text).toContain('deliver-intent|{}|auth user');
    expect(text).not.toContain('corellia trust "');
  });

  it('reports emptiness cleanly', async () => {
    expect(await listed(new InMemoryPatternStore())).toContain('No split memos recorded');
  });
});
