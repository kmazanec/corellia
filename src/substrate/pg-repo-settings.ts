/**
 * What a job needs to know about the repo it runs on, as the repo's admins set
 * it in the registry (ADR-054).
 *
 * Whether a queued job may be claimed is a separate question, asked about many
 * repos at once under the claim lock (`pg-claim-facts.ts`). This is the whole
 * row for one repo: the control plane reads it to commission a job, and a worker
 * can read it to prepare the repo's checkout.
 */

import type pg from 'pg';

import type { DeclaredCaptures } from '../contract/capture.js';
import type { DeclaredScripts } from '../library/script-runner.js';

export interface RepoSettings {
  /** `owner/name` as GitHub spells it: the key jobs use. */
  slug: string;
  /** The org whose installation covers the repo. */
  orgId: string;
  /** Only a `ready` repo takes jobs. */
  status: string;
  /** GitHub's own id, which survives a rename. */
  githubId: string | null;
  /** The branch work starts from. */
  defaultBranch: string;
  /** The most one job may spend here, in dollars; null for the factory's default. */
  ceilingUsd: number | null;
  declaredScripts: DeclaredScripts;
  declaredCaptures: DeclaredCaptures;
  /** Whether the factory sees the pull requests it opens here through review (ADR-066). */
  followPullRequests: boolean;
  /** Why the repo is not `ready`, when something went wrong. */
  lastError: string | null;
  /** How many times the repo was removed before it was registered again (`pg-repo-removal.ts`). */
  removals: number;
}

interface Row {
  slug: string;
  org_id: string;
  status: string;
  github_id: string | null;
  default_branch: string;
  ceiling_usd: number | null;
  declared_scripts: DeclaredScripts;
  declared_captures: DeclaredCaptures;
  follow_pull_requests: boolean;
  last_error: string | null;
  removals: number;
}

/** Every registered repo's slug, in order. */
export async function registeredSlugs(c: pg.Pool | pg.ClientBase): Promise<string[]> {
  const { rows } = await c.query<{ slug: string }>('SELECT slug FROM corellia_repos ORDER BY slug');
  return rows.map((row) => row.slug);
}

/** The repo's settings, or null when it is not in the registry. GitHub ignores case in names, so this does too. */
export async function readRepoSettings(c: pg.Pool | pg.ClientBase, repo: string): Promise<RepoSettings | null> {
  const { rows } = await c.query<Row>(
    `SELECT r.slug, r.org_id, r.status, r.github_id, r.default_branch, r.ceiling_usd, r.declared_scripts, r.declared_captures, r.follow_pull_requests, r.last_error,
            COALESCE(gone.removals, 0) AS removals
     FROM corellia_repos r LEFT JOIN corellia_repo_removals gone ON gone.github_id = r.github_id
     WHERE lower(r.slug) = lower($1)`,
    [repo],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    slug: row.slug,
    orgId: row.org_id,
    status: row.status,
    githubId: row.github_id,
    defaultBranch: row.default_branch,
    ceilingUsd: row.ceiling_usd,
    declaredScripts: row.declared_scripts,
    declaredCaptures: row.declared_captures,
    followPullRequests: row.follow_pull_requests,
    lastError: row.last_error,
    removals: row.removals,
  };
}
