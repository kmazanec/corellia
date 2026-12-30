/** What repos on the fake GitHub hold: a default branch and its commits, and issues. What CI says of the commits is in `fake-ci.ts`. */

import { createHash } from 'node:crypto';

import type { CheckDetails, CheckResult, FakeCi } from './fake-ci.js';

export interface FakeFile {
  filename: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  previous_filename?: string;
}
interface Commit {
  sha: string;
  commit: { message: string };
  author: { login: string } | null;
  files: FakeFile[];
}
interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: { name: string }[];
  pull_request?: object;
  /** Set when the issue was moved: GitHub answers with the new repo's copy. */
  movedTo?: string;
}

export interface RepoAnswer {
  repo: string;
  /** The App permission the call needs. */
  needs: 'metadata' | 'contents' | 'checks' | 'issues' | 'pull_requests' | 'statuses' | 'actions';
  body: unknown;
  status: number;
  /** The body is a whole list, of which the caller gets the page it asked for, inside `member` when there is one. */
  paged?: true;
  member?: string;
  /** Where a redirect leads. */
  location?: string;
  /** What the call changes, for a token that may write. Its result is the body. */
  write?: () => unknown;
}

class Repo {
  defaultBranch = 'main';
  readonly commits: Commit[] = [];
  /** Where the default branch was moved back to, when it is not at the newest commit. */
  movedBackTo: string | null = null;
  readonly issues = new Map<number, Issue>();
}

export class FakeRepos {
  readonly #repos = new Map<string, Repo>();
  readonly #ci: FakeCi;
  readonly #repoId: (slug: string) => number;

  constructor(deps: { ci: FakeCi; repoId: (slug: string) => number }) {
    this.#ci = deps.ci;
    this.#repoId = deps.repoId;
  }

  /** The repo `slug`, created empty when it is new. */
  repo(slug: string): Repo {
    const existing = this.#repos.get(slug);
    if (existing) return existing;
    const repo = new Repo();
    this.#repos.set(slug, repo);
    return repo;
  }

  /** Land one commit on the default branch that edits `files`. Returns its sha. */
  merge(slug: string, ...files: (string | FakeFile)[]): string {
    return this.land(slug, `Edit ${files.length} files`, files);
  }

  /** Land one commit by `author` on the default branch, saying `message`. Returns its sha. */
  land(slug: string, message: string, files: (string | FakeFile)[], author: string | null = null): string {
    const { commits } = this.repo(slug);
    const sha = createHash('sha1').update(`${slug}:${commits.length}`).digest('hex');
    commits.push({ sha, commit: { message }, author: author === null ? null : { login: author }, files: files.map((f) => (typeof f === 'string' ? { filename: f, status: 'modified' } : f)) });
    return sha;
  }

  /** Report checks on the head commit in place of those it had: a conclusion for each name, or null while it still runs. */
  check(slug: string, results: Record<string, CheckResult | null>, details?: CheckDetails): void {
    const { defaultBranch, commits } = this.repo(slug);
    const { sha } = commits.at(-1)!;
    this.#ci.clear(sha);
    for (const [name, result] of Object.entries(results)) this.#ci.check(sha, { repoId: this.#repoId(slug), name: defaultBranch }, name, result, details);
  }

  /** The commit that `ref`, a sha or the default branch, is; undefined for one the repo does not have. */
  commitAt(slug: string, ref: string): string | undefined {
    const { defaultBranch, commits } = this.#repos.get(slug) ?? new Repo();
    return ref === `heads/${defaultBranch}` ? commits.at(-1)?.sha : commits.find((c) => c.sha === ref)?.sha;
  }

  openIssue(slug: string, number: number, title: string, body: string | null, ...labels: string[]): Issue {
    const issue: Issue = { number, title, body, state: 'open', labels: labels.map((name) => ({ name })) };
    this.repo(slug).issues.set(number, issue);
    return issue;
  }

  /** What GitHub answers to a repo call, or null when there is no such repo. */
  answer(url: URL): RepoAnswer | null {
    const parsed = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
    const slug = parsed?.[1] ?? '';
    const repo = this.#repos.get(slug);
    if (!repo) return null;
    const path = parsed?.[2] ?? '';
    const found = (needs: RepoAnswer['needs'], body: unknown): RepoAnswer =>
      body === undefined ? { repo: slug, needs, body: { message: 'Not Found' }, status: 404 } : { repo: slug, needs, body, status: 200 };

    if (path === '') return found('metadata', { full_name: slug, default_branch: repo.defaultBranch });
    if (path === `/commits/${encodeURIComponent(`heads/${repo.defaultBranch}`)}`) return found('contents', repo.commits.find((c) => c.sha === repo.movedBackTo) ?? repo.commits.at(-1));
    const commit = /^\/commits\/([0-9a-f]+)$/.exec(path);
    if (commit) return found('contents', repo.commits.find((c) => c.sha === commit[1]));
    const compared = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(path);
    if (compared) return found('contents', this.#compare(repo, compared[1]!, compared[2]!));
    if (path === '/issues') return found('issues', this.#list(slug, repo, url.searchParams));
    const one = /^\/issues\/(\d+)$/.exec(path);
    const issue = one && repo.issues.get(Number(one[1]));
    return found('issues', issue ? describeIssue(slug, issue) : undefined);
  }

  #compare({ commits }: Repo, base: string, head: string) {
    const [from, to] = [base, head].map((sha) => commits.findIndex((c) => c.sha === sha));
    if (from === -1 || to === -1) return undefined;
    if (to! <= from!) return { status: to === from ? 'identical' : 'behind', files: [], commits: [] };
    const landed = commits.slice(from! + 1, to! + 1);
    return { status: 'ahead', files: landed.flatMap((c) => c.files).slice(0, 300), commits: landed.slice(0, 250).map(({ sha, commit, author }) => ({ sha, commit, author })) };
  }

  #list(slug: string, { issues }: Repo, query: URLSearchParams) {
    const label = query.get('labels')!.toLowerCase();
    return [...issues.values()]
      .filter((i) => i.movedTo === undefined && i.state === query.get('state') && i.labels.some((l) => l.name.toLowerCase() === label))
      .slice(0, Number(query.get('per_page')))
      .map((i) => describeIssue(slug, i));
  }
}

function describeIssue(slug: string, { movedTo, ...issue }: Issue) {
  return { ...issue, repository_url: `https://api.github.com/repos/${movedTo ?? slug}` };
}
