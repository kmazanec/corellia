/** One of the factory's pull requests, put together for the API from what the read-model holds of it and its jobs. */

import type { z } from '@hono/zod-openapi';

import { parsePullRequestUrl, quotedText, type PullRequestRecord, type ReviewItem } from '../factory.js';
import { ceilingOf } from '../pull-requests/known-pull-request.js';
import type { JobStatus, JobView } from '../read-model/job-view.js';
import type { ReadModel } from '../read-model/read-model.js';
import type { PullRequest, RevisionInFull } from './pull-request-schemas.js';

type Shown = z.infer<typeof PullRequest>;
type Item = z.infer<typeof RevisionInFull>['items'][number];

/** The most sent of one thing a revision was given, which is all of one that the factory quoted; of one answer; and of anything that takes one line. */
const TEXT_CHARS = 10_000;
const ANSWER_CHARS = 2_000;
const LINE_CHARS = 500;

const UNDER_WAY: ReadonlySet<JobStatus> = new Set(['queued', 'running', 'parked']);

export function pullRequestView(record: PullRequestRecord, model: ReadModel): Shown {
  const { openedBy, url, number, branch } = record.pullRequest;
  const { standing, conclusion, directed, openedAt } = record;
  const origin = model.job(openedBy);
  return {
    url,
    number,
    repo: repoOf(record, model),
    branch: line(branch),
    title: line(origin?.title ?? openedBy),
    openedBy,
    openedAt,
    beingWritten: origin !== undefined && UNDER_WAY.has(origin.status),
    standing: standing === null || conclusion !== null ? null : { is: standing.is, reason: line(standing.reason), since: standing.since },
    ended: conclusion === null ? null : { as: conclusion.is, by: conclusion.by, at: conclusion.at, reason: conclusion.reason === null ? null : line(conclusion.reason) },
    revisions: record.revisions.map((revision) => {
      const { jobId, round, at } = revision;
      const job = model.job(jobId);
      const items = itemsOf(revision, url, model).map(({ id, kind, by, check, outcome }) => ({ id, kind, by, check, outcome }));
      return { jobId, round, status: job?.status ?? null, costUsd: job?.costUsd ?? null, queuedAt: at, items };
    }),
    directed: directed === null ? null : { ...directed, by: line(directed.by) },
    money: money(record, model),
    unwatched: whyUnwatched(origin, model),
  };
}

/** The repo by the name it has now, as far as is known. */
export function repoOf({ pullRequest: { openedBy, url } }: PullRequestRecord, model: ReadModel): string {
  return model.job(openedBy)?.queue?.repo ?? parsePullRequestUrl(url)!.repo;
}

/** Everything a revision was given, in the order the log has it, with its answer to each. */
export function itemsOf({ jobId, items: ids }: PullRequestRecord['revisions'][number], url: string, model: ReadModel): Item[] {
  const given = new Map(givenTo(jobId, model).map((item) => [item.id, item]));
  const answers = model.pullRequests.answers(jobId, url);
  return ids.map((id) => {
    const item = given.get(id);
    const answer = answers.get(id);
    return {
      id: line(id),
      kind: item?.kind ?? kindOf(id),
      by: item?.kind === 'comment' ? line(item.by) : null,
      check: item?.kind === 'check' ? line(item.name) : null,
      path: item?.kind === 'comment' && item.path !== undefined ? line(item.path) : null,
      line: item?.kind === 'comment' ? (item.line ?? null) : null,
      text: item === undefined ? null : cut(quotedText(item.text), TEXT_CHARS),
      outcome: answer?.outcome ?? null,
      answer: answer === undefined ? null : { text: cut(answer.text, ANSWER_CHARS), at: answer.at, sha: answer.sha ?? null },
    };
  });
}

/** The items in a revision's commission: on the queue from when it is queued, and in the log once it has begun. */
function givenTo(jobId: string, model: ReadModel): ReviewItem[] {
  const spec = (model.commission(jobId)?.spec ?? model.index.goal(jobId, jobId)?.goal?.spec) as { items?: ReviewItem[] } | null | undefined;
  return Array.isArray(spec?.items) ? spec.items : [];
}

const kindOf = (id: string): Item['kind'] => (id === 'conflict' ? 'conflict' : id.startsWith('check-') ? 'check' : 'comment');

/** What its jobs may spend between them, and have. The watch goes by the same sum when it decides whether there is enough for a revision. */
function money({ pullRequest: { openedBy }, revisions, allowedUsd: added }: PullRequestRecord, model: ReadModel): Shown['money'] {
  const named = model.commission(openedBy)?.spendCeilingUsd ?? model.index.goal(openedBy, openedBy)?.goal?.spendCeilingUsd;
  const ceilingUsd = ceilingOf(model.kind(openedBy), named);
  const spentUsd = [openedBy, ...revisions.map((r) => r.jobId)].reduce((sum, jobId) => sum + model.index.debitedUsd(jobId), 0);
  if (ceilingUsd === null) return { allowedUsd: null, spentUsd, leftUsd: null };
  const allowedUsd = ceilingUsd + added;
  return { allowedUsd, spentUsd, leftUsd: Math.max(0, allowedUsd - spentUsd) };
}

/** A log read without its database says nothing of the repo. */
function whyUnwatched(origin: JobView | undefined, model: ReadModel): Shown['unwatched'] {
  const queue = origin?.queue;
  if (!queue) return null;
  const repo = model.repos().find((r) => r.githubId === queue.repoId && (queue.orgId === null || r.orgId === queue.orgId));
  if (repo?.status !== 'ready') return 'repo-not-enabled';
  return repo.followPullRequests ? null : 'not-followed';
}

const line = (text: string): string => cut(text, LINE_CHARS);
const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max)}…`);
