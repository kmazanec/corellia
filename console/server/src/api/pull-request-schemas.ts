/**
 * The pull requests the factory opened, as the API shows them (ADR-066).
 *
 * What a reviewer wrote, what a check printed, and what a check is called come
 * from outside the factory. They go out as plain text, cut to a length, for
 * whoever shows them to show as text.
 */

import { z } from '@hono/zod-openapi';

import { JobStatus } from './schemas.js';

const at = z.number().int();

const ItemOutcome = z.enum(['done', 'answered', 'declined', 'out-of-scope']).openapi('ReviewItemOutcome', {
  description: '`answered`: it asked something, and was told. `out-of-scope`: it asks for more than the pull request was commissioned for',
});

const ItemOutline = z
  .object({
    id: z.string(),
    kind: z.enum(['comment', 'check', 'conflict']),
    by: z.string().nullable().openapi({ description: "A comment's author" }),
    check: z.string().nullable().openapi({ description: 'The name of a check that failed' }),
    outcome: ItemOutcome.nullable().openapi({ description: 'What the revision did about it; null while it has not said' }),
  })
  .openapi('ReviewItemOutline');

const Item = ItemOutline.extend({
  path: z.string().nullable(),
  line: z.number().int().nullable(),
  text: z.string().nullable().openapi({ description: 'What was written or printed; null when the factory no longer has it' }),
  answer: z.object({ text: z.string(), at, sha: z.string().nullable().openapi({ description: 'The commit that deals with it' }) }).nullable(),
}).openapi('ReviewItem');

const Revision = z
  .object({
    jobId: z.string(),
    round: z.number().int(),
    status: JobStatus.nullable().openapi({ description: 'Null when nothing is known of its job' }),
    costUsd: z.number().nullable(),
    queuedAt: at,
    items: z.array(ItemOutline).openapi({ description: 'What it was given to deal with' }),
  })
  .openapi('PullRequestRevision');

export const PullRequest = z
  .object({
    url: z.string(),
    number: z.number().int(),
    repo: z.string(),
    branch: z.string(),
    title: z.string().openapi({ description: 'Of the job that opened it' }),
    openedBy: z.string().openapi({ description: 'The job that opened it' }),
    openedAt: at,
    beingWritten: z.boolean().openapi({ description: 'The job that opened it has not ended yet, and the factory looks at it once it has' }),
    standing: z
      .object({
        is: z.enum(['settling', 'revising', 'ready', 'stuck', 'stopped']),
        reason: z.string().openapi({ description: 'One plain sentence' }),
        since: at,
      })
      .nullable()
      .openapi({
        description:
          'Where it stands with the factory. `settling`: checks are running, a reviewer may still be writing, or it is a draft. `revising`: a revision is under way. ' +
          '`ready`: nothing is left to do, and a person decides whether to merge it. `stuck`: it needs a person. `stopped`: the factory leaves it alone. ' +
          'Null until it has been looked at, and once it has ended',
      }),
    ended: z
      .object({ as: z.enum(['merged', 'closed', 'reverted']), by: z.string().nullable(), at, reason: z.string().nullable().openapi({ description: 'The last thing a reviewer wrote' }) })
      .nullable(),
    revisions: z.array(Revision).openapi({ description: 'Oldest first' }),
    directed: z
      .object({ action: z.enum(['stop', 'resume']), by: z.string(), at })
      .nullable()
      .openapi({ description: 'The last thing a person told the factory about it' }),
    money: z
      .object({
        allowedUsd: z
          .number()
          .nullable()
          .openapi({ description: "What all its jobs together may spend: the ceiling of the job that opened it, and what people added. Null where that job had none, and the repo's standing envelope bounds them" }),
        spentUsd: z.number(),
        leftUsd: z.number().nullable().openapi({ description: 'Null where `allowedUsd` is' }),
      })
      .openapi('PullRequestMoney'),
    unwatched: z
      .enum(['repo-not-enabled', 'not-followed'])
      .nullable()
      .openapi({ description: 'Why the factory does nothing about it: its repo is not enabled, or is set to have its pull requests left alone. Null while the factory follows it' }),
  })
  .openapi('PullRequest');

/** What one revision was given, in words, and what it answered. */
export const RevisionInFull = z.object({ pullRequest: PullRequest, round: z.number().int(), items: z.array(Item) }).openapi('PullRequestRevisionInFull');

/** Unknown members are refused, so nobody believes they changed something they did not. */
export const ResumePullRequestRequest = z
  .strictObject({
    allowUsd: z.number().positive().max(1000).optional().openapi({ description: 'Dollars to add to what may be spent on it: at most what its repo allows one job' }),
  })
  .openapi('ResumePullRequestRequest');

export const PullRequestNumber = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).openapi({ param: { name: 'number', in: 'path' } });
