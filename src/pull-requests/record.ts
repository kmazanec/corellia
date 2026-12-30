/**
 * The factory's pull requests as a projection of the log: each one a job opened,
 * where it stood when it was last looked at, and what has been done about it.
 *
 * An event of a pull request counts only from the two jobs entitled to speak of
 * it. What the control plane saw is filed under the job that opened it, and an
 * answer comes from a revision that was queued for it.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { PullRequestRecord } from './types.js';

/** An event with the job whose run appended it: a tree's root, whichever goal the event is about. Null outside any job. */
export interface LoggedEvent {
  jobId: string | null;
  event: FactoryEvent;
}

interface Building extends PullRequestRecord {
  answers: Map<string, { outcome: Answered['outcome']; at: number; replyId: number | null }>;
}

type Answered = Extract<FactoryEvent, { type: 'review-item-answered' }>;
type Revision = PullRequestRecord['revisions'][number];

/** `owner/name` and the number, from the url of a pull request on github.com. Null for any other url. */
export function parsePullRequestUrl(url: string): { repo: string; number: number } | null {
  const [, repo, number] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,14})$/.exec(url) ?? [];
  return repo === undefined ? null : { repo, number: Number(number) };
}

/** Every pull request opened by a job in `events`, oldest first. A url opened twice is the later one's: its repo was made anew. */
export function projectPullRequests(events: Iterable<LoggedEvent>): PullRequestRecord[] {
  const records = new Map<string, Building>();
  const revisions = new Map<string, { of: Building; revision: Revision }>();
  for (const { jobId, event: e } of events) {
    switch (e.type) {
      case 'pr-opened': {
        if (jobId === null) break;
        const record = opened(jobId, e);
        records.delete(e.url);
        if (record !== null) records.set(e.url, record);
        break;
      }
      case 'pr-standing-changed':
      case 'pr-revision-queued':
      case 'pr-directed':
      case 'pr-concluded': {
        const record = records.get(e.url);
        if (record?.pullRequest.openedBy !== e.goalId) break;
        const revision = seen(record, e);
        if (revision !== null) revisions.set(revision.jobId, { of: record, revision });
        break;
      }
      case 'review-item-answered': {
        const by = revisions.get(jobId ?? '');
        if (by?.of.pullRequest.url !== e.url) break;
        by.of.answers.set(e.item, { outcome: e.outcome, at: e.at, replyId: e.replyId ?? null });
        if (e.outcome === 'done') by.revision.pushed = true;
        break;
      }
      case 'branch-pushed': {
        const by = revisions.get(jobId ?? '');
        if (by?.of.pullRequest.branch === e.branch) by.revision.pushed = true;
        break;
      }
    }
  }
  return [...records.values()];
}

function opened(openedBy: string, { at, url, branch }: Extract<FactoryEvent, { type: 'pr-opened' }>): Building | null {
  const place = parsePullRequestUrl(url);
  if (place === null) return null;
  return {
    pullRequest: { openedBy, url, number: place.number, branch },
    openedAt: at,
    standing: null,
    revisions: [],
    answers: new Map(),
    directed: null,
    allowedUsd: 0,
    conclusion: null,
  };
}

/** Take in one thing the control plane recorded; gives the revision when that is what it was. */
function seen(
  record: Building,
  e: Extract<FactoryEvent, { type: 'pr-standing-changed' | 'pr-revision-queued' | 'pr-directed' | 'pr-concluded' }>,
): Revision | null {
  switch (e.type) {
    case 'pr-standing-changed':
      record.standing = { is: e.standing, reason: e.reason, headSha: e.headSha, since: e.at };
      // Only an open pull request stands anywhere, so a closed one has been reopened.
      if (record.conclusion?.is === 'closed') record.conclusion = null;
      return null;
    case 'pr-revision-queued': {
      const { jobId, round, items, headSha, at } = e;
      const revision = { jobId, round, items, headSha, at, pushed: false };
      record.revisions.push(revision);
      return revision;
    }
    case 'pr-directed':
      record.directed = { action: e.action, by: e.by, at: e.at };
      record.allowedUsd += e.allowUsd ?? 0;
      return null;
    case 'pr-concluded':
      record.conclusion = { is: e.conclusion, at: e.at, by: e.by ?? null, sha: e.sha ?? null, reason: e.reason ?? null };
      return null;
  }
}
