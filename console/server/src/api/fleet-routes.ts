/**
 * The fleet: registered workers and the repos they serve (ADR-051). A worker
 * is alive while it keeps heartbeating; a repo can take commissions while
 * some registered worker serves it.
 *
 * Workers are shared between orgs, so what a caller is shown of one is cut to
 * what they may see: the repos they can read, and the job it is running only if
 * that job is theirs to see. A worker busy with someone else's job looks idle.
 */

import { createRoute, z } from '@hono/zod-openapi';

import type { RepoPermission } from '../db/schema.js';
import type { ReadModel } from '../read-model/read-model.js';
import { viewFor } from './authorization.js';
import type { View } from './caller.js';
import { refusals, RepoView, WorkerView } from './schemas.js';
import { apiRouter } from './wire.js';

/** A worker unseen for this long is shown as not alive. */
export const WORKER_STALE_MS = 60_000;

const listWorkers = createRoute({
  method: 'get',
  path: '/workers',
  tags: ['fleet'],
  summary: 'Registered workers that serve a repo the caller may see',
  responses: { 401: refusals[401], 503: refusals[503], 200: { content: { 'application/json': { schema: z.object({ workers: z.array(WorkerView) }) } }, description: 'Workers' } },
});

const listRepos = createRoute({
  method: 'get',
  path: '/repos',
  tags: ['fleet'],
  summary: 'Repos some registered worker serves and the caller may see',
  responses: { 401: refusals[401], 503: refusals[503], 200: { content: { 'application/json': { schema: z.object({ repos: z.array(RepoView) }) } }, description: 'Repos' } },
});

interface RepoRow {
  repo: string;
  workers: number;
  alive: number;
  busy: number;
  permission?: RepoPermission;
}

export function fleetView(model: ReadModel, now: number, view: View) {
  const workers = model
    .workers()
    .map((w) => ({
      ...w,
      repos: w.repos.filter((repo) => view.seesRepo(repo)),
      currentJobId: seesJobId(model, view, w.currentJobId) ? w.currentJobId : null,
      alive: now - w.lastSeenAt < WORKER_STALE_MS,
    }))
    .filter((w) => w.repos.length > 0 || view.factoryAdmin);
  const byRepo = new Map<string, RepoRow>();
  for (const w of workers) {
    for (const repo of w.repos) {
      const permission = view.grantOn(repo)?.permission;
      const r = byRepo.get(repo) ?? { repo, workers: 0, alive: 0, busy: 0, ...(permission ? { permission } : {}) };
      r.workers += 1;
      if (w.alive) r.alive += 1;
      if (w.currentJobId) r.busy += 1;
      byRepo.set(repo, r);
    }
  }
  return { workers, repos: [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo)) };
}

function seesJobId(model: ReadModel, view: View, jobId: string | null): boolean {
  if (jobId === null || view.factoryAdmin) return true;
  const job = model.job(jobId);
  return job !== undefined && view.seesJob(job);
}

export function fleetRoutes(model: ReadModel, now: () => number = Date.now) {
  return apiRouter()
    .openapi(listWorkers, async (c) => c.json({ workers: fleetView(model, now(), await viewFor(c)).workers }, 200))
    .openapi(listRepos, async (c) => c.json({ repos: fleetView(model, now(), await viewFor(c)).repos }, 200));
}
