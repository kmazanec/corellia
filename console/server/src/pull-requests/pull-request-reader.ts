/**
 * What GitHub says of a pull request the factory opened (ADR-066). A webhook only
 * says when to look; everything the factory acts on is read here. What is asked of
 * it and the last word on it are from people who can write to the repo. A check's
 * name and output are from whatever ran it, and are quoted as such.
 */

import { GitHubApiError, type PullRequestRecord, type PullRequestSnapshot } from '../factory.js';
import type { AppRegistry } from '../identity/app-registry.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import { CheckOutputs } from './check-output.js';
import { readChecks } from './checks.js';
import { readLastWord } from './last-word.js';
import { RepoReads, type PullRequestTokens } from './repo-reads.js';
import { readWords, type Self } from './reviewer-words.js';
import { Strangers, Writers } from './writers.js';

export interface Reading {
  snapshot: PullRequestSnapshot;
  /** What the App itself wrote in the conversation, for finding the notices it has left there. */
  own: string[];
}
/** The pull request cannot be read, or is not the one the factory opened. `lost` says which, for a person. */
export interface Lost {
  lost: string;
}

interface RawPull {
  state: 'open' | 'closed';
  merged: boolean;
  draft?: boolean;
  merged_at: string | null;
  closed_at: string | null;
  merged_by: { login: string } | null;
  merge_commit_sha: string | null;
  mergeable: boolean | null;
  /** How much has been written in the conversation, and on lines. */
  comments: number;
  review_comments: number;
  head: { ref: string; sha: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number } };
}
interface RawFile {
  filename: string;
  previous_filename?: string;
}

const SHA = /^[0-9a-f]{40,64}$/;

export class PullRequestReader {
  readonly #apps: AppRegistry;
  readonly #tokens: PullRequestTokens;
  readonly #strangers: Strangers;
  readonly #outputs = new CheckOutputs();

  constructor(deps: { apps: AppRegistry; tokens: PullRequestTokens; now: () => number }) {
    this.#apps = deps.apps;
    this.#tokens = deps.tokens;
    this.#strangers = new Strangers(deps.now);
  }

  /**
   * The pull request as it is now, or null when it was known to be closed and still
   * is, which one request tells. Where pull requests are not followed, an open one
   * is only asked whether it has ended.
   */
  async read(repo: ReadyRepo, { pullRequest: { number, branch }, answers, conclusion }: PullRequestRecord): Promise<Reading | Lost | null> {
    const reads = this.#of(repo);
    const pull = await readPull(reads, number);
    if (pull === null) return { lost: 'GitHub does not let the factory read this pull request any more.' };
    if (!isFrom(pull, repo, branch)) return { lost: `This is no longer the pull request the factory opened: it is not from ${branch} in ${repo.repo}.` };
    const { draft = false, head, base, mergeable } = pull;
    const about = { ...UNREAD, state: stateOf(pull), draft, base: base.ref, headSha: head.sha, mergeable };
    if (about.state === 'closed' && conclusion?.is === 'closed') return null;
    if (about.state === 'open' && !repo.followPullRequests) return { snapshot: about, own: [] };

    const writers = new Writers(reads, repo.repoId, this.#strangers);
    const self = await this.#self(answers);
    if (about.state !== 'open') return { snapshot: { ...about, ending: await endingOf(reads, number, pull, await readLastWord(reads, writers, number, self)) }, own: [] };

    const [words, checks] = await Promise.all([
      readWords(reads, writers, number, self, { lines: pull.review_comments > 0, conversation: pull.comments > 0 }),
      readChecks(reads, this.#outputs, head.sha, { repoId: repo.repoId, name: branch }, base.ref),
    ]);
    const { own, feedback, directions } = words;
    return { snapshot: { ...about, checks, feedback, directions }, own };
  }

  /** What the App has written in the conversation by now. */
  async ownWords(repo: ReadyRepo, number: number): Promise<string[]> {
    const { bot } = await this.#self(new Map());
    const own: string[] = [];
    await this.#of(repo).each<{ user: { login: string } | null; body?: string | null }>('pulls', `/issues/${number}/comments`, null, (page) => {
      own.push(...page.filter((c) => c.user?.login === bot).map((c) => c.body ?? ''));
    });
    return own;
  }

  /** The files that a pull request changes; null where they may not be read. */
  pathsChangedBy(repo: ReadyRepo, number: number): Promise<string[] | null> {
    return pathsAt(this.#of(repo), 'pulls', `/pulls/${number}/files`, null);
  }

  /** The files that a commit changes, a merge by what it brings in; null where they may not be read. */
  pathsIn(repo: ReadyRepo, sha: string): Promise<string[] | null> {
    return pathsAt(this.#of(repo), 'contents', `/commits/${sha}`, 'files');
  }

  #of(repo: ReadyRepo): RepoReads {
    return new RepoReads(this.#tokens, repo);
  }

  async #self(answers: PullRequestRecord['answers']): Promise<Self> {
    const { slug } = await this.#apps.required();
    return { bot: `${slug}[bot]`, replies: new Set([...answers.values()].flatMap(({ replyId }) => replyId ?? [])) };
  }
}

const UNREAD: Pick<PullRequestSnapshot, 'checks' | 'feedback' | 'directions' | 'ending'> = { checks: [], feedback: [], directions: [], ending: null };

/** Null when GitHub will not show it: it is gone, or the App was not given it. */
async function readPull(reads: RepoReads, number: number): Promise<RawPull | null> {
  try {
    return await reads.one<RawPull>('pulls', `/pulls/${number}`, 'read pull request');
  } catch (err) {
    if (err instanceof GitHubApiError && err.status === 403) return null;
    throw err;
  }
}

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

/** The files something changes, with both names of one that was renamed. Null when GitHub will not say. */
async function pathsAt(reads: RepoReads, subject: 'pulls' | 'contents', path: string, member: string | null): Promise<string[] | null> {
  try {
    const files = await reads.all<RawFile>(subject, path, member);
    return files?.flatMap(({ filename, previous_filename: before }) => (before === undefined ? [filename] : [before, filename])) ?? null;
  } catch (err) {
    if (err instanceof GitHubApiError && err.status < 500) return null;
    throw err;
  }
}
