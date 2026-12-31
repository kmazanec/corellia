/**
 * The repo registry (ADR-054): which repos the factory works on, and what their
 * jobs may do. Enabling one takes an admin of the repo and of its org, because
 * its jobs spend the org's model key; after that an admin of the repo runs it.
 *
 * Declared scripts are code a worker executes, so they are set here, by a repo
 * admin, and nowhere else: a commission cannot bring its own.
 */

import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';

import type { Identity } from '../identity/identity.js';
import type { ReadModel } from '../read-model/read-model.js';
import { GitHubUnavailable } from '../settings/github-repos.js';
import type { RegisteredRepo as Registered, RepoSettingsChange } from '../settings/repo-registry.js';
import { stackWarning } from '../settings/stack.js';
import { actorOf } from './actor.js';
import type { ApiEnv } from './auth.js';
import { refuse, requireRegisteredRepo, requireRepoOwner, viewFor } from './authorization.js';
import { coveringOrg } from './commissioner.js';
import { ErrorBody, refusals } from './schemas.js';
import { AvailableRepo, ConfigureRepoRequest, EnableRepoRequest, RegisteredRepo } from './settings-schemas.js';
import { apiRouter, wire } from './wire.js';

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });
const repoBody = json(z.object({ repo: RegisteredRepo }), 'The repo as it now stands');
const impossible = json(ErrorBody, 'The request cannot be applied to this repo');

const params = z.object({
  owner: z.string().min(1).max(100).openapi({ param: { name: 'owner', in: 'path' } }),
  name: z.string().min(1).max(100).openapi({ param: { name: 'name', in: 'path' } }),
});

const available = createRoute({
  method: 'get',
  path: '/repos/available',
  tags: ['repos'],
  summary: 'Repos the caller can reach through the App that are not taking jobs. Empty for the operator token, which has no GitHub account',
  responses: { 200: json(z.object({ repos: z.array(AvailableRepo) }), 'Repos'), 401: refusals[401], 503: refusals[503] },
});

const enable = createRoute({
  method: 'post',
  path: '/repos',
  tags: ['repos'],
  summary: 'Start taking jobs for a repo the App is installed on. One enabled before keeps its settings',
  request: { body: { content: { 'application/json': { schema: EnableRepoRequest } }, required: true } },
  responses: { 200: repoBody, ...refusals, 422: impossible },
});

const read = createRoute({
  method: 'get',
  path: '/repos/{owner}/{name}',
  tags: ['repos'],
  summary: "A registered repo's status and settings",
  request: { params },
  responses: { 200: repoBody, ...refusals },
});

const configure = createRoute({
  method: 'patch',
  path: '/repos/{owner}/{name}',
  tags: ['repos'],
  summary: "Change a repo's settings. What is left out stays as it is",
  request: { params, body: { content: { 'application/json': { schema: ConfigureRepoRequest } }, required: true } },
  responses: { 200: repoBody, ...refusals, 422: impossible },
});

const disable = createRoute({
  method: 'post',
  path: '/repos/{owner}/{name}/disable',
  tags: ['repos'],
  summary: 'Stop taking jobs. Running jobs finish; queued ones wait until the repo is enabled again',
  request: { params },
  responses: { 200: repoBody, ...refusals },
});

const remove = createRoute({
  method: 'delete',
  path: '/repos/{owner}/{name}',
  tags: ['repos'],
  summary: 'Forget a repo: its settings go, waiting jobs end, and workers delete their clones of it. What it did stays on record. Refused while a job runs on it',
  request: { params },
  responses: { 204: { description: 'Removed' }, ...refusals, 409: json(ErrorBody, 'A job is running on it') },
});

const sync = createRoute({
  method: 'post',
  path: '/repos/{owner}/{name}/sync',
  tags: ['repos'],
  summary: "Read the repo's org again from GitHub: names, default branches, and what the App still covers",
  request: { params },
  responses: { 200: repoBody, ...refusals },
});

export function repoRoutes(model: ReadModel, identity: Identity | undefined) {
  const settings = () => identity ?? refuse(503, 'enabling repos needs DATABASE_URL and CORELLIA_SECRET_KEY on the host');

  /** The repo the path names, for a caller with `need` on it. */
  const named = (c: Context<ApiEnv>, { owner, name }: z.infer<typeof params>, need: 'read' | 'admin') =>
    requireRegisteredRepo(c, settings().repos, `${owner}/${name}`, need);

  /** Show a changed repo everywhere the console lists repos, and answer with it. */
  const settle = async (repo: Registered | null) => {
    await model.sync();
    return { repo: shown(repo ?? refuse(404, 'the repo is no longer registered')) };
  };

  return apiRouter()
    .openapi(available, async (c) => {
      const { grants } = await viewFor(c);
      const registered = await settings().repos.list();
      const inUse = new Set(registered.filter((r) => r.status !== 'disabled' && r.status !== 'revoked').map((r) => `${r.orgId}:${r.githubId}`));
      const repos = grants
        .filter((g) => !inUse.has(`${g.orgId}:${g.repoId}`))
        .map(({ repo, orgId, permission }) => ({ repo, orgId, permission }))
        .sort((a, b) => a.repo.localeCompare(b.repo));
      return c.json({ repos }, 200);
    })
    .openapi(enable, async (c) => {
      const { repo } = c.req.valid('json');
      await requireRepoOwner(c, repo);
      const org = await coveringOrg(repo, settings());
      const enabled = org === null ? null : await settings().repos.enable(org, repo, actorOf(c)).catch(unavailable);
      return c.json(await settle(enabled ?? refuse(422, `the App is not installed on ${repo}`)), 200);
    })
    .openapi(read, async (c) => c.json({ repo: shown(await named(c, c.req.valid('param'), 'read')) }, 200))
    .openapi(configure, async (c) => {
      const { slug, orgId } = await named(c, c.req.valid('param'), 'admin');
      // Parsed from JSON, where a member is either there or not: never present and undefined.
      const change = c.req.valid('json') as RepoSettingsChange;
      const result = await settings().repos.configure(slug, change, actorOf(c));
      if (result !== null && 'problem' in result) return c.json({ error: result.problem }, 422);
      if (change.defaultBranch !== null) return c.json(await settle(result?.repo ?? null), 200);
      // The branch to follow is GitHub's to name. If it cannot be asked, the next periodic sync finds it.
      await settings().repos.sync(orgId).catch(() => {});
      return c.json(await settle(await settings().repos.find(slug)), 200);
    })
    .openapi(disable, async (c) => {
      const { slug } = await named(c, c.req.valid('param'), 'admin');
      return c.json(await settle(await settings().repos.disable(slug, actorOf(c))), 200);
    })
    .openapi(remove, async (c) => {
      const repo = await named(c, c.req.valid('param'), 'admin');
      const removal = await settings().repos.remove(repo, actorOf(c));
      if (removal.outcome === 'not-registered') return refuse(404, `${repo.slug} is not enabled`);
      if (removal.outcome === 'busy') return refuse(409, stillRunning(repo.slug, removal.running));
      await model.sync();
      return c.body(null, 204);
    })
    .openapi(sync, async (c) => {
      const { githubId, orgId } = await named(c, c.req.valid('param'), 'admin');
      await settings().installations.sync().catch(() => refuse(503, GITHUB_SILENT));
      await settings().repos.sync(orgId).catch(unavailable);
      return c.json(await settle((await settings().repos.list()).find((r) => r.githubId === githubId) ?? null), 200);
    });
}

const stillRunning = (slug: string, jobs: number): string =>
  `${slug} cannot be removed while ${jobs === 1 ? 'a job is' : `${jobs} jobs are`} running on it. ` +
  `Disable it so that no other job starts, and remove it once ${jobs === 1 ? 'that one has' : 'those have'} finished`;

const GITHUB_SILENT = 'GitHub could not be asked about this repo; try again shortly';

const unavailable = (err: unknown): never => {
  if (err instanceof GitHubUnavailable) return refuse(503, GITHUB_SILENT);
  throw err;
};

const shown = (repo: Registered): z.infer<typeof RegisteredRepo> =>
  wire(RegisteredRepo, {
    slug: repo.slug,
    orgId: repo.orgId,
    status: repo.status,
    enabledBy: repo.enabledBy,
    defaultBranch: repo.defaultBranch,
    defaultBranchPinned: repo.defaultBranchPinned,
    ceilingUsd: repo.ceilingUsd,
    stack: repo.stack,
    stackWarning: stackWarning(repo.stack),
    declaredScripts: repo.declaredScripts,
    declaredCaptures: repo.declaredCaptures,
    followPullRequests: repo.followPullRequests,
    configuredBy: repo.configuredBy,
    configuredAt: repo.configuredAt,
    lastSyncedAt: repo.lastSyncedAt,
    lastError: repo.lastError,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  });
