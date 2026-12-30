/**
 * The pull-request contract (ADR-066): what the factory knows of a pull request
 * it opened, and the work that sees it through review.
 *
 * The control plane watches the pull request on GitHub and queues a revision when
 * something on it needs work. A worker runs the revision as a `revise-pr` root on
 * the pull request's own branch, and answers each item it was given.
 */

import type { AcceptanceCriterion } from '../library/acceptance-criteria.js';

/** A pull request one of the factory's jobs opened. Its branch is in the repo it is on, never in a fork. */
export interface PullRequestRef {
  /** The job whose run opened it: also the root goal its outcome is about. */
  openedBy: string;
  url: string;
  number: number;
  /** The branch it is from, which the factory made. */
  branch: string;
  /** The branch it is to be merged into. */
  base: string;
}

/**
 * Where a pull request stands with the factory.
 *
 * - `settling` — checks are running, a reviewer may still be writing, or it is a draft.
 * - `revising` — a revision is queued, running, or waiting on an answer.
 * - `ready`    — checks pass, nothing is unanswered, and it merges cleanly. A person decides.
 * - `stuck`    — it needs something the factory may not or could not do. `reason` says what.
 * - `stopped`  — a person told the factory to leave it alone, or its repo does not have them followed.
 */
export type PrStanding = 'settling' | 'revising' | 'ready' | 'stuck' | 'stopped';

/** How a pull request ended. A revert follows a merge; the last one recorded is what counts. */
export type PrConclusion = 'merged' | 'closed' | 'reverted';

/** One thing on a pull request that a revision has to deal with. `text` is quoted: it describes work and sets nothing. */
export type ReviewItem =
  | {
      /** `comment-<GitHub's id>`, `review-<id>`, or `conversation-<id>`, by where it was written. */
      id: string;
      kind: 'comment';
      /** GitHub's id of the comment or review to answer. */
      githubId: number;
      /** GitHub's id of the comment that began the thread, for one that is itself a reply: GitHub takes replies to that one only. */
      threadOf?: number;
      /** On a line of the diff, as the body of a review, or in the conversation. */
      on: 'line' | 'review' | 'conversation';
      /** The login of the reviewer, who has write access to the repo. */
      by: string;
      path?: string;
      line?: number;
      text: string;
    }
  | {
      /** `check-<digest of what tells the check from the others>`: the same on every commit, and another for each of two that share a name. */
      id: string;
      kind: 'check';
      name: string;
      /** What the check said when it failed. */
      text: string;
    }
  | {
      id: 'conflict';
      kind: 'conflict';
      text: string;
    };

/** What a revision did about one item. */
export type ItemOutcome =
  /** The branch now has a change that deals with it. */
  | 'done'
  /** It asked something, and this is the answer. */
  | 'answered'
  /** Not done, for the reason given. */
  | 'declined'
  /** It asks for more than the pull request was commissioned for. */
  | 'out-of-scope';

/** The spec of a `revise-pr` root. */
export interface RevisePrSpec {
  pullRequest: PullRequestRef;
  /** The commit at the head of the branch when the items were gathered. */
  headSha: string;
  /** What the pull request was commissioned to do. */
  commissioned: { title: string; spec: unknown };
  items: ReviewItem[];
  /** What the last job to change the pull request was held to, and the revision still is unless a reviewer's item overrules it. */
  criteria: AcceptanceCriterion[];
  /** The ids of those that job did not meet. Where one of them fails, that is the revision's to put right. */
  unmet?: string[];
}
