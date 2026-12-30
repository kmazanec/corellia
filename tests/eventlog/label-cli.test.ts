/**
 * `corellia label` — the exogenous ground-truth ingestion command. Parses argv
 * and appends one `golden-label` event to the log the dispatcher opened: the
 * named JSONL file, or the store the daemon and its workers write.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { parseLabelArgs, runLabel, type OpenEventLog } from '../../src/eventlog/label-cli.js';
import { labeledGoldenCandidates } from '../../src/eventlog/projections.js';
import { JsonlEventStore } from '../../src/eventlog/jsonl-store.js';
import { openEventLog } from '../../src/daemon/config.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import { MemoryEventStore } from '../engine/stubs.js';
import type { EventStore, FactoryEvent } from '../../src/contract/events.js';

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { log: (l: string) => out.push(l), error: (l: string) => err.push(l), out, err };
}

describe('parseLabelArgs', () => {
  it('parses tree, outcome, source, and note', () => {
    const args = parseLabelArgs(['tree-1', 'merged', '--source', 'pr-listener', '--note', 'shipped clean']);
    expect(args.tree).toBe('tree-1');
    expect(args.outcome).toBe('merged');
    expect(args.source).toBe('pr-listener');
    expect(args.note).toBe('shipped clean');
    expect(args.error).toBeUndefined();
  });

  it('defaults source to operator', () => {
    const args = parseLabelArgs(['tree-1', 'rejected']);
    expect(args.source).toBe('operator');
  });

  it('errors on an unknown outcome', () => {
    const args = parseLabelArgs(['tree-1', 'bogus']);
    expect(args.error).toMatch(/unknown outcome/);
  });

  it('errors when tree or outcome is missing', () => {
    expect(parseLabelArgs([]).error).toMatch(/usage/);
    expect(parseLabelArgs(['tree-1']).error).toMatch(/usage/);
  });
});

/** An opener over an in-memory store, recording which path was asked for and whether it was closed. */
function opener(store: EventStore = new MemoryEventStore()) {
  const seen = { paths: [] as (string | undefined)[], closed: 0 };
  const open: OpenEventLog = (path) => {
    seen.paths.push(path);
    return { store, close: async () => { seen.closed += 1; } };
  };
  return { open, seen, store };
}

describe('runLabel', () => {
  it('appends a golden-label event with a deterministic clock and closes the log', async () => {
    const { open, seen, store } = opener();
    const c = io();
    const { code } = await runLabel(parseLabelArgs(['tree-1', 'merged', '--note', 'ok']), c, open, () => 4242);
    expect(code).toBe(0);
    expect(await store.list()).toEqual([
      { type: 'golden-label', at: 4242, goalId: 'tree-1', outcome: 'merged', source: 'operator', note: 'ok' },
    ]);
    expect(c.out[0]).toContain('labeled tree-1 → merged');
    expect(seen).toEqual({ paths: [undefined], closed: 1 });
  });

  it('omits note when absent', async () => {
    const { open, store } = opener();
    await runLabel(parseLabelArgs(['tree-1', 'refuted']), io(), open, () => 1);
    const e = (await store.list())[0] as { note?: string };
    expect(e.note).toBeUndefined();
  });

  it('returns exit code 2 on a malformed invocation without opening a log', async () => {
    const { open, seen } = opener();
    const c = io();
    const { code } = await runLabel(parseLabelArgs(['tree-1', 'bogus']), c, open);
    expect(code).toBe(2);
    expect(c.err[0]).toMatch(/unknown outcome/);
    expect(seen.paths).toEqual([]);
  });
});

/** One judge verdict captured on a goal under `root`, as a run records it. */
const capturedUnder = (root: string): FactoryEvent[] => [
  received(root, null),
  received(`${root}/leaf`, root),
  {
    type: 'golden-candidate', at: 3, goalId: `${root}/leaf`, judgeType: 'critique-code',
    artifactDigest: 'a', rubricDigest: 'r', verdictPass: true, tier: 'mid',
  },
];

const received = (id: string, parentId: string | null): FactoryEvent => ({
  type: 'goal-received',
  at: 1,
  goalId: id,
  goal: {
    id, type: 'implement', parentId, title: id, spec: {}, intent: 'production', scope: [],
    budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [],
  },
});

describe('runLabel against the real store selection', () => {
  const KEYS = ['DATABASE_URL', 'CORELLIA_EVENTS_PATH'] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'corellia-label-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('labels the JSONL file named on the command line, whatever the environment selects', async () => {
    const path = join(tmp, 'run.jsonl');
    process.env['DATABASE_URL'] = 'postgres://nobody@unreachable.invalid/none';
    const log = new JsonlEventStore(path);
    for (const event of capturedUnder('root')) await log.append(event);

    const { code } = await runLabel(parseLabelArgs(['root', 'merged', path]), io(), openEventLog);

    expect(code).toBe(0);
    const labeled = labeledGoldenCandidates(await log.list());
    expect(labeled['critique-code']![0]!.label.outcome).toBe('merged');
  });

  it.skipIf(!saved['DATABASE_URL'])('labels the Postgres log the workers write', async () => {
    const schema = `label_${process.pid}_${Date.now()}`;
    const admin = new pg.Pool({ connectionString: saved['DATABASE_URL'] });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(saved['DATABASE_URL']!);
    url.searchParams.set('options', `-c search_path=${schema}`);
    process.env['DATABASE_URL'] = url.toString();
    process.env['CORELLIA_EVENTS_PATH'] = join(tmp, 'untouched.jsonl');
    const worker = new PgEventStore(url.toString());
    try {
      await worker.ensureSchema();
      for (const event of capturedUnder('root')) await worker.append(event);

      const { code } = await runLabel(parseLabelArgs(['root', 'rejected']), io(), openEventLog);

      expect(code).toBe(0);
      const labeled = labeledGoldenCandidates(await worker.list());
      expect(labeled['critique-code']![0]!).toMatchObject({ goalId: 'root/leaf', label: { outcome: 'rejected' } });
      expect(await new JsonlEventStore(join(tmp, 'untouched.jsonl')).list()).toEqual([]);
    } finally {
      await worker.close();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });
});
