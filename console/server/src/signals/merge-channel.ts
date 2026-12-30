/**
 * The merge channel (ADR-055): what reached a repo's default branch since it was
 * last looked at, and a refresh of the knowledge that put out of date.
 */

import { and, asc, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaEvents, corelliaJobs } from '../db/schema.js';
import { driftedCategories, parseFactoryEvent, projectKnowledge, refreshProposal, type KnowledgeArtifact, type KnowledgeCategory } from '../factory.js';
import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import type { BranchHead, Changes, GitHubReader } from './github-reader.js';

/** Paths kept on the merge event. What drifted is decided from all of them. */
const MAX_RECORDED_PATHS = 300;

export class MergeChannel {
  readonly #db: NodePgDatabase;
  readonly #github: GitHubReader;
  readonly #proposals: PgProposalQueue;

  constructor(deps: { db: NodePgDatabase; github: GitHubReader; proposals: PgProposalQueue }) {
    this.#db = deps.db;
    this.#github = deps.github;
    this.#proposals = deps.proposals;
  }

  /** Record what `head` brought to the default branch, once however often it is seen. */
  async observe(repo: ReadyRepo, head: BranchHead): Promise<void> {
    const since = await this.#proposals.lastMerge(repo.repo);
    if (since === head.sha) return;
    const changes = await this.#changesSince(repo, since, head);
    // An older head: this look lost a race with a newer one, or the branch was moved back.
    if (changes === 'nothing') return;
    const categories = drifted(await this.#builtKnowledge(repo), changes);
    const paths = changes === 'too-many' ? [] : changes.map((c) => c.path).slice(0, MAX_RECORDED_PATHS);
    const url = `https://github.com/${repo.repo}/commit/${head.sha}`;
    const refresh = categories.length === 0 ? null : refreshProposal(repo, { sha: head.sha, categories, url });
    await this.#proposals.observeMerge(since, { repo: repo.repo, sha: head.sha, paths, categories }, refresh);
  }

  /** Everything since the last look; the head commit alone when there was none, or its commit is gone. */
  async #changesSince(repo: ReadyRepo, since: string | null, head: BranchHead): Promise<Changes | 'nothing'> {
    return (since === null ? null : await this.#github.changesBetween(repo, since, head.sha)) ?? head.changes;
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
