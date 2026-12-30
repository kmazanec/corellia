/**
 * GitHub's signals (ADR-055): merges to the default branch, its CI, and issues
 * labelled for the factory.
 *
 * Webhooks and the poll lead to the same reads. A delivery is trusted only to say
 * which repo to look at, so a forged, late, or repeated one can at most cause a
 * look that finds nothing new. Repos that are not enabled are never looked at.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { CI_KEY, failingCiProposal, issueKey, issueProposal, repoFields } from '../factory.js';
import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import { readyRepo, readyRepos, type ReadyRepo } from '../proposals/ready-repos.js';
import type { PullRequestFollower } from '../pull-requests/pull-request-follower.js';
import type { BranchHead, GitHubReader, OpenIssue } from './github-reader.js';
import { MergeChannel } from './merge-channel.js';

/** The label that puts an issue before the factory's people, unless the operator names another. */
export const DEFAULT_ISSUE_LABEL = 'corellia';

/** The deliveries that may say something happened worth looking at. */
const SIGNALS: ReadonlySet<string> = new Set(['push', 'check_suite', 'issues']);

/** The parts of a delivery that say where to look. Anything may be missing or of another type. */
export interface SignalDelivery {
  ref?: unknown;
  action?: unknown;
  repository?: { full_name?: unknown } | null;
  check_suite?: { head_branch?: unknown } | null;
  issue?: { number?: unknown } | null;
}

export class GitHubSignals {
  readonly #db: NodePgDatabase;
  readonly #github: GitHubReader;
  readonly #proposals: PgProposalQueue;
  readonly #merges: MergeChannel;
  readonly #label: string;
  readonly #log: (line: string) => void;
  /** Repos already reported as not letting the App read issues. */
  readonly #unreadable = new Set<string>();

  constructor(deps: {
    db: NodePgDatabase;
    github: GitHubReader;
    proposals: PgProposalQueue;
    pullRequests: Pick<PullRequestFollower, 'landed'>;
    issueLabel?: string;
    log?: (line: string) => void;
  }) {
    this.#db = deps.db;
    this.#github = deps.github;
    this.#proposals = deps.proposals;
    this.#merges = new MergeChannel(deps);
    this.#label = deps.issueLabel ?? DEFAULT_ISSUE_LABEL;
    this.#log = deps.log ?? ((line) => console.log(line));
  }

  /** Look where one authenticated delivery points. Events that are not signals are ignored. */
  async handle(event: string, delivery: SignalDelivery): Promise<void> {
    const slug = delivery.repository?.full_name;
    if (!SIGNALS.has(event) || typeof slug !== 'string') return;
    const repo = await readyRepo(this.#db, slug);
    if (repo === null) return;
    const number = delivery.issue?.number;
    if (event === 'push' && delivery.ref === `refs/heads/${repo.defaultBranch}`) await this.#defaultBranch(repo, 'merges');
    if (event === 'check_suite' && delivery.action === 'completed' && delivery.check_suite?.head_branch === repo.defaultBranch) await this.#defaultBranch(repo, 'ci');
    if (event === 'issues' && typeof number === 'number' && Number.isSafeInteger(number) && number > 0) await this.#issue(repo, number);
  }

  /** Look at every enabled repo, for hosts GitHub cannot reach and deliveries that were lost. */
  async poll(): Promise<void> {
    for (const repo of await readyRepos(this.#db)) {
      for (const look of [() => this.#defaultBranch(repo, 'both'), () => this.#issues(repo)]) {
        await look().catch((err: unknown) => this.#log(`[console] reading signals of ${repo.repo} failed: ${err instanceof Error ? err.message : 'unknown error'}`));
      }
    }
  }

  async #defaultBranch(repo: ReadyRepo, about: 'merges' | 'ci' | 'both'): Promise<void> {
    const head = await this.#github.defaultHead(repo);
    if (head === null) return;
    if (about !== 'ci') await this.#merges.observe(repo, head);
    if (about !== 'merges') await this.#ci(repo, head);
  }

  async #ci(repo: ReadyRepo, { sha }: BranchHead): Promise<void> {
    const ci = await this.#github.ciState(repo, sha);
    if (ci.state === 'failing') await this.#proposals.offer(failingCiProposal(repo, { sha, checks: ci.checks }));
    if (ci.state === 'passing') await this.#proposals.resolve({ ...repoFields(repo), dedupeKey: CI_KEY }, 'CI passes on the default branch again');
  }

  async #issue(repo: ReadyRepo, number: number): Promise<void> {
    const issue = await this.#github.issue(repo, number);
    if (issue === null) return;
    if (issue !== 'gone' && this.#isLabelled(issue)) return this.#offerIssue(repo, issue);
    await this.#withdrawIssue(repo, number);
  }

  async #issues(repo: ReadyRepo): Promise<void> {
    const listed = await this.#github.labelledIssues(repo, this.#label);
    if (listed === null) {
      if (!this.#unreadable.has(repo.repo)) this.#log(`[console] the GitHub App cannot read issues of ${repo.repo}, so labelled ones there are not seen`);
      this.#unreadable.add(repo.repo);
      return;
    }
    const wanted = listed.issues.filter((i) => this.#isLabelled(i));
    for (const issue of wanted) await this.#offerIssue(repo, issue);
    if (listed.complete) await this.#withdrawUnlisted(repo, new Set(wanted.map((i) => issueKey(i.number))));
  }

  async #offerIssue(repo: ReadyRepo, issue: OpenIssue): Promise<void> {
    await this.#proposals.offer(issueProposal(repo, this.#label, issue));
  }

  async #withdrawUnlisted(repo: ReadyRepo, listed: ReadonlySet<string>): Promise<void> {
    for (const { proposal } of await this.#proposals.list({ places: [repoFields(repo)], state: 'open' })) {
      const key = proposal.dedupeKey ?? '';
      if (!key.startsWith(issueKey('')) || listed.has(key)) continue;
      await this.#withdrawIssue(repo, key.slice(issueKey('').length));
    }
  }

  async #withdrawIssue(repo: ReadyRepo, number: number | string): Promise<void> {
    await this.#proposals.withdraw({ ...repoFields(repo), dedupeKey: issueKey(number) }, `issue #${number} is closed or no longer labelled "${this.#label}"`);
  }

  /** GitHub compares label names without regard to case. */
  #isLabelled({ labels }: OpenIssue): boolean {
    return labels.some((l) => l.toLowerCase() === this.#label.toLowerCase());
  }
}
