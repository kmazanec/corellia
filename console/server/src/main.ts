/**
 * Control plane entrypoint (ADR-051).
 *
 * Environment:
 *   FRONT_DOOR_TOKEN        operator bearer token (required)
 *   CORELLIA_PUBLIC_URL     the https origin people open the console at; required
 *                           for GitHub sign-in anywhere but localhost
 *   CORELLIA_SECRET_KEY     32-byte key sealing stored secrets; enables GitHub
 *                           sign-in (ADR-052)
 *   GITHUB_APP_*            a host-provisioned GitHub App (ID, SLUG, CLIENT_ID,
 *                           CLIENT_SECRET, PRIVATE_KEY, WEBHOOK_SECRET); without
 *                           them the App is created from the console
 *   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_ID
 *                           let orgs pay to use the operator's model key
 *                           (ADR-063); without them no org is ever billed
 *   DATABASE_URL            the shared Postgres: event log, job queue, fleet; or
 *   CONSOLE_EVENTS_JSONL    read a local JSONL log instead (read-only; development)
 *   CONSOLE_PORT            listen port (default 8090)
 *   CONSOLE_POLL_MS         read-model poll interval (default 500; notifications
 *                           trigger a sync sooner on Postgres)
 *   CONSOLE_WEB_DIST        built SPA to serve at / (default ../web/dist, if present)
 */

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import pg from 'pg';

import { createApp } from './api/app.js';
import type { EventSource } from './events/event-source.js';
import { JsonlEventSource } from './events/jsonl-event-source.js';
import { PgEventSource } from './events/pg-event-source.js';
import { ensureJobSchema, loadDotEnv, PgEventStore, type JobQueue } from './factory.js';
import { openIdentity, type Identity } from './identity/identity.js';
import { originResolver } from './identity/public-origin.js';
import { PgNotifier } from './jobs/notifier.js';
import { PgJobQueue } from './jobs/pg-job-queue.js';
import { ReadModel } from './read-model/read-model.js';

/** How often orgs and enabled repos are re-read from GitHub, for hosts its webhooks cannot reach. */
const GITHUB_SYNC_MS = 10 * 60_000;

/** How often owed usage is sent to the billing provider. */
const BILLING_MS = 60_000;

const here = dirname(fileURLToPath(import.meta.url));
loadDotEnv(resolve(here, '../../../.env'));

const token = process.env['FRONT_DOOR_TOKEN'];
if (!token) {
  console.error('FRONT_DOOR_TOKEN is required — set it and restart');
  process.exit(1);
}

const port = Number(process.env['CONSOLE_PORT'] ?? 8090);
const pollMs = Number(process.env['CONSOLE_POLL_MS'] ?? 500);
const webDist = resolve(process.env['CONSOLE_WEB_DIST'] ?? resolve(here, '../../web/dist'));

const { source, queue, pool } = await connect();
const identity = pool ? await identityOrExit(pool) : undefined;
const model = new ReadModel(source, queue, identity?.repos);
await model.start(pollMs);
const notifier = pool ? new PgNotifier(pool, () => void model.sync().catch(() => {})) : undefined;
await notifier?.start();
if (identity) keepCurrentWithGitHub(identity);
if (identity?.billing) keepBillingCurrent(identity);

const server = new Hono().route('/', createApp({ model, token, identity, ...(queue ? { queue } : {}) }));
server.all('/api/*', (c) => c.json({ error: 'not found' }, 404));
if (existsSync(webDist)) {
  server.use('/*', serveStatic({ root: webDist }));
  server.get('*', serveStatic({ path: resolve(webDist, 'index.html') }));
}

serve({ fetch: server.fetch, port }, (info) => {
  const mode = queue ? 'postgres: log + queue + fleet' : 'read-only local log';
  console.log(`[console] control plane on :${info.port} (${mode}) — ${model.jobs().length} jobs indexed`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void (async () => {
      await notifier?.close();
      await model.stop();
      await pool?.end();
      process.exit(0);
    })();
  });
}

async function identityOrExit(pool: pg.Pool): Promise<Identity | undefined> {
  try {
    return await openIdentity({ pool, env: process.env, originOf: originResolver(process.env['CORELLIA_PUBLIC_URL']) });
  } catch (err) {
    console.error(`[console] cannot start: ${err instanceof Error ? err.message : 'identity setup failed'}`);
    process.exit(1);
  }
}

function keepCurrentWithGitHub(identity: Identity): void {
  const sync = () =>
    void identity.sync().catch((err: unknown) => {
      console.error('[console] reading orgs and repos from GitHub failed:', err instanceof Error ? err.message : 'unknown error');
    });
  sync();
  setInterval(sync, GITHUB_SYNC_MS).unref();
}

function keepBillingCurrent(identity: Identity): void {
  const catchUp = () =>
    void identity.keepBillingCurrent().catch((err: unknown) => {
      console.error('[console] keeping billing current failed:', err instanceof Error ? err.message : 'unknown error');
    });
  catchUp();
  setInterval(catchUp, BILLING_MS).unref();
}

async function connect(): Promise<{ source: EventSource; queue?: JobQueue; pool?: pg.Pool }> {
  const dbUrl = process.env['DATABASE_URL'];
  if (dbUrl) {
    const pool = new pg.Pool({ connectionString: dbUrl });
    await new PgEventStore(pool).ensureSchema();
    await ensureJobSchema(pool);
    return { source: new PgEventSource(pool), queue: new PgJobQueue(pool), pool };
  }
  const jsonl = process.env['CONSOLE_EVENTS_JSONL'];
  if (jsonl) return { source: new JsonlEventSource(resolve(jsonl)) };
  console.error('Set DATABASE_URL (shared event log and queue) or CONSOLE_EVENTS_JSONL (a local log, read-only)');
  process.exit(1);
}
