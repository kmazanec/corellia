/**
 * The vector storage contract, held to by the file log always and by the
 * Postgres log when DATABASE_URL is set, plus what is particular to each.
 */

import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VectorLog } from '../../src/contract/semantic-index.js';
import { ScanningVectorStore } from '../../src/library/semantic-search/scanning-vector-store.js';
import { FileVectorLog } from '../../src/substrate/file-vector-log.js';
import { PgVectorLog } from '../../src/substrate/pg-vector-log.js';

const key = (name: string): string => createHash('sha256').update(name).digest('hex');
const vec = (...values: number[]): Float32Array => Float32Array.from(values);

function describeContract(name: string, open: (space: string) => VectorLog): void {
  describe(`${name} — contract`, () => {
    it('returns what was saved, to another instance, and leaves out what was not', async () => {
      await open('roundtrip').append(new Map([[key('a'), vec(0.1, -2.5e-7)], [key('b'), vec(3, 4)]]));
      const loaded = await open('roundtrip').load([key('a'), key('b'), key('never')]);
      expect(loaded).toEqual(new Map([[key('a'), vec(0.1, -2.5e-7)], [key('b'), vec(3, 4)]]));
    });

    it('lets a later save of a key win, and sees what another instance adds', async () => {
      const [mine, theirs] = [open('latest'), open('latest')];
      await mine.append(new Map([[key('a'), vec(1)]]));
      expect((await mine.load([key('a')])).get(key('a'))).toEqual(vec(1));
      await theirs.append(new Map([[key('a'), vec(2)], [key('b'), vec(3)]]));
      expect(await mine.load([key('a'), key('b')])).toEqual(new Map([[key('a'), vec(2)], [key('b'), vec(3)]]));
    });

    it('keeps vector spaces apart', async () => {
      await open('one').append(new Map([[key('a'), vec(1)]]));
      expect((await open('two').load([key('a')])).size).toBe(0);
    });
  });
}

describe('vector logs', () => {
  let dir: string;
  beforeAll(async () => void (dir = await mkdtemp(join(tmpdir(), 'vectors-'))));
  afterAll(() => rm(dir, { recursive: true, force: true }));

  describeContract('FileVectorLog', (space) => new FileVectorLog(dir, space));

  it('FileVectorLog reads past a record torn by an interrupted write, and keeps what follows it', async () => {
    const file = join(dir, 'torn.vectors');
    const log = new FileVectorLog(dir, 'torn');
    await log.append(new Map([[key('a'), vec(1, 2, 3, 4)]]));
    const whole = (await readFile(file, 'latin1')).trim();
    await appendFile(file, `\n${whole.replace(key('a'), key('torn')).slice(0, -9)}`);
    await log.append(new Map([[key('b'), vec(5, 6, 7, 8)]]));

    // The damaged vector is short, so the store above asks for it to be embedded again.
    const store = new ScanningVectorStore(new FileVectorLog(dir, 'torn'));
    expect(await store.missing([key('a'), key('torn'), key('b')], 4)).toEqual([key('torn')]);
  });

  it('FileVectorLog starts over when its file is deleted underneath it', async () => {
    const log = new FileVectorLog(dir, 'deleted');
    await log.append(new Map([[key('a'), vec(1)]]));
    await log.load([key('a')]);
    await rm(join(dir, 'deleted.vectors'));
    expect((await log.load([key('a')])).size).toBe(0);
  });
});

describe('ScanningVectorStore', () => {
  it('ranks by direction, not length, and skips vectors of another size', async () => {
    const saved = new Map([[key('near'), vec(10, 1)], [key('far'), vec(-1, 0)], [key('mid'), vec(1, 1)], [key('odd'), vec(1)]]);
    const store = new ScanningVectorStore({ load: async () => saved, append: async () => {} });
    const keys = [...saved.keys(), key('never')];
    expect((await store.nearest(vec(0.5, 0), keys, 2)).map((hit) => hit.key)).toEqual([key('near'), key('mid')]);
    expect(await store.missing(keys, 2)).toEqual([key('odd'), key('never')]);
  });
});

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('PgVectorLog (integration)', () => {
  const schema = `vectors_${process.pid}`;
  let pool: pg.Pool;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${schema}` });
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  describeContract('PgVectorLog', (space) => new PgVectorLog(pool, { repo: 'acme/shop', space }));

  it('keeps repos apart', async () => {
    await new PgVectorLog(pool, { repo: 'acme/a', space: 's' }).append(new Map([[key('a'), vec(1)]]));
    expect((await new PgVectorLog(pool, { repo: 'acme/b', space: 's' }).load([key('a')])).size).toBe(0);
  });

  it('drops rows nobody has read for two months, and keeps the ones in use', async () => {
    const day = 86_400_000;
    const at = (days: number) => new PgVectorLog(pool, { repo: 'acme/old', space: 's', now: () => days * day });
    await at(0).append(new Map([[key('used'), vec(1)], [key('unused'), vec(2)]]));
    await at(50).load([key('used')]);
    expect([...(await at(100).load([key('used'), key('unused')])).keys()]).toEqual([key('used')]);
  });
});
