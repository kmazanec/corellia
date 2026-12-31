/**
 * Spotting that a merged pull request was taken back out (ADR-066), from the
 * commits that land on its base branch. Two marks say so, each at the start of a
 * line: git's, which names the commit, and GitHub's, which names the pull request.
 * Anyone who lands a commit can write either, so a mark is only a claim, and
 * {@link takesBack} says whether the commit bears it out.
 */

import type { Revert } from './conclusion.js';
import { parsePullRequestUrl } from './record.js';
import type { PullRequestRecord } from './types.js';

/** How long after a merge a revert still says the work was wrong. */
export const REVERT_WINDOW_MS = 14 * 24 * 60 * 60_000;

export interface LandedCommit {
  sha: string;
  message: string;
  /** Who made it, when that is known. */
  by: string | null;
}

const REVERTS_COMMIT = /^This reverts commit ([0-9a-f]{7,40})\b/gim;
const REVERTS_PULL_REQUEST = /^Reverts (?:([\w.-]+\/[\w.-]+))?#(\d+)\b/gim;
/** The lines of a revert that a program wrote. What is left is what a person had to say. */
const WRITTEN_BY_GIT = /^(?:(?:Merge pull request #\d|(?:Revert|Reapply) "|This reverts commit |changes made to [0-9a-f]{7,40}|Reverts (?:[\w.-]+\/[\w.-]+)?#\d|[\w-]+-by: ).*|)$/i;

/** Which of `records` each of `commits` claims to revert, within the window. Both are of one repo, `repo` by its present name, and the commits landed on its base branch. */
export function revertsIn(commits: readonly LandedCommit[], records: readonly PullRequestRecord[], repo: string, now: number): { record: PullRequestRecord; revert: Revert }[] {
  return records.flatMap((record) => {
    const { conclusion } = record;
    if (conclusion?.is !== 'merged' || now - conclusion.at > REVERT_WINDOW_MS) return [];
    return commits
      .filter(({ message }) => namesMerge(message, conclusion.sha) || namesPullRequest(message, record, repo))
      .map(({ sha, by, message }) => ({ record, revert: { sha, by, reason: reasonIn(message) } }));
  });
}

/** Whether a commit that touches `paths` can be taking back a change to `changed`. */
export const takesBack = (paths: readonly string[], changed: readonly string[]): boolean => paths.some((path) => changed.includes(path));

function namesMerge(message: string, mergeSha: string | null): boolean {
  return mergeSha !== null && [...message.matchAll(REVERTS_COMMIT)].some(([, sha]) => mergeSha.startsWith(sha!.toLowerCase()));
}

/** A repo that was renamed is named either way: by what it was called when the pull request was opened, or since. */
function namesPullRequest(message: string, { pullRequest: { url, number } }: PullRequestRecord, repo: string): boolean {
  const names = [undefined, repo.toLowerCase(), parsePullRequestUrl(url)?.repo.toLowerCase()];
  return [...message.matchAll(REVERTS_PULL_REQUEST)].some(([, named, n]) => Number(n) === number && names.includes(named?.toLowerCase()));
}

function reasonIn(message: string): string | null {
  const said = message.split(/\r?\n/).filter((line) => !WRITTEN_BY_GIT.test(line.trim()));
  return said.length === 0 ? null : said.join('\n');
}
