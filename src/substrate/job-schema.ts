/** The job queue's own tables (ADR-051). Every process that touches the queue creates them at start. */

import type pg from 'pg';

import { applySchema, columnExists } from './apply-schema.js';
import { ensureControlPlaneSchema, userWithLogin } from './control-plane-schema.js';
import { ensureEventSchema } from './pg-event-store.js';

/**
 * `envelope_usd` is what a job has been charged to its repo's standing envelope
 * so far; `resume` the answer a running job was claimed with; `deferrals` and
 * `not_before` how an outage put it off; `key_source` and `key_id` whose model key
 * the last claim ran on, and which of the org's (ADR-053). The rest of the money
 * columns are about that claim too (ADR-063): `granted_micros` is the ceiling it was given,
 * `markup_bps` the markup its org pays on what it spends, and `billed_to` the
 * billing provider's customer who pays for the calls logged after event
 * `billed_from`, or null when nobody does. `spent_micros` is the exception: what
 * all of the job's runs have spent of the ceiling it was commissioned with.
 */
const JOBS_DDL = [
  `CREATE TABLE IF NOT EXISTS corellia_jobs (
     id                 text    PRIMARY KEY,
     repo               text    NOT NULL,
     title              text    NOT NULL,
     input              jsonb   NOT NULL,
     state              text    NOT NULL,
     created_at         bigint  NOT NULL,
     updated_at         bigint  NOT NULL,
     worker_id          text,
     affinity_worker_id text,
     lease_until        bigint,
     attempts           integer NOT NULL DEFAULT 0,
     brief              jsonb,
     answer             text,
     detail             text
   )`,
  `ALTER TABLE corellia_jobs
     ADD COLUMN IF NOT EXISTS kind            text NOT NULL DEFAULT 'product',
     ADD COLUMN IF NOT EXISTS org_id          text,
     ADD COLUMN IF NOT EXISTS commissioned_by text,
     ADD COLUMN IF NOT EXISTS answered_by     text,
     ADD COLUMN IF NOT EXISTS key_source      text,
     ADD COLUMN IF NOT EXISTS key_id          text,
     ADD COLUMN IF NOT EXISTS envelope_usd    double precision NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS resume          jsonb,
     ADD COLUMN IF NOT EXISTS deferrals       integer NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS not_before      bigint,
     ADD COLUMN IF NOT EXISTS granted_micros  bigint,
     ADD COLUMN IF NOT EXISTS markup_bps      integer NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS billed_to       text,
     ADD COLUMN IF NOT EXISTS billed_from     bigint,
     ADD COLUMN IF NOT EXISTS spent_micros    bigint NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS corellia_jobs_claim ON corellia_jobs (repo, state, created_at)`,
  `CREATE TABLE IF NOT EXISTS corellia_workers (
     id             text    PRIMARY KEY,
     repos          text[]  NOT NULL,
     host           text    NOT NULL,
     started_at     bigint  NOT NULL,
     last_seen_at   bigint  NOT NULL,
     current_job_id text
   )`,
];

/**
 * GitHub's ids for a job's repo and its commissioner (ADR-054, ADR-063), filled
 * in from the registry and the users on record in the transaction that adds the
 * columns, and never again: later, a name on an old row may be another repo's.
 *
 * A row whose repo is revoked or no longer registered gets no repo id. If an org
 * owns it, no worker takes it and only the operator sees it.
 */
const JOB_IDENTITY_DDL = `
  DO $$ BEGIN
    IF NOT ${columnExists('corellia_jobs', 'repo_id')} THEN
      ALTER TABLE corellia_jobs ADD COLUMN repo_id text, ADD COLUMN commissioned_by_id text;
      UPDATE corellia_jobs j SET repo_id = r.github_id FROM corellia_repos r
        WHERE r.slug = j.repo AND r.org_id = j.org_id AND r.status <> 'revoked';
      UPDATE corellia_jobs j SET commissioned_by_id = ${userWithLogin('j.commissioned_by')};
    END IF;
  END $$`;

/**
 * Create the tables the queue uses: its own, the registry and envelopes that a
 * claim reads, and the log that says what a job has spent. Safe for every process
 * to run at start.
 */
export async function ensureJobSchema(pool: pg.Pool): Promise<void> {
  // One transaction each: together they would hold locks on both sides of a claim's.
  await ensureEventSchema(pool);
  await applySchema(pool, JOBS_DDL);
  await ensureControlPlaneSchema(pool);
  await applySchema(pool, [JOB_IDENTITY_DDL]);
}
