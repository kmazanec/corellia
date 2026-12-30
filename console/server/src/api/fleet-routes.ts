/**
 * The fleet: registered workers and the repos they serve (ADR-051), with every
 * repo in the registry whether or not a worker serves it yet. A worker is alive
 * while it keeps heartbeating.
 *
 * Workers are shared between orgs, so what a caller is shown of one is cut to
 * what they may see: the repos they can read, and the job it is running only if
 * that job is theirs to see. A worker busy with someone else's job looks idle.
 */

import { createRoute, z } from '@hono/zod-openapi';

import type { RepoPermission } from '../db/schema.js';
import { ANY_REPO } from '../factory.js';
import type { ReadModel } from '../read-model/read-model.js';
import type { RegisteredRepo } from '../settings/repo-registry.js';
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
  summary: 'Repos in the registry, or served by a pinned worker, that the caller may see',
  responses: { 401: refusals[401], 503: refusals[503], 200: { content: { 'application/json': { schema: z.object({ repos: z.array(RepoView) }) } }, description: 'Repos' } },
});

interface RepoRow {
  repo: string;
  workers: number;
  alive: number;
  busy: number;
  permission?: RepoPermission;
  registration?: Pick<RegisteredRepo, 'orgId' | 'status' | 'defaultBranch' | 'ceilingUsd'>;
}

export function fleetView(model: ReadModel, now: number, view: View) {
  const registered = model.repos().filter((r) => view.seesRegistration(r));
  const workers = model
    .workers()
    .map((w) => ({
      ...w,
      repos: spelledOut(w.repos, model.repos()).filter((repo) => view.seesRepo(repo)),
      currentJobId: seesJobId(model, view, w.currentJobId) ? w.currentJobId : null,
      alive: now - w.lastSeenAt < WORKER_STALE_MS,
    }))
    .filter((w) => w.repos.length > 0 || view.factoryAdmin);
  const registrations = new Map(registered.map((r) => [r.slug, r]));
  const slugs = new Set([...registrations.keys(), ...workers.flatMap((w) => w.repos)]);
  const repos = [...slugs]
    .sort((a, b) => a.localeCompare(b))
    .map((repo) => repoRow(repo, workers.filter((w) => w.repos.includes(repo)), registrations.get(repo), view));
  return { workers, repos };
}

/** A worker that takes any registered repo is shown with their names. */
function spelledOut(repos: readonly string[], registered: readonly RegisteredRepo[]): string[] {
  if (!repos.includes(ANY_REPO)) return [...repos];
  return [...new Set([...repos.filter((r) => r !== ANY_REPO), ...registered.map((r) => r.slug)])];
}

function repoRow(repo: string, workers: readonly { alive: boolean; currentJobId: string | null }[], registered: RegisteredRepo | undefined, view: View): RepoRow {
  const permission = (registered === undefined ? view.grantOn(repo) : view.grantFor({ repoId: registered.githubId, orgId: registered.orgId }))?.permission;
  return {
    repo,
    workers: workers.length,
    alive: workers.filter((w) => w.alive).length,
    busy: workers.filter((w) => w.currentJobId !== null).length,
    ...(permission === undefined ? {} : { permission }),
    ...(registered === undefined
      ? {}
      : { registration: { orgId: registered.orgId, status: registered.status, defaultBranch: registered.defaultBranch, ceilingUsd: registered.ceilingUsd } }),
  };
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
