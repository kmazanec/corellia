/** What a managed worker reads from the repo registry (ADR-054, ADR-064). */

import type pg from 'pg';

/** Every registered repo's slug, in order. */
export async function registeredSlugs(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ slug: string }>('SELECT slug FROM corellia_repos ORDER BY slug');
  return rows.map((row) => row.slug);
}

/** The repo's registered default branch, or null when the repo is not registered. */
export async function registeredDefaultBranch(pool: pg.Pool, slug: string): Promise<string | null> {
  const { rows } = await pool.query<{ default_branch: string }>('SELECT default_branch FROM corellia_repos WHERE slug = $1', [slug]);
  return rows[0]?.default_branch ?? null;
}
