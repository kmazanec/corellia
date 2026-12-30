/**
 * What passes between the parts that see a pull request through review (ADR-066):
 * the reader that asks GitHub, the record the log holds, and the rules that say
 * where it stands and what to do about it.
 */

import type { ItemOutcome, PrConclusion, PrStanding, PullRequestRef, ReviewItem } from '../contract/pull-request.js';
import type { JobState } from '../contract/jobs.js';

/**
 * What GitHub says of a pull request at one moment. The feedback, the directions, and
 * the last word are from people with write access to the repo. What a check is called
 * and what it printed are from whoever ran it, and may repeat anybody.
 */
export interface PullRequestSnapshot {
  state: 'open' | 'merged' | 'closed';
  /** Whether its author still calls it a draft. */
  draft: boolean;
  base: string;
  headSha: string;
  /** Whether it merges cleanly; null while GitHub is working that out. */
  mergeable: boolean | null;
  checks: CheckSnapshot[];
  /** Everything reviewers wrote that asks for something and is not resolved, oldest first, answered or not. */
  feedback: Feedback[];
  /** What reviewers told the factory to do about the pull request itself, oldest first. */
  directions: Direction[];
  /** How it ended. Null while it is open. */
  ending: { by: string | null; at: number; mergeSha: string | null; lastWord: string | null } | null;
}

export interface CheckSnapshot {
  /** Tells it from every other check, also one of the same name, and is the same on every commit. */
  key: string;
  /** What to call it: its own name, with what runs it where another check has that name too. */
  name: string;
  /** `unanswered` is one that finished and says nothing of the change: it was cancelled, or waits for a person to let it go on. */
  state: 'running' | 'passed' | 'failed' | 'unanswered';
  /** How the same check ended on the head of the base branch, where it did not pass there and that was asked. This pull request did not break it. */
  onBase: 'failed' | 'unanswered' | null;
  /** When it began, where that is known. */
  startedAt: number | null;
  /** When it finished, for one that has. */
  finishedAt: number | null;
  /** What a failed check said: its summary, annotations, and the end of its log. Unquoted. */
  output: string;
}

export interface Feedback extends Pick<Extract<ReviewItem, { kind: 'comment' }>, 'id' | 'githubId' | 'threadOf' | 'on' | 'by' | 'path' | 'line'> {
  at: number;
  /** What was written, after what was already said in its thread. Unquoted. */
  text: string;
}

export interface Direction {
  githubId: number;
  action: 'stop' | 'resume';
  by: string;
  /** When it was written; for a stop, when it was last changed, where GitHub says. */
  at: number;
}

/** A pull request as the event log has it. */
export interface PullRequestRecord {
  pullRequest: Omit<PullRequestRef, 'base'>;
  openedAt: number;
  /** Null until it has been looked at. */
  standing: { is: PrStanding; reason: string; headSha: string; since: number } | null;
  /** Oldest first. */
  revisions: {
    jobId: string;
    round: number;
    items: string[];
    headSha: string;
    at: number;
    /** What it left at the head of the branch, one commit for each push; null where the log does not name it. */
    pushes: (string | null)[];
  }[];
  /** By item id; the last answer to each. */
  answers: ReadonlyMap<string, { outcome: ItemOutcome; at: number; replyId: number | null }>;
  /** The last thing a person told the factory to do about it. */
  directed: { action: 'stop' | 'resume'; by: string; at: number } | null;
  /** Dollars people have added to what its commission allowed. */
  allowedUsd: number;
  conclusion: { is: PrConclusion; at: number; by: string | null; sha: string | null; reason: string | null } | null;
}

/** What the rules go by besides the record and the snapshot. */
export interface RevisionTerms {
  /** Whether the repo's admins have its pull requests followed. */
  followed: boolean;
  /** What is left of the pull request's ceiling after everything spent on it. Null where the job that opened it had none. */
  leftUsd: number | null;
  /** How the job of each revision stands or ended, by its id. */
  jobs: ReadonlyMap<string, RevisionJob>;
  now: number;
}

export interface RevisionJob {
  state: JobState;
  detail: string | null;
}

/** Where the pull request stands, and the revision to queue when it needs one. */
export interface PrDecision {
  standing: PrStanding;
  /** One plain sentence for a person, in the console. */
  reason: string;
  /** What to say of it on GitHub instead, where `reason` holds something that not everyone who reads it there may see. */
  forGitHub?: string;
  /** The items a new revision should deal with; empty when none is to be queued. */
  revise: ReviewItem[];
  /** When looking again could change the answer with nothing new on GitHub. */
  lookAgainAt: number | null;
}
