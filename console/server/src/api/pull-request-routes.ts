/**
 * The pull requests the factory opened (ADR-066): where each stands, what was done
 * about it, and what a person can tell the factory to do. A pull request is seen
 * by whoever may see the job that opened it, and directed by whoever may write to
 * its repo.
 */

import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';

import type { PullRequestRecord } from '../factory.js';
import { repoKey } from '../identity/repo-slug.js';
import type { PullRequestDirections, Told } from '../pull-requests/pull-request-directions.js';
import type { ReadModel } from '../read-model/read-model.js';
import { actorOf } from './actor.js';
import type { ApiEnv } from './auth.js';
import { refuse, requireSteerableJob, requireVisibleJob, seesSpend, viewFor } from './authorization.js';
import { PullRequest, PullRequestNumber, ResumePullRequestRequest, RevisionInFull } from './pull-request-schemas.js';
import { itemsOf, pullRequestView, repoOf } from './pull-request-view.js';
import { ErrorBody, JobId, refusals } from './schemas.js';
import { apiRouter } from './wire.js';

const PAGE = 200;

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });
const onePullRequest = z.object({ pullRequest: PullRequest });
const oneOfAJob = z.object({ jobId: JobId, number: PullRequestNumber });
const ended = json(ErrorBody, 'The pull request has ended');

const list = createRoute({
  method: 'get',
  path: '/pull-requests',
  tags: ['pull requests'],
  summary: 'The pull requests the factory opened, open ones first, then by when something last happened to them',
  request: { query: z.object({ repo: z.string().max(201).optional().openapi({ description: 'Only those on this repo, `owner/name`' }) }) },
  responses: { 200: json(z.object({ pullRequests: z.array(PullRequest) }), `At most ${PAGE} of those the caller may see`), ...refusals },
});

const ofJob = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/pull-requests',
  tags: ['pull requests'],
  summary: 'The pull requests a job opened, and the one it revises',
  request: { params: z.object({ jobId: JobId }) },
  responses: {
    200: json(z.object({ opened: z.array(PullRequest), revision: RevisionInFull.nullable() }), '`revision` is null for a job that is not a revision'),
    ...refusals,
  },
});

const stop = createRoute({
  method: 'post',
  path: '/jobs/{jobId}/pull-requests/{number}/stop',
  tags: ['pull requests'],
  summary: 'Have the factory leave a pull request alone; a revision that has not started is withdrawn, and one that is running stops before it pushes or answers. Name the job that opened it',
  request: { params: oneOfAJob },
  responses: { 200: json(onePullRequest, 'Stopped'), ...refusals, 409: ended },
});

const resume = createRoute({
  method: 'post',
  path: '/jobs/{jobId}/pull-requests/{number}/resume',
  tags: ['pull requests'],
  summary: 'Have the factory go on with a pull request, with more to spend if dollars are given. Name the job that opened it',
  request: { params: oneOfAJob, body: { content: { 'application/json': { schema: ResumePullRequestRequest } }, required: true } },
  responses: { 200: json(onePullRequest, 'Resumed'), ...refusals, 409: ended, 422: json(ErrorBody, 'Its repo or a spend cap does not allow this') },
});

export function pullRequestRoutes(model: ReadModel, directions: PullRequestDirections | undefined) {
  const noDatabase = { error: 'telling the factory about a pull request needs the shared Postgres (DATABASE_URL)' };

  return apiRouter()
    .openapi(list, async (c) => {
      const view = await viewFor(c);
      const { repo } = c.req.valid('query');
      const shown = model.pullRequests.all().filter((record) => {
        const job = model.job(record.pullRequest.openedBy);
        return job !== undefined && view.seesJob(job) && (repo === undefined || repoKey(repoOf(record, model)) === repoKey(repo));
      });
      return c.json({ pullRequests: shown.sort(openFirst).slice(0, PAGE).map((record) => pullRequestView(record, model)) }, 200);
    })
    .openapi(ofJob, async (c) => {
      const { jobId } = await requireVisibleJob(c, model, c.req.valid('param').jobId);
      const all = model.pullRequests.all();
      const opened = all.filter((r) => r.pullRequest.openedBy === jobId).map((r) => pullRequestView(r, model));
      return c.json({ opened, revision: revisionBy(jobId, all, model) }, 200);
    })
    .openapi(stop, async (c) => {
      if (!directions) return c.json(noDatabase, 503);
      const { url, openedBy } = await requireSteerable(c, model, c.req.valid('param'));
      const told = await directions.stop(url, actorOf(c));
      if (!told.ok) return c.json({ error: told.message }, told.error === 'not-found' ? 404 : 409);
      return c.json(await afterwards(model, openedBy, url), 200);
    })
    .openapi(resume, async (c) => {
      if (!directions) return c.json(noDatabase, 503);
      const { url, openedBy, orgId } = await requireSteerable(c, model, c.req.valid('param'));
      const { allowUsd } = c.req.valid('json');
      const told = await directions.resume(url, { by: actorOf(c), byId: c.get('caller').user?.id ?? null, allowUsd, seesSpend: orgId === null || (await seesSpend(c, orgId)) });
      if (!told.ok) return c.json({ error: told.message }, statusOf(told));
      return c.json(await afterwards(model, openedBy, url), 200);
    });
}

const statusOf = ({ error }: Extract<Told, { ok: false }>) => ({ 'not-found': 404, ended: 409, refused: 422 } as const)[error];

/** The pull request a job opened, for a caller who may write to its repo. */
async function requireSteerable(c: Context<ApiEnv>, model: ReadModel, { jobId, number }: z.infer<typeof oneOfAJob>): Promise<{ url: string; openedBy: string; orgId: string | null }> {
  const { queue } = await requireSteerableJob(c, model, jobId);
  const url = model.pullRequests.all().find(({ pullRequest: p }) => p.openedBy === jobId && p.number === number)?.pullRequest.url;
  return url === undefined ? refuse(404, `job ${jobId} opened no pull request ${number}`) : { url, openedBy: jobId, orgId: queue?.orgId ?? null };
}

/** The pull request as the console shows it once what was just recorded is in. */
async function afterwards(model: ReadModel, openedBy: string, url: string): Promise<z.infer<typeof onePullRequest>> {
  await model.sync();
  const record = model.pullRequests.all().find(({ pullRequest: p }) => p.openedBy === openedBy && p.url === url)!;
  return { pullRequest: pullRequestView(record, model) };
}

/** What the job was given to deal with on the pull request it revises. */
function revisionBy(jobId: string, all: readonly PullRequestRecord[], model: ReadModel): z.infer<typeof RevisionInFull> | null {
  for (const record of all) {
    const revision = record.revisions.find((r) => r.jobId === jobId);
    if (revision !== undefined) return { pullRequest: pullRequestView(record, model), round: revision.round, items: itemsOf(revision, record.pullRequest.url, model) };
  }
  return null;
}

function openFirst(a: PullRequestRecord, b: PullRequestRecord): number {
  return Number(a.conclusion !== null) - Number(b.conclusion !== null) || lastMoved(b) - lastMoved(a);
}

/** When something last happened to it. */
function lastMoved({ openedAt, standing, revisions, directed, conclusion }: PullRequestRecord): number {
  return conclusion?.at ?? Math.max(openedAt, standing?.since ?? 0, revisions.at(-1)?.at ?? 0, directed?.at ?? 0);
}
