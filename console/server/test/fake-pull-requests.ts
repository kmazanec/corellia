/**
 * Pull requests on the fake GitHub, as state and not as a script of answers: a
 * test opens one, people review it, CI reports on it, somebody merges it, and
 * every endpoint the factory calls about it answers from what then is true.
 *
 * `FakeGitHub` checks tokens and permissions, and asks here for the rest. What the
 * factory posts lands beside what people wrote, as the App's bot.
 */

import { createHash } from 'node:crypto';

import type { CheckDetails, CheckResult, FakeCi, StatusState } from './fake-ci.js';
import type { FakeFile, FakeRepos, RepoAnswer } from './fake-github-repos.js';

/** The bot GitHub makes of the App in `fake-github.ts`. */
export const FACTORY_BOT = 'corellia-test[bot]';

export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';

interface Author {
  id: number;
  login: string;
  type: 'User' | 'Bot';
}
interface LineComment {
  id: number;
  pull_request_review_id: number;
  in_reply_to_id?: number;
  user: Author;
  path: string;
  line: number | null;
  original_line: number;
  body: string;
  created_at: string;
  updated_at: string;
}
interface Review {
  id: number;
  user: Author;
  state: ReviewState;
  body: string;
  submitted_at: string;
}
interface Comment {
  id: number;
  user: Author;
  body: string;
  created_at: string;
  updated_at: string;
}
/** What the pull requests need to know of the rest of GitHub. */
export interface Surroundings {
  now: () => number;
  repos: FakeRepos;
  ci: FakeCi;
  repoId: (slug: string) => number;
  account: (login: string) => Author;
  /** What `login` may do on the repo, in the words of the permission endpoint; null for nobody GitHub knows. */
  permission: (login: string, slug: string) => { permission: 'admin' | 'write' | 'read' | 'none'; user: Author } | null;
  /** The commit a branch is at, for a test whose git is real; null when pull requests keep their own. */
  headOf: (slug: string, branch: string) => string | null;
}

/** One request about a repo, already allowed in. */
export interface RepoRequest {
  method: string;
  slug: string;
  /** Under the repo, as it was sent. */
  path: string;
  body: unknown;
}

export class FakePull {
  readonly slug: string;
  readonly number: number;
  /** GitHub keeps a pull request open when its branch is renamed. */
  branch: string;
  readonly title: string;
  readonly files: (string | FakeFile)[];
  base = 'main';
  draft = false;
  mergeable: boolean | null = true;
  state: 'open' | 'closed' = 'open';
  mergedAs: string | null = null;
  /** Set for a pull request from another repo than the one it is to. */
  fromRepoId: number | null = null;
  readonly lines: LineComment[] = [];
  readonly reviews: Review[] = [];
  readonly conversation: Comment[] = [];
  /** By the id of the comment that started the thread. */
  readonly resolved = new Set<number>();
  readonly #world: Surroundings;
  readonly #nextId: () => number;
  /** Every commit the branch has been at. */
  readonly #commits = new Set<string>();
  #headSha: string;
  #ended: { by: Author; at: string } | null = null;

  constructor(world: Surroundings, nextId: () => number, at: { slug: string; number: number; branch: string; files: (string | FakeFile)[]; title: string }) {
    this.#world = world;
    this.#nextId = nextId;
    this.slug = at.slug;
    this.number = at.number;
    this.branch = at.branch;
    this.files = at.files;
    this.title = at.title;
    this.#headSha = this.#sha('first');
    this.#commits.add(this.#headSha);
  }

  get headSha(): string {
    return this.#world.headOf(this.slug, this.branch) ?? this.#headSha;
  }

  get url(): string {
    return `https://github.com/${this.slug}/pull/${this.number}`;
  }

  // ── What people and CI do ─────────────────────────────────────────────────

  /** A commit lands on the branch, whose checks start over. Returns its sha. */
  push(sha = this.#sha(`push ${this.#nextId()}`)): string {
    this.#headSha = sha;
    this.#commits.add(sha);
    return sha;
  }

  /** A check run reports on the head, or is still running when `result` is null. */
  check(name: string, result: CheckResult | null, details?: CheckDetails): number {
    return this.#world.ci.check(this.headSha, { repoId: this.#world.repoId(this.slug), name: this.branch }, name, result, details);
  }

  /** Older CI reports a commit status on the head. */
  status(context: string, state: StatusState, description?: string): void {
    this.#world.ci.status(this.headSha, context, state, description);
  }

  /** `login` submits a review, with comments on lines when it has any. */
  review(login: string, state: ReviewState, body: string, comments: { path: string; line: number; body: string }[] = []): Review {
    const review = { id: this.#nextId(), user: this.#world.account(login), state, body, submitted_at: this.#time() };
    this.reviews.push(review);
    for (const { path, line, body: text } of comments) this.#line(review, { path, line, body: text });
    return review;
  }

  /** `login` comments on one line, or answers in the thread of the comment `replyTo`. */
  comment(login: string, path: string, line: number, body: string, replyTo?: number): LineComment {
    return this.#line(this.review(login, 'COMMENTED', ''), { path, line, body, ...(replyTo === undefined ? {} : { in_reply_to_id: replyTo }) });
  }

  /** `login` writes in the conversation. */
  say(login: string, body: string): Comment {
    const comment = { id: this.#nextId(), user: this.#world.account(login), body, created_at: this.#time(), updated_at: this.#time() };
    this.conversation.push(comment);
    return comment;
  }

  /** Somebody rewrites a comment, which stays where it was. */
  edit(comment: Comment | LineComment, body: string): void {
    Object.assign(comment, { body, updated_at: this.#time() });
  }

  /** Lands on the base branch as one merge commit. Returns its sha. */
  merge(login: string): string {
    this.#end(login);
    this.mergedAs = this.#world.repos.land(this.slug, `Merge pull request #${this.number} from ${this.branch}\n\n${this.title}`, this.files);
    return this.mergedAs;
  }

  close(login: string): void {
    this.#end(login);
  }

  reopen(): void {
    this.state = 'open';
    this.#ended = null;
  }

  // ── What GitHub answers ───────────────────────────────────────────────────

  describe() {
    const { number, title, state, mergedAs, mergeable, headSha, files } = this;
    const repo = { id: this.#world.repoId(this.slug), full_name: this.slug };
    return {
      number,
      title,
      html_url: this.url,
      state,
      merged: mergedAs !== null,
      merged_at: mergedAs === null ? null : this.#ended!.at,
      merged_by: mergedAs === null ? null : this.#ended!.by,
      closed_at: this.#ended?.at ?? null,
      // An open one has the sha of the merge GitHub tried.
      merge_commit_sha: mergedAs ?? this.#sha('trial merge'),
      mergeable: state === 'open' ? mergeable : null,
      draft: this.draft,
      comments: this.conversation.length,
      review_comments: this.lines.length,
      changed_files: files.length,
      head: { ref: this.branch, sha: headSha, repo: this.fromRepoId === null ? repo : { id: this.fromRepoId } },
      base: { ref: this.base, repo },
    };
  }

  events() {
    const reviewed = this.reviews.map((r) => ({ event: 'reviewed', actor: r.user }));
    return this.#ended === null ? reviewed : [...reviewed, { event: 'closed', actor: this.#ended.by }];
  }

  threads() {
    return this.lines
      .filter((c) => c.in_reply_to_id === undefined)
      .map((c) => ({ isResolved: this.resolved.has(c.id), comments: { nodes: [{ fullDatabaseId: String(c.id) }] } }));
  }

  /** Whether `sha` is a commit the branch has been at. */
  has(sha: string): boolean {
    return this.headSha === sha || this.#commits.has(sha);
  }

  #line(review: Review, comment: Pick<LineComment, 'path' | 'body' | 'in_reply_to_id'> & { line: number }): LineComment {
    const posted = { ...comment, id: this.#nextId(), pull_request_review_id: review.id, user: review.user, original_line: comment.line, created_at: this.#time(), updated_at: this.#time() };
    this.lines.push(posted);
    return posted;
  }

  #end(login: string): void {
    this.state = 'closed';
    this.#ended = { by: this.#world.account(login), at: this.#time() };
  }

  #time(): string {
    return githubTime(this.#world.now());
  }

  #sha(what: string): string {
    return createHash('sha1').update(`${this.slug}#${this.number}:${what}`).digest('hex');
  }
}

export class FakePullRequests {
  /** While set, GraphQL answers with errors, as it does when it is overloaded. */
  graphqlDown = false;
  /** While set, GitHub takes no comments. */
  commentsDown = false;
  readonly #world: Surroundings;
  readonly #pulls = new Map<string, FakePull>();
  #lastId = 5_000_000_000;

  constructor(world: Surroundings) {
    this.#world = world;
  }

  open(slug: string, number: number, branch: string, { files = ['src/a.ts'], title = 'Add search' }: { files?: (string | FakeFile)[]; title?: string } = {}): FakePull {
    const pull = new FakePull(this.#world, () => ++this.#lastId, { slug, number, branch, files, title });
    this.#pulls.set(`${slug}#${number}`, pull);
    return pull;
  }

  find(slug: string, number: number): FakePull | undefined {
    return this.#pulls.get(`${slug}#${number}`);
  }

  /** Whether `sha` is a commit of any pull request on `slug`. */
  has(slug: string, sha: string): boolean {
    return [...this.#pulls.values()].some((p) => p.slug === slug && p.has(sha));
  }

  /** The answer to a call about pull requests, or null when it is about something else. */
  answer({ method, slug, path, body }: RepoRequest): RepoAnswer | null {
    const found = (needs: RepoAnswer['needs'], what: unknown, more: Partial<RepoAnswer> = {}): RepoAnswer =>
      what === undefined ? { repo: slug, needs, body: { message: 'Not Found' }, status: 404 } : { repo: slug, needs, body: what, status: 200, ...more };
    const asked = /^\/collaborators\/([^/]+)\/permission$/.exec(path);
    if (asked) return found('metadata', this.#world.permission(decodeURIComponent(asked[1]!), slug) ?? undefined);

    const of = /^\/(pulls|issues)\/(\d+)(?:\/(.*))?$/.exec(path);
    const pull = of ? this.find(slug, Number(of[2])) : undefined;
    if (pull) {
      const about = `${of![1]}/${of![3] ?? ''}`;
      if (method === 'POST') return this.#post(pull, about, body as { body: string }, found);
      if (about === 'pulls/') return found('pull_requests', pull.describe());
      if (about === 'pulls/comments') return found('pull_requests', pull.lines, { paged: true });
      if (about === 'pulls/reviews') return found('pull_requests', pull.reviews, { paged: true });
      if (about === 'pulls/files') return found('pull_requests', pull.files.map((f) => (typeof f === 'string' ? { filename: f, status: 'modified' } : f)), { paged: true });
      if (about === 'issues/comments') return found('pull_requests', pull.conversation, { paged: true });
      if (about === 'issues/events') return found('pull_requests', pull.events(), { paged: true });
    }

    if (method === 'POST' && path === '/pulls') {
      const { title, head } = body as { title: string; head: string };
      const number = [...this.#pulls.values()].filter((p) => p.slug === slug).length + 1;
      return found('pull_requests', null, { status: 201, write: () => this.open(slug, number, head, { title }).describe() });
    }
    return null;
  }

  /** The one GraphQL question the factory asks: which threads are resolved. */
  graphql(slug: string, { variables }: { variables: { number: number } }): unknown {
    if (this.graphqlDown) return { data: null, errors: [{ message: 'Something went wrong' }] };
    const nodes = this.find(slug, variables.number)?.threads() ?? [];
    return { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } } };
  }

  #post(pull: FakePull, about: string, { body }: { body: string }, found: (needs: RepoAnswer['needs'], what: unknown, more?: Partial<RepoAnswer>) => RepoAnswer): RepoAnswer {
    if (this.commentsDown) return found('pull_requests', { message: 'Bad Gateway' }, { status: 502 });
    if (about === 'issues/comments') return found('pull_requests', null, { status: 201, write: () => pull.say(FACTORY_BOT, body) });
    const thread = /^pulls\/comments\/(\d+)\/replies$/.exec(about);
    const root = thread && pull.lines.find((c) => c.id === Number(thread[1]) && c.in_reply_to_id === undefined);
    if (!root) return found('pull_requests', undefined);
    return found('pull_requests', null, { status: 201, write: () => pull.comment(FACTORY_BOT, root.path, root.original_line, body, root.id) });
  }
}

/** GitHub's times are whole seconds. */
export const githubTime = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
