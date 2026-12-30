/**
 * PostgreSQL-backed {@link VectorLog}: one row per repo, vector space, and
 * region, so every worker on the fleet shares what any of them embedded.
 *
 * Vectors are plain `bytea` (little-endian float32s) because the substrate does
 * not assume the pgvector extension. Rows carry their repo, although a key alone
 * identifies the text: a vector can reveal something of the source it was made
 * from, so one repo's rows must be separable from another's and deletable with it.
 *
 * A row nobody has read for {@link UNUSED_ROWS_KEPT_MS} is deleted; the text it
 * was made from has most likely changed.
 */

import pg from 'pg';
import type { VectorLog } from '../contract/semantic-index.js';

const { Pool } = pg;

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS corellia_region_vectors (
    repo         text    NOT NULL,
    space        text    NOT NULL,
    region_key   text    NOT NULL,
    vector       bytea   NOT NULL,
    last_used_at bigint  NOT NULL,
    PRIMARY KEY (repo, space, region_key)
  )
`;

/** The advisory-lock key that serialises creating the table (arbitrary, fixed). */
const SCHEMA_LOCK = 0x636f7233;

const DAY_MS = 86_400_000;
const UNUSED_ROWS_KEPT_MS = 60 * DAY_MS;
const ROWS_PER_QUERY = 2_000;

export class PgVectorLog implements VectorLog {
  readonly #pool: pg.Pool;
  readonly #repo: string;
  readonly #space: string;
  readonly #now: () => number;
  #ready: Promise<void> | undefined;

  constructor(
    connectionStringOrPool: string | pg.Pool,
    { repo, space, now = Date.now }: { repo: string; space: string; now?: () => number },
  ) {
    if (typeof connectionStringOrPool === 'string') {
      // Searches are occasional: idle connections close themselves and never hold the process open.
      this.#pool = new Pool({ connectionString: connectionStringOrPool, max: 2, allowExitOnIdle: true });
      // An idle connection dropping harms nothing; the next query opens another.
      this.#pool.on('error', () => {});
    } else {
      this.#pool = connectionStringOrPool;
    }
    this.#repo = repo;
    this.#space = space;
    this.#now = now;
  }

  async #createTable(): Promise<void> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
      await client.query(CREATE_TABLE);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async load(keys: readonly string[]): Promise<Map<string, Float32Array>> {
    await this.#prepared();
    const vectors = new Map<string, Float32Array>();
    for (const page of pagesOf(keys)) {
      const { rows } = await this.#pool.query<{ region_key: string; vector: Buffer }>(
        `SELECT region_key, vector FROM corellia_region_vectors
          WHERE repo = $1 AND space = $2 AND region_key = ANY($3)`,
        [this.#repo, this.#space, page],
      );
      for (const row of rows) vectors.set(row.region_key, new Float32Array(Uint8Array.from(row.vector).buffer));
      await this.#markUsed(page);
    }
    return vectors;
  }

  async append(vectors: ReadonlyMap<string, Float32Array>): Promise<void> {
    await this.#prepared();
    for (const page of pagesOf([...vectors.keys()])) {
      await this.#pool.query(
        `INSERT INTO corellia_region_vectors (repo, space, region_key, vector, last_used_at)
         SELECT $1, $2, region_key, vector, $5
           FROM unnest($3::text[], $4::bytea[]) AS incoming (region_key, vector)
         ON CONFLICT (repo, space, region_key)
         DO UPDATE SET vector = EXCLUDED.vector, last_used_at = EXCLUDED.last_used_at`,
        [this.#repo, this.#space, page, page.map((key) => toBytes(vectors.get(key)!)), this.#now()],
      );
    }
  }

  /** Keep rows alive, writing at most once a day per row. */
  async #markUsed(keys: string[]): Promise<void> {
    const now = this.#now();
    await this.#pool.query(
      `UPDATE corellia_region_vectors SET last_used_at = $4
        WHERE repo = $1 AND space = $2 AND region_key = ANY($3) AND last_used_at < $5`,
      [this.#repo, this.#space, keys, now, now - DAY_MS],
    );
  }

  /** Create the table and drop long-unused rows, once per instance; a failure is tried again next time. */
  #prepared(): Promise<void> {
    this.#ready ??= this.#createTable()
      .then(() =>
        this.#pool.query('DELETE FROM corellia_region_vectors WHERE last_used_at < $1', [
          this.#now() - UNUSED_ROWS_KEPT_MS,
        ]),
      )
      .then(
        () => undefined,
        (err: unknown) => {
          this.#ready = undefined;
          throw err;
        },
      );
    return this.#ready;
  }
}

function pagesOf(keys: readonly string[]): string[][] {
  const pages: string[][] = [];
  for (let next = 0; next < keys.length; next += ROWS_PER_QUERY) pages.push(keys.slice(next, next + ROWS_PER_QUERY));
  return pages;
}

function toBytes(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}
