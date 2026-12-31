/**
 * The merge channel (ADR-055): what reached a repo's default branch since it was
 * last looked at, a refresh of the knowledge that put out of date, and which of the
 * factory's own pull requests it takes back out (ADR-066).
 */

import { and, asc, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaEvents, corelliaJobs } from '../db/schema.js';
import { driftedCategories, parseFactoryEvent, projectKnowledge, refreshProposal, type KnowledgeArtifact, type KnowledgeCategory } from '../factory.js';
import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import type { PullRequestFollower } from '../pull-requests/pull-request-follower.js';
import type { BranchHead, Changes, GitHubReader, Landed } from './github-reader.js';

/** Paths kept on the merge event. What drifted is decided from all of them. */
const MAX_RECORDED_PATHS = 300;

export class MergeChannel {
  readonly #db: NodePgDatabase;
  readonly #github: GitHubReader;
  readonly #proposals: PgProposalQueue;
  readonly #pullRequests: Pick<PullRequestFollower, 'landed'>;

  constructor(deps: { db: NodePgDatabase; github: GitHubReader; proposals: PgProposalQueue; pullRequests: Pick<PullRequestFollower, 'landed'> }) {
    this.#db = deps.db;
    this.#github = deps.github;
    this.#proposals = deps.proposals;
    this.#pullRequests = deps.pullRequests;
  }

  /** Record what `head` brought to the default branch, once however often it is seen. */
  async observe(repo: ReadyRepo, head: BranchHead): Promise<void> {
    const since = await this.#proposals.lastMerge(repo.repo);
    if (since === head.sha) return;
    const landed = await this.#landedSince(repo, since, head);
    // An older head: this look lost a race with a newer one, or the branch was moved back.
    if (landed === 'nothing') return;
    const { changes, commits } = landed;
    // Before the merge is recorded, after which these commits are not looked at again.
    await this.#pullRequests.landed(repo, commits);
    const categories = drifted(await this.#builtKnowledge(repo), changes);
    const paths = changes === 'too-many' ? [] : changes.map((c) => c.path).slice(0, MAX_RECORDED_PATHS);
    const url = `https://github.com/${repo.repo}/commit/${head.sha}`;
    const refresh = categories.length === 0 ? null : refreshProposal(repo, { sha: head.sha, categories, url });
    await this.#proposals.observeMerge(since, { repo: repo.repo, sha: head.sha, paths, categories }, refresh);
  }

  /** Everything since the last look; the head commit alone when there was none, or its commit is gone. */
  async #landedSince(repo: ReadyRepo, since: string | null, head: BranchHead): Promise<Landed | 'nothing'> {
    return (since === null ? null : await this.#github.landedBetween(repo, since, head.sha)) ?? head;
  }

  /** What jobs of this org have learned about the repo, and a later job can be given: only what is filed under a repo. */
  async #builtKnowledge({ repoId, orgId }: ReadyRepo): Promise<KnowledgeArtifact[]> {
    const jobs = this.#db.select({ id: corelliaJobs.id }).from(corelliaJobs).where(and(eq(corelliaJobs.repoId, repoId), eq(corelliaJobs.orgId, orgId)));
    const rows = await this.#db
      .select({ payload: corelliaEvents.payload })
      .from(corelliaEvents)
      .where(and(eq(corelliaEvents.type, 'knowledge-written'), inArray(corelliaEvents.jobId, jobs)))
      .orderBy(asc(corelliaEvents.id));
    const events = rows.map((r) => parseFactoryEvent(r.payload)).filter((e) => e !== null);
    return [...projectKnowledge(events).artifacts.values()].map((entry) => entry.artifact).filter((artifact) => artifact.repo !== undefined);
  }
}

function drifted(built: KnowledgeArtifact[], changes: Changes): KnowledgeCategory[] {
  return changes === 'too-many' ? [...new Set(built.map((a) => a.category))] : driftedCategories(built, changes);
}
