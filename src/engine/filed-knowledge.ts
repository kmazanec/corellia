/**
 * What the event log knows about one repo, found by the name it is filed under
 * and checked against the checkout in hand (ADR-065).
 *
 * The store decides whose events can be read at all: a job is given one that
 * holds only what concerns it. The name only says which of those are about this
 * repo, in whatever directory and on whatever machine each was learned.
 */

import { execFileSync } from 'node:child_process';

import type { EventStore } from '../contract/events.js';
import type { KnowledgeArtifact, RegionFacts } from '../contract/knowledge.js';
import { projectKnowledge } from '../eventlog/projections.js';
import type { KnowledgeForCoverage } from '../library/coverage.js';

/** A dive's facts, and whether the code they describe is still as it was when they were written. */
export type CheckedRegionFacts = RegionFacts & { unchanged: boolean };

/** The latest artifact of each category filed under `repo`. */
export async function filedArtifacts(store: EventStore, repo: string): Promise<KnowledgeArtifact[]> {
  const view = projectKnowledge(await store.list({ type: 'knowledge-written' }));
  return [...view.artifacts.values()].map((entry) => entry.artifact).filter((artifact) => artifact.repo === repo);
}

/** The latest facts of each region filed under `repo`, checked against the checkout at `repoRoot`. */
export async function filedRegionFacts(store: EventStore, repo: string, repoRoot: string): Promise<CheckedRegionFacts[]> {
  const view = projectKnowledge(await store.list({ type: 'knowledge-facts-written' }));
  const headSha = gitHeadSha(repoRoot);
  const changedSince = changesUpTo(repoRoot, headSha);
  return [...view.diveFacts.values()]
    .filter((facts) => facts.repo === repo)
    .map((facts) => ({ ...facts, unchanged: isUnchanged(facts, changedSince(facts.generatedAtSha)) }));
}

/** What the coverage gate asks: which knowledge exists, how old it is, and where the checkout is now. */
export async function coverageKnowledge(store: EventStore, repo: string, repoRoot: string): Promise<KnowledgeForCoverage> {
  const [artifacts, regionFacts] = await Promise.all([
    filedArtifacts(store, repo),
    filedRegionFacts(store, repo, repoRoot),
  ]);
  return {
    repo,
    headSha: gitHeadSha(repoRoot),
    artifacts: artifacts.map(({ category, generatedAtSha }) => ({ repoRoot, category, generatedAtSha })),
    regionFacts: regionFacts.map(({ region, generatedAtSha, unchanged }) => ({ repoRoot, region, generatedAtSha, unchanged })),
  };
}

/** The current HEAD of the checkout at `repoRoot`. */
export function gitHeadSha(repoRoot: string): string {
  return git(repoRoot, 'rev-parse', 'HEAD')?.trim() ?? 'no-sha';
}

/**
 * The commit that describes `read`, the paths somebody has read in the worktree at
 * `root`. No commit does when one of them has changed since the last: that commit
 * is then marked, which makes it no commit's name, so a later reader takes what was
 * learned for out of date and checks it or learns it again.
 */
export function commitRead(root: string, read: readonly string[]): string {
  const status = git(root, '--no-optional-locks', 'status', '--porcelain', '--no-renames', '--untracked-files=all', '-z');
  const changed = status?.split('\0').map((entry) => entry.slice(3)).filter((path) => path.length > 0);
  const isClean = changed !== undefined && !touches(read, changed);
  return isClean ? gitHeadSha(root) : `${gitHeadSha(root)}+uncommitted`;
}

/** Whether one path is the other, or holds it. An empty path is the whole repo. */
export function pathsOverlap(a: string, b: string): boolean {
  const [left, right] = [a, b].map((path) => path.replace(/\/+$/, '')) as [string, string];
  if (left === '' || right === '') return true;
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/** A region is unchanged when neither it nor any file its facts are anchored in has been touched. */
function isUnchanged({ region, facts }: RegionFacts, changed: readonly string[] | null): boolean {
  if (changed === null) return false;
  return !touches([region, ...anchoredPaths(facts)], changed);
}

/** The files a dive's facts point into, which need not be in the region it was sent to. */
export function anchoredPaths(facts: RegionFacts['facts']): string[] {
  return facts.flatMap((fact) => fact.anchors.map((anchor) => anchor.path));
}

function touches(read: readonly string[], changed: readonly string[]): boolean {
  return changed.some((path) => read.some((entry) => pathsOverlap(entry, path)));
}

/**
 * The paths that differ between an earlier commit and `headSha`, asked of git once
 * per commit. Null when the checkout does not have that commit: it was made on a
 * branch that went no further, or in another clone.
 */
function changesUpTo(repoRoot: string, headSha: string): (sha: string) => readonly string[] | null {
  const known = new Map<string, readonly string[] | null>([[headSha, []]]);
  return (sha) => {
    if (!known.has(sha)) known.set(sha, changedPaths(repoRoot, sha, headSha));
    return known.get(sha) ?? null;
  };
}

function changedPaths(repoRoot: string, from: string, to: string): readonly string[] | null {
  // A sha read back from the log goes on git's command line, so it has to be one.
  if (![from, to].every((sha) => /^[0-9a-f]{7,64}$/.test(sha))) return null;
  const out = git(repoRoot, 'diff', '--name-only', '--no-renames', '-z', from, to, '--');
  return out === undefined ? null : out.split('\0').filter((path) => path.length > 0);
}

function git(repoRoot: string, ...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 });
  } catch {
    return undefined;
  }
}
