/**
 * Live streams over SSE (ADR-051 § Liveness).
 *
 * - `GET /stream` — the dashboard: a `snapshot` of every job the caller may see
 *   and the fleet, then a `job` message whenever a job's view changes and a
 *   `fleet` message every few seconds. A new `snapshot` follows when the repos
 *   the caller may see change.
 * - `GET /jobs/:jobId/stream` — one job: its events replayed, a `caught-up`
 *   marker, then new events live, interleaved with `job` messages when its queue
 *   state changes. Each event message's `id` is the event's `seq`, and a client
 *   that reconnects with it as `Last-Event-ID` (or `?after=`) is sent what came
 *   since.
 *
 * A large event goes out cut down ({@link wireEvent}), and says so.
 *
 * An event can appear in the log a moment after others with a higher `seq`. It is
 * sent when it appears, and a resumed stream starts {@link LATE_WINDOW} early for
 * the sake of any that did so while the client was away. So a client orders
 * events by `seq`, and drops one it has.
 *
 * What follows the replay is read from the job's own list of arrivals. The place
 * in that list is taken in the same step as the replay is read, so no event falls
 * between the two or is in both, and it is all a stream keeps for a client that is
 * behind ({@link liveStream}).
 *
 * A stream outlives the check that opened it, so it repeats that check every few
 * seconds. It closes when the session has ended, when access can no longer be
 * confirmed, or, for one job, when the caller may no longer see that job.
 */

import { Hono } from 'hono';

import { LATE_WINDOW, type StoredEvent } from '../events/event-source.js';
import { wireEvent } from '../events/wire-event.js';
import type { ReadModel } from '../read-model/read-model.js';
import type { ApiEnv } from './auth.js';
import { requireVisibleJob, viewFor } from './authorization.js';
import type { Caller, View } from './caller.js';
import { fleetView } from './fleet-routes.js';
import { visibleJobs } from './jobs-routes.js';
import { every, liveStream, whileItLasts } from './live-stream.js';

const FLEET_EVERY_MS = 5_000;
const SUMMARY_COALESCE_MS = 250;
const EVENT_COALESCE_MS = 100;
/** How long after access is lost a stream may still send something new. */
const RECHECK_MS = 5_000;

export interface StreamOptions {
  now?: () => number;
  /** How often an open stream confirms its caller's access again. */
  recheckMs?: number;
  /** How long a client may leave a stream unread. */
  stallMs?: number;
}

export function streamRoutes(model: ReadModel, { now = Date.now, recheckMs = RECHECK_MS, stallMs }: StreamOptions = {}) {
  return new Hono<ApiEnv>()
    .get('/stream', async (c) => {
      const caller = c.get('caller');
      let view = await viewFor(c);
      return liveStream(c, { everyMs: SUMMARY_COALESCE_MS, stallMs }, (live) => {
        const dirty = new Set<string>();
        let snapshotDue = true;
        return {
          release: model.subscribeJobs((jobId) => dirty.add(jobId)),
          steps: [
            every(recheckMs, async () => {
              const next = await recheck(caller);
              if (next === null) return 'close';
              if (next.signature !== view.signature) snapshotDue = true;
              view = next;
            }),
            async () => {
              if (!snapshotDue) return;
              snapshotDue = false;
              dirty.clear();
              await live.send('snapshot', { ...visibleJobs(model, view), ...fleetView(model, now(), view) });
            },
            () =>
              whileItLasts(live, async () => {
                const [jobId] = dirty;
                if (jobId === undefined) return 'done';
                // Before it is sent, so that a change made meanwhile counts as another.
                dirty.delete(jobId);
                const job = model.job(jobId);
                if (job && view.seesJob(job)) await live.send('job', job);
              }),
            every(FLEET_EVERY_MS, () => live.send('fleet', fleetView(model, now(), view))),
          ],
        };
      });
    })
    .get('/jobs/:jobId/stream', async (c) => {
      const caller = c.get('caller');
      const { jobId } = await requireVisibleJob(c, model, c.req.param('jobId'));
      const after = resumeCursor(c.req.header('last-event-id'), c.req.query('after'));
      return liveStream(c, { everyMs: EVENT_COALESCE_MS, stallMs }, (live) => {
        const { index } = model;
        const sendEvent = (stored: StoredEvent) => live.send('event', wireEvent(stored), stored.seq);
        let replay = index.events(jobId, after - LATE_WINDOW - 1) ?? [];
        let replayed = 0;
        let arrived = index.arrivals(jobId).length;
        let caughtUp = false;
        let jobChanged = true;
        return {
          release: model.subscribeJobs((id) => {
            if (id === jobId) jobChanged = true;
          }),
          steps: [
            every(recheckMs, async () => {
              const view = await recheck(caller);
              const job = model.job(jobId);
              if (view === null || !job || !view.seesJob(job)) return 'close';
            }),
            () =>
              whileItLasts(live, async () => {
                if (replayed < replay.length) return sendEvent(replay[replayed++]!);
                if (!caughtUp) {
                  const seq = Math.max(after, replay.at(-1)?.seq ?? 0);
                  caughtUp = true;
                  replay = [];
                  return live.send('caught-up', { seq });
                }
                const next = index.arrivals(jobId)[arrived];
                if (next === undefined) return 'done';
                arrived++;
                await sendEvent(next);
              }),
            async () => {
              if (!jobChanged) return;
              jobChanged = false;
              const job = model.job(jobId);
              if (job) await live.send('job', job);
            },
          ],
        };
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
