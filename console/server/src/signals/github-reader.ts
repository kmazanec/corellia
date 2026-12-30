/**
 * What GitHub says is true of a repo, asked as the App with read-only tokens
 * (ADR-055). Every signal the factory acts on comes from here; a webhook only
 * says when to look.
 *
 * Null answers mean "not ours to read": the installation does not cover the
 * repo, or has not granted the permission. Outages throw, and so does having asked too much.
 */

import { GitHubApiError, githubRequest, RepoTokens, type ChangedPath, type LandedCommit } from '../factory.js';
import type { AppRegistry } from '../identity/app-registry.js';
import { readPages } from '../identity/github-access.js';
import type { RateLimits } from '../identity/rate-limits.js';
import { repoKey } from '../identity/repo-slug.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';

/** What a commit or comparison changed; `too-many` when GitHub's answer stops short of all of it. */
export type Changes = ChangedPath[] | 'too-many';

/** Commits on a branch, and what they changed taken together. GitHub names the first 250. */
export interface Landed {
  changes: Changes;
  commits: LandedCommit[];
}

/** The newest commit on a branch, and what it alone brought there. */
export interface BranchHead extends Landed {
  sha: string;
}

export interface OpenIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
}

export type CiState = { state: 'failing'; checks: string[] } | { state: 'passing' } | { state: 'undecided' };

/** GitHub lists at most this many files for a commit or comparison. */
const MAX_LISTED_FILES = 300;
const ISSUES_PER_READ = 100;
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const SHA = /^[0-9a-f]{40,64}$/;

interface RawFile {
  filename: string;
  previous_filename?: string;
  status: string;
}
interface RawCommit {
  sha: string;
  commit: { message: string };
  author: { login: string } | null;
}
interface RawIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: (string | { name?: string })[];
  repository_url: string;
  pull_request?: unknown;
}

export class GitHubReader {
  readonly #fetch: typeof fetch;
  readonly #limits: RateLimits;
  readonly #code: RepoTokens;
  /** Apart from {@link #code}, so an installation that has not granted issues still has its merges and CI read. */
  readonly #issues: RepoTokens;

  constructor({ apps, fetchImpl, limits, now }: { apps: AppRegistry; fetchImpl: typeof fetch; limits: RateLimits; now: () => number }) {
    this.#fetch = fetchImpl;
    this.#limits = limits;
    const appKey = () => apps.required();
    this.#code = new RepoTokens({ appKey, fetchImpl, now, permissions: { contents: 'read', checks: 'read', metadata: 'read' } });
    this.#issues = new RepoTokens({ appKey, fetchImpl, now, permissions: { issues: 'read', metadata: 'read' } });
  }

  /** The newest commit on the branch the repo's jobs start from. */
  async defaultHead(repo: ReadyRepo): Promise<BranchHead | null> {
    const about = await this.#read<{ full_name: string }>(this.#code, repo, '', 'read repo');
    // GitHub follows renames: an answer about another name is not about this repo.
    if (about === null || repoKey(about.full_name) !== repoKey(repo.repo)) return null;
    const ref = encodeURIComponent(`heads/${repo.defaultBranch}`);
    const head = await this.#read<RawCommit & { files?: RawFile[] }>(this.#code, repo, `/commits/${ref}`, 'read default branch');
    return head === null || !SHA.test(head.sha) ? null : { sha: head.sha, changes: changesOf(head.files), commits: [landedCommit(head)] };
  }

  /**
   * What `head` has that `base` does not: `nothing` when it is the same commit or
   * an ancestor, null when GitHub no longer knows `base`.
   */
  async landedBetween(repo: ReadyRepo, base: string, head: string): Promise<Landed | 'nothing' | null> {
    const compared = await this.#read<{ status: string; files?: RawFile[]; commits: RawCommit[] }>(this.#code, repo, `/compare/${base}...${head}`, 'compare commits');
    if (compared === null) return null;
    if (compared.status === 'behind' || compared.status === 'identical') return 'nothing';
    return { changes: changesOf(compared.files), commits: compared.commits.map(landedCommit) };
  }

  /** The checks on one commit, taken together. One failure decides it; passing needs all of them finished. */
  async ciState(repo: ReadyRepo, sha: string): Promise<CiState> {
    const path = `/repos/${repo.repo}/commits/${sha}/check-runs`;
    const runs = await this.#ask(this.#code, repo, (token) => readPages<{ name: string; status: string; conclusion: string | null }>(path, 'check_runs', token, this.#fetch));
    if (runs === null) return { state: 'undecided' };
    const checks = runs.filter((r) => FAILED.has(r.conclusion ?? '')).map((r) => r.name);
    if (checks.length > 0) return { state: 'failing', checks };
    return runs.length > 0 && runs.every((r) => r.status === 'completed') ? { state: 'passing' } : { state: 'undecided' };
  }

  /** The open issues carrying `label`, and whether that is all of them. */
  async labelledIssues(repo: ReadyRepo, label: string): Promise<{ issues: OpenIssue[]; complete: boolean } | null> {
    const query = new URLSearchParams({ labels: label, state: 'open', sort: 'updated', per_page: String(ISSUES_PER_READ) });
    const raw = await this.#read<RawIssue[]>(this.#issues, repo, `/issues?${query}`, 'list issues');
    if (raw === null) return null;
    return { issues: raw.map((r) => openIssue(r, repo)).filter((i) => i !== null), complete: raw.length < ISSUES_PER_READ };
  }

  /** One issue: `gone` when it is closed, deleted, moved to another repo, or a pull request. */
  async issue(repo: ReadyRepo, number: number): Promise<OpenIssue | 'gone' | null> {
    if ((await this.#issues.tokenFor(repo.installationId, repo)) === null) return null;
    const raw = await this.#read<RawIssue>(this.#issues, repo, `/issues/${number}`, 'read issue');
    const found = raw === null ? null : openIssue(raw, repo);
    return found?.number === number ? found : 'gone';
  }

  #read<T>(tokens: RepoTokens, repo: ReadyRepo, path: string, operation: string): Promise<T | null> {
    return this.#ask(tokens, repo, async (token) => {
      try {
        return await githubRequest<T>({ path: `/repos/${repo.repo}${path}`, token, operation }, this.#fetch);
      } catch (err) {
        if (err instanceof GitHubApiError && (err.status === 404 || err.status === 410)) return null;
        throw err;
      }
    });
  }

  /** Ask with one of `tokens`, or not at all when there is none to be had. */
  #ask<T>(tokens: RepoTokens, repo: ReadyRepo, ask: (token: string) => Promise<T>): Promise<T | null> {
    return this.#limits.keep(repo.installationId, async () => {
      const token = await tokens.tokenFor(repo.installationId, repo);
      return token === null ? null : ask(token.token);
    });
  }
}

function landedCommit({ sha, commit, author }: RawCommit): LandedCommit {
  return { sha, message: commit.message, by: author?.login ?? null };
}

function changesOf(files: RawFile[] = []): Changes {
  if (files.length >= MAX_LISTED_FILES) return 'too-many';
  return files.flatMap(({ filename, previous_filename, status }) => {
    const moved = status === 'added' || status === 'removed' || status === 'renamed';
    return [filename, ...(previous_filename === undefined ? [] : [previous_filename])].map((path) => ({ path, moved }));
  });
}

function openIssue(raw: RawIssue, { repo }: ReadyRepo): OpenIssue | null {
  if (raw.state !== 'open' || raw.pull_request !== undefined) return null;
  if (!raw.repository_url.toLowerCase().endsWith(`/repos/${repoKey(repo)}`)) return null;
  const labels = raw.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? '')));
  return { number: raw.number, title: raw.title, body: raw.body ?? '', labels };
}
