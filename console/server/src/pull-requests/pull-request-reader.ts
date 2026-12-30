/**
 * What GitHub says of a pull request the factory opened (ADR-066). A webhook only
 * says when to look; everything the factory acts on is read here, and every word
 * in it is from somebody who can write to the repo.
 */

import type { PullRequestRecord, PullRequestSnapshot } from '../factory.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import { CheckOutputs } from './check-output.js';
import { notPassingOn, readChecks } from './checks.js';
import { PullRequestTokens, RepoReads, type GitHubAccess } from './repo-reads.js';
import { readWords } from './reviewer-words.js';
import { Writers } from './writers.js';

export interface Reading {
  snapshot: PullRequestSnapshot;
  /** What the App itself wrote in the conversation, for finding the notices it has left there. */
  own: string[];
}

interface RawPull {
  state: 'open' | 'closed';
  merged: boolean;
  merged_at: string | null;
  closed_at: string | null;
  merged_by: { login: string } | null;
  merge_commit_sha: string | null;
  mergeable: boolean | null;
  changed_files: number;
  head: { ref: string; sha: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number } };
}
interface RawFile {
  filename: string;
  previous_filename?: string;
}

/** GitHub lists at most this many files of a pull request. */
const MAX_LISTED_FILES = 3_000;
const SHA = /^[0-9a-f]{40,64}$/;

export class PullRequestReader {
  readonly #access: GitHubAccess;
  readonly #tokens: PullRequestTokens;
  readonly #outputs = new CheckOutputs();

  constructor(access: GitHubAccess) {
    this.#access = access;
    this.#tokens = new PullRequestTokens(access);
  }

  /**
   * The pull request as it is now, or null when it is not the factory's to act on:
   * the App may not read it, or the answer is about another repo, a fork, or
   * another branch than the one the log says it was opened from. Where pull
   * requests are not followed, an open one is only asked whether it has ended.
   */
  async read(repo: ReadyRepo, { pullRequest: { number, branch }, answers }: PullRequestRecord): Promise<Reading | null> {
    const reads = new RepoReads(this.#tokens, repo);
    const pull = await reads.one<RawPull>('pulls', `/pulls/${number}`, 'read pull request');
    if (pull === null || !isFrom(pull, repo, branch)) return null;
    const about = { ...UNREAD, state: stateOf(pull), base: pull.base.ref, headSha: pull.head.sha, mergeable: pull.mergeable };
    if (about.state === 'open' && !repo.followPullRequests) return { snapshot: about, own: [] };

    const { slug } = await this.#access.apps.required();
    const self = { bot: `${slug}[bot]`, replies: new Set([...answers.values()].flatMap(({ replyId }) => replyId ?? [])) };
    const { lastWord, own, feedback, directions } = await readWords(reads, new Writers(reads), number, self);
    if (about.state !== 'open') return { snapshot: { ...about, directions, ending: await endingOf(reads, number, pull, lastWord) }, own };

    const [checks, paths] = await Promise.all([readChecks(reads, this.#outputs, pull.head.sha), changedPaths(reads, number, pull)]);
    const isInDoubt = checks.some((c) => c.state === 'failed' || c.state === 'unanswered');
    const { failing: failingOnBase, unanswered: unansweredOnBase } = isInDoubt ? await notPassingOn(reads, pull.base.ref) : { failing: [], unanswered: [] };
    return { snapshot: { ...about, checks, failingOnBase, unansweredOnBase, feedback, directions, paths }, own };
  }
}

const UNREAD: Pick<PullRequestSnapshot, 'checks' | 'failingOnBase' | 'unansweredOnBase' | 'feedback' | 'directions' | 'paths' | 'ending'> = {
  checks: [],
  failingOnBase: [],
  unansweredOnBase: [],
  feedback: [],
  directions: [],
  paths: 'too-many',
  ending: null,
};

/** By GitHub's id for the repo: a name can pass to another one. */
function isFrom({ head, base }: RawPull, { repoId }: ReadyRepo, branch: string): boolean {
  return String(base.repo.id) === repoId && head.repo?.id === base.repo.id && head.ref === branch && SHA.test(head.sha);
}

function stateOf({ state, merged }: RawPull): PullRequestSnapshot['state'] {
  return merged ? 'merged' : state;
}

async function endingOf(reads: RepoReads, number: number, pull: RawPull, lastWord: string | null): Promise<PullRequestSnapshot['ending']> {
  if (pull.merged) return { by: pull.merged_by?.login ?? null, at: Date.parse(pull.merged_at!), mergeSha: pull.merge_commit_sha, lastWord };
  const events = await reads.all<{ event: string; actor: { login: string } | null }>('pulls', `/issues/${number}/events`);
  const closing = events?.filter((e) => e.event === 'closed').at(-1);
  return { by: closing?.actor?.login ?? null, at: Date.parse(pull.closed_at!), mergeSha: null, lastWord };
}

/** Both names of a file that was renamed. */
async function changedPaths(reads: RepoReads, number: number, { changed_files: changed }: RawPull): Promise<PullRequestSnapshot['paths']> {
  const files = changed > MAX_LISTED_FILES ? null : await reads.all<RawFile>('pulls', `/pulls/${number}/files`);
  if (files === null || files.length < changed) return 'too-many';
  return files.flatMap(({ filename, previous_filename: before }) => (before === undefined ? [filename] : [before, filename]));
}
