/**
 * `corellia replay` — argument handling, choosing between a log file and the
 * shared store, the report, and the exit codes a script can act on.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { parseReplayArgs, runReplay } from '../../src/replay/replay-cli.js';
import { openEventLog } from '../../src/daemon/config.js';
import { JsonlEventStore } from '../../src/eventlog/jsonl-store.js';
import type { OpenEventLog } from '../../src/eventlog/label-cli.js';
import { createRegistry } from '../../src/library/registry.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import type { EventStore, FactoryEvent } from '../../src/contract/events.js';
import { MemoryEventStore, makeGoal, textArtifact } from '../engine/stubs.js';
import { library, record } from './recorded-scenario.js';

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { log: (l: string) => out.push(l), error: (l: string) => err.push(l), out, err };
}

async function storeOf(events: readonly FactoryEvent[]): Promise<EventStore> {
  const store = new MemoryEventStore();
  for (const event of events) await store.append(event);
  return store;
}

async function replay(target: string, events: readonly FactoryEvent[], types = library()) {
  const store = await storeOf(events);
  let closed = 0;
  const open: OpenEventLog = () => ({ store, close: async () => { closed += 1; } });
  const console = io();
  const { code } = await runReplay(parseReplayArgs([target]), console, open, createRegistry(types));
  return { code, closed, text: console.out.join('\n'), errors: console.err.join('\n'), kept: await store.list() };
}

describe('parseReplayArgs', () => {
  it('takes exactly one log or root id', () => {
    expect(parseReplayArgs(['root-1'])).toEqual({ target: 'root-1', error: undefined });
    expect(parseReplayArgs([]).error).toMatch(/usage: corellia replay <log\|root id>/);
    expect(parseReplayArgs(['a', 'b']).error).toMatch(/too many arguments/);
    expect(parseReplayArgs(['--fast', 'a']).error).toMatch(/unknown option "--fast"/);
  });
});

describe('runReplay', () => {
  it('exits 0 on a clean replay, appends nothing, and closes the log', async () => {
    const log = await record();
    const { code, closed, text, kept } = await replay('root', log);

    expect(code).toBe(0);
    expect(text).toContain('root (deliver) — REPRODUCED');
    expect(text).toContain('not compared: prompts, artifact and tool contents');
    expect(kept).toEqual(log);
    expect(closed).toBe(1);
  });

  it('exits 1 on a divergence and shows the recorded event beside what happens now', async () => {
    const { code, text } = await replay('root', await record(), library({ build: { grants: ['fs.read'] } }));

    expect(code).toBe(1);
    expect(text).toContain('DIVERGED after');
    expect(text).toMatch(/recorded: tool-call tool=write_file outcome=ran \(event \d+ of the log\)/);
    expect(text).toContain('now:      tool-call tool=write_file outcome=refused');
  });

  it('exits 3 when it stops at an input the log does not hold', async () => {
    const log = (await record()).map((e) => {
      if (e.type !== 'judge-verdict') return e;
      const { proposal: _, ...withoutProposal } = e;
      return withoutProposal;
    });
    const { code, text } = await replay('root', log);

    expect(code).toBe(3);
    expect(text).toContain('the log does not hold the split proposal that failed its structural check');
    expect(text).not.toContain('DIVERGED');
  });

  it('exits 2 when nothing matches or the arguments are wrong', async () => {
    const unknown = await replay('no-such-root', await record());
    expect(unknown.code).toBe(2);
    expect(unknown.errors).toContain('neither a file nor a root goal');

    const console = io();
    const unopened: OpenEventLog = () => { throw new Error('opened a log for a malformed invocation'); };
    expect((await runReplay(parseReplayArgs([]), console, unopened)).code).toBe(2);
  });
});

describe('runReplay against the real store selection', () => {
  const KEYS = ['DATABASE_URL', 'CORELLIA_EVENTS_PATH'] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'corellia-replay-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('replays every run in a JSONL log, whatever the environment selects', async () => {
    process.env['DATABASE_URL'] = 'postgres://nobody@unreachable.invalid/none';
    const path = join(tmp, 'run.jsonl');
    const log = new JsonlEventStore(path);
    const second = await record({
      root: makeGoal({ id: 'other', type: 'document' }),
      script: { produce: { document: [textArtifact('done')] } },
    });
    for (const event of [...(await record()), ...second]) await log.append(event);

    const console = io();
    const { code } = await runReplay(parseReplayArgs([path]), console, openEventLog, createRegistry(library()));

    expect(console.err).toEqual([]);
    expect(code).toBe(0);
    expect(console.out.join('\n').match(/REPRODUCED/g)).toHaveLength(2);
  });

  it.skipIf(!saved['DATABASE_URL'])('finds a root id in the Postgres log the workers write', async () => {
    const schema = `replay_${process.pid}_${Date.now()}`;
    const admin = new pg.Pool({ connectionString: saved['DATABASE_URL'] });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(saved['DATABASE_URL']!);
    url.searchParams.set('options', `-c search_path=${schema}`);
    process.env['DATABASE_URL'] = url.toString();
    const worker = new PgEventStore(url.toString());
    try {
      await worker.ensureSchema();
      for (const event of await record()) await worker.append(event);

      const console = io();
      const { code } = await runReplay(
        parseReplayArgs(['root']), console, openEventLog, createRegistry(library()),
      );

      expect(console.out.join('\n')).toContain('REPRODUCED');
      expect(code).toBe(0);
    } finally {
      await worker.close();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });
});
