/**
 * Live streams over SSE (ADR-051 § Liveness).
 *
 * - `GET /stream` — the dashboard: a `snapshot` of every job the caller may see
 *   and the fleet, then a `job` message whenever a job's view changes and a
 *   `fleet` message every few seconds. A new `snapshot` follows when the repos
 *   the caller may see change.
 * - `GET /jobs/:jobId/stream` — one job: its events replayed from
 *   `Last-Event-ID` (or `?after=`), a `caught-up` marker, then new events live,
 *   interleaved with `job` messages when its queue state changes. Each event
 *   message's `id` is the event's `seq`, so a reconnecting client resumes
 *   exactly where it stopped.
 *
 * A subscription is opened before any replay and drained after it, skipping
 * what the replay already sent, so nothing falls between the two.
 *
 * A stream outlives the check that opened it, so it repeats that check every few
 * seconds. It closes when the session has ended, when access can no longer be
 * confirmed, or, for one job, when the caller may no longer see that job.
 */

import { Hono } from 'hono';
import { streamSSE, type SSEStreamingApi } from 'hono/streaming';

import type { IndexedEvent, ReadModel } from '../read-model/read-model.js';
import type { ApiEnv } from './auth.js';
import { requireVisibleJob, viewFor } from './authorization.js';
import type { Caller, View } from './caller.js';
import { fleetView } from './fleet-routes.js';
import { visibleJobs } from './jobs-routes.js';

const HEARTBEAT_MS = 15_000;
const FLEET_EVERY_MS = 5_000;
const SUMMARY_COALESCE_MS = 250;
const EVENT_COALESCE_MS = 100;
/** How long after access is lost a stream may still be open. */
const RECHECK_MS = 5_000;

export interface StreamOptions {
  now?: () => number;
  /** How often an open stream confirms its caller's access again. */
  recheckMs?: number;
}

export function streamRoutes(model: ReadModel, { now = Date.now, recheckMs = RECHECK_MS }: StreamOptions = {}) {
  return new Hono<ApiEnv>()
    .get('/stream', async (c) => {
      const caller = c.get('caller');
      let view = await viewFor(c);
      return streamSSE(c, async (stream) => {
        const dirty = new Set<string>();
        const unsubscribe = model.subscribeJobs((jobId) => dirty.add(jobId));
        stream.onAbort(unsubscribe);
        const send = (event: string, data: unknown) => stream.writeSSE({ event, data: JSON.stringify(data) });
        const snapshot = () => send('snapshot', { ...visibleJobs(model, view), ...fleetView(model, now(), view) });
        await snapshot();
        await pump(stream, SUMMARY_COALESCE_MS, [
          every(recheckMs, async () => {
            const next = await recheck(caller);
            if (next === null) return 'close';
            const changed = next.signature !== view.signature;
            view = next;
            if (changed) await snapshot();
          }),
          async () => {
            for (const jobId of dirty) {
              const job = model.job(jobId);
              if (job && view.seesJob(job)) await send('job', job);
            }
            dirty.clear();
          },
          every(FLEET_EVERY_MS, () => send('fleet', fleetView(model, now(), view))),
        ]);
        unsubscribe();
      });
    })
    .get('/jobs/:jobId/stream', async (c) => {
      const caller = c.get('caller');
      const { jobId } = await requireVisibleJob(c, model, c.req.param('jobId'));
      const after = resumeCursor(c.req.header('last-event-id'), c.req.query('after'));
      return streamSSE(c, async (stream) => {
        const pending: IndexedEvent[] = [];
        let jobChanged = true;
        const offEvents = model.subscribe((e) => {
          if (e.jobId === jobId) pending.push(e);
        });
        const offJobs = model.subscribeJobs((id) => {
          if (id === jobId) jobChanged = true;
        });
        const unsubscribe = () => {
          offEvents();
          offJobs();
        };
        stream.onAbort(unsubscribe);
        let sent = after;
        for (const s of model.index.events(jobId, after) ?? []) {
          await stream.writeSSE({ event: 'event', id: String(s.seq), data: JSON.stringify(s) });
          sent = s.seq;
        }
        await stream.writeSSE({ event: 'caught-up', data: JSON.stringify({ seq: sent }) });
        await pump(stream, EVENT_COALESCE_MS, [
          every(recheckMs, async () => {
            const view = await recheck(caller);
            const job = model.job(jobId);
            if (view === null || !job || !view.seesJob(job)) return 'close';
          }),
          async () => {
            while (pending.length > 0) {
              const e = pending.shift()!;
              if (e.seq <= sent) continue;
              await stream.writeSSE({ event: 'event', id: String(e.seq), data: JSON.stringify({ seq: e.seq, event: e.event }) });
              sent = e.seq;
            }
            if (jobChanged) {
              jobChanged = false;
              const job = model.job(jobId);
              if (job) await stream.writeSSE({ event: 'job', data: JSON.stringify(job) });
            }
          },
        ]);
        unsubscribe();
      });
    });
}

function resumeCursor(lastEventId: string | undefined, after: string | undefined): number {
  const n = Number(lastEventId ?? after ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** The caller's access as it stands, or null when it cannot be confirmed for any reason. */
async function recheck(caller: Caller): Promise<View | null> {
  try {
    return await caller.forRead();
  } catch {
    return null;
  }
}

/** One step of a stream's loop, told how long since the last round. `close` ends the stream. */
type Step = (elapsedMs: number) => Promise<void | 'close'>;

/** Run `step` once each time `everyMs` has passed. */
function every(everyMs: number, step: () => Promise<void | 'close'>): Step {
  let since = 0;
  return async (elapsedMs) => {
    since += elapsedMs;
    if (since < everyMs) return;
    since = 0;
    return step();
  };
}

/** Run each step in turn every `everyMs`, with a heartbeat comment every 15s, until the client goes away or a step closes the stream. */
async function pump(stream: SSEStreamingApi, everyMs: number, steps: Step[]): Promise<void> {
  const round: Step[] = [
    ...steps,
    every(HEARTBEAT_MS, async () => {
      await stream.write(': ping\n\n');
    }),
  ];
  while (!stream.aborted && !stream.closed) {
    for (const step of round) {
      if ((await step(everyMs)) === 'close') return;
    }
    await stream.sleep(everyMs);
  }
}
