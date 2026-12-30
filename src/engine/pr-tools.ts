/**
 * `push_branch` and `open_pr` — the PR-opening boundary tools (ADR-025).
 *
 * Both tools run IN THE ENGINE PROCESS, not in any spawned child. The GitHub
 * token comes from a {@link GitTokenSource} at execute time — the job's own
 * repo-scoped credential (ADR-053), or the operator's `GITHUB_TOKEN` — and is
 * passed to git via GIT_ASKPASS (git-askpass.ts), never in argv or a URL. The
 * transcript and the event log never contain a credential (ADR-012).
 *
 * A job's credential also decides where the push goes: to its repo on GitHub
 * over HTTPS, whatever the checkout's remote says, with the checkout's hooks
 * and credential helpers off.
 *
 * One commit: `push_branch` commits the tree's work, resolves the branch to a
 *   commit, runs every gate over that commit and pushes that commit. A branch
 *   that moves meanwhile changes nothing about what leaves.
 *
 * Secret-value gate (secret-gate.ts): no secret value in the work, in any commit
 *   since the tree's base, or in a commit message.
 *
 * Process-clean gate (AC-20): `scanDiffForProcessLanguage` runs over what the
 *   push adds to the remote branch (or the full diff when that does not yet
 *   exist). A dirty diff refuses and names every offending file:line; nothing
 *   reaches the remote.
 *
 * Idempotence:
 *   - `push_branch`: a fast-forward repeat is allowed; git itself is
 *     idempotent for fast-forward pushes when the remote already has the ref.
 *   - `open_pr`:  a second call for the same treeId is refused and returns
 *     the existing URL, read from `pr-opened` events in the event log.
 */

import { execFile } from 'node:child_process';
import type { Goal } from '../contract/goal.js';
import type { ToolImpl } from '../contract/tool.js';
import type { EventStore } from '../contract/events.js';
import { githubRemote, TOKEN_ONLY_ARGS, withGitToken } from './git-askpass.js';
import { operatorGitToken, type GitTokenSource } from './git-token.js';
import { knownAssets } from '../eventlog/external-world.js';
import { isUnmodifiedDownload } from '../library/declared-needs-checks.js';
import { PLAIN_DIFF } from '../library/git-snapshot.js';
import { NO_REPO_PROGRAMS, runGit } from '../library/repo-git.js';
import { scanDiffForProcessLanguage, ALWAYS_DANGEROUS_PATTERNS } from './process-clean.js';
import { committedSecretRefusal, uncommittedSecretRefusal } from './secret-gate.js';
import { offOwnBranch } from './worktree.js';

// ---------------------------------------------------------------------------
// Fetch transport injection — isolates the GitHub REST path so tests never
// touch the network. The real implementation uses global `fetch` (zero deps,
// Node ≥18). Tests supply a stub that matches the same interface.
// ---------------------------------------------------------------------------

/** The minimal response surface `open_pr` reads from the GitHub REST API. */
export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/**
 * Injectable fetch transport. The real transport wraps global `fetch`; tests
 * supply a stub that never makes network calls.
 */
export type FetchTransport = (url: string, init: RequestInit) => Promise<FetchResponse>;

/** The real (global `fetch`) transport. Passes through to the platform fetch. */
export const realFetchTransport: FetchTransport = (url, init) => fetch(url, init) as Promise<FetchResponse>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Get the URL for a named remote (default `origin`), used for the tool's output
 * and the `branch-pushed` event. A checkout cloned with a token in its URL would
 * put that token in both, so any user part of an HTTP(S) URL is dropped. Returns
 * null if the remote is not configured.
 */
function getRemoteUrl(repoRoot: string, remote = 'origin'): string | null {
  try {
    return runGit(repoRoot, ['remote', 'get-url', remote]).trim().replace(/^(https?:\/\/)[^/@]*@/i, '$1');
  } catch {
    return null;
  }
}

/** Where a push goes, and the git settings it runs under. */
interface PushTarget {
  /** A remote name or a URL, as `git push` takes it. */
  to: string;
  /** The target as it is reported and recorded; carries no credential. */
  url: string;
  gitArgs: readonly string[];
}

/** The push target for a token: its own repo when it has one, else the checkout's remote. */
function pushTargetFor(source: GitTokenSource, repoRoot: string, remote: string): PushTarget | null {
  if (source.repo !== null) {
    const url = githubRemote(source.repo);
    return { to: url, url, gitArgs: TOKEN_ONLY_ARGS };
  }
  const url = getRemoteUrl(repoRoot, remote);
  return url === null ? null : { to: remote, url, gitArgs: NO_REPO_PROGRAMS };
}

/**
 * Stage and commit the worktree's current work onto the branch HEAD, if there is
 * any uncommitted change. The tree's build leaves write to the SHARED worktree
 * working tree but do not commit — the post-run collectTree commits, but that
 * runs AFTER the open-pr leaf. So push_branch must commit the work itself, or it
 * would push a branch HEAD that does not yet contain the feature (AC-4 cats run
 * #4: the PR carried no feature). `git add --all` respects .git/info/exclude, so
 * the lifecycle's node_modules/.venv symlinks (excluded at worktree creation) are
 * never staged. Returns the number of commits made (0 or 1).
 */
function commitWorktreeWork(repoRoot: string): number {
  runGit(repoRoot, ['add', '--all']);
  if (runGit(repoRoot, ['status', '--porcelain']).trim().length === 0) return 0;
  runGit(repoRoot, ['commit', '-m', 'feat: deliver tree work']);
  return 1;
}

/**
 * What pushing `sha` would add: the diff against the remote branch, or, before that
 * branch exists, against the newest commit the remote already has. Used by the
 * process-clean gate before pushing. Unmodified downloads are left out — their
 * text was written outside, so the factory's own vocabulary rules do not apply.
 *
 * Throws when the diff cannot be read, so an unreadable diff is never a clean one.
 */
async function getDiffForCleanCheck(
  repoRoot: string,
  sha: string,
  branch: string,
  remote: string,
  store: EventStore,
): Promise<string> {
  const range = pushRange(repoRoot, sha, branch, remote);
  const downloads = await unmodifiedDownloads(repoRoot, store);
  const exclusions = downloads.map((path) => `:(exclude,literal)${path}`);
  return runGit(repoRoot, ['diff', '--unified=0', ...PLAIN_DIFF, range, '--', '.', ...exclusions]);
}

/** The commits a push would send: since what the remote has, or since the first commit when it has none of them. */
function pushRange(repoRoot: string, sha: string, branch: string, remote: string): string {
  const revision = (args: string[]): string | null => {
    try {
      return runGit(repoRoot, args).trim();
    } catch {
      return null;
    }
  };
  const remoteBranch = `${remote}/${branch}`;
  if (revision(['rev-parse', '--verify', remoteBranch]) !== null) return `${remoteBranch}...${sha}`;
  const remoteRefs = revision(['for-each-ref', '--format=%(refname)', `refs/remotes/${remote}`]) ?? '';
  const shared = remoteRefs.length > 0 ? revision(['merge-base', sha, ...remoteRefs.split('\n')]) : null;
  const base = shared ?? runGit(repoRoot, ['rev-list', '--max-parents=0', sha]).split('\n')[0]!;
  return `${base}..${sha}`;
}

async function unmodifiedDownloads(repoRoot: string, store: EventStore): Promise<string[]> {
  const recorded = await knownAssets(store);
  const evidence = { assetAt: async (path: string) => recorded.get(path) ?? null };
  const paths: string[] = [];
  for (const path of recorded.keys()) {
    if (await isUnmodifiedDownload(path, repoRoot, evidence)) paths.push(path);
  }
  return paths;
}

/** Run `git push` of one commit to the branch, the token its sole credential. */
async function pushWithToken(repoRoot: string, sha: string, branch: string, target: PushTarget, token: string): Promise<void> {
  await withGitToken(
    token,
    (env) =>
      new Promise<void>((resolve, reject) => {
        execFile('git', [...target.gitArgs, '-C', repoRoot, 'push', target.to, `${sha}:refs/heads/${branch}`], { env }, (err) => {
          // Git's own stderr rides on the message; nothing in it may carry the token out.
          if (err) reject(new Error(`git push failed: ${err.message.replaceAll(token, '***')}`));
          else resolve();
        });
      }),
  );
}

/**
 * Note what the remote now has, as git itself does for a push to a named remote
 * but not for one to a URL. It is how the next push knows what it adds, and how
 * anyone tidying the checkout knows the branch's commits are safe elsewhere.
 */
function recordPushed(repoRoot: string, sha: string, branch: string, remote: string): void {
  try {
    runGit(repoRoot, ['update-ref', `refs/remotes/${remote}/${branch}`, sha]);
  } catch {
    // The push stands either way.
  }
}

// ---------------------------------------------------------------------------
// push_branch ToolImpl
// ---------------------------------------------------------------------------

/**
 * Options for the push_branch ToolImpl factory. Separating deps from the
 * `execute` closure simplifies testing.
 */
export interface PushBranchDeps {
  /** The tree's sandbox worktree root — where git commands are run. */
  worktreeRoot: string;
  /** The commit the tree branched from; everything after it is this tree's to answer for. */
  baseSha: string;
  /** The tree's branch name (e.g. `tree/<treeId>`). */
  branch: string;
  /** The treeId for event emission. */
  treeId: string;
  /** Append `branch-pushed` to the log on success. */
  store: EventStore;
  /**
   * The GitHub `owner/repo` slug of the push target (the repo the PR will be
   * opened against). Used by the process-clean gate to determine whether this
   * push targets the factory's own repo. Should match `OpenPrDeps.repoSlug`
   * at assembly time.
   */
  repoSlug?: string;
  /**
   * The GitHub `owner/repo` slug of the factory's own repo. When this equals
   * `repoSlug`, the process-clean gate narrows to ALWAYS_DANGEROUS_PATTERNS
   * (factory vocabulary is legitimate in factory-own-repo diffs). Absent or
   * unequal → full gate (ALWAYS_DANGEROUS + FOREIGN_REPO_ONLY patterns).
   *
   * Security invariant: narrowing is keyed on the ACTUAL push target identity,
   * not on goal.type. An improve-factory goal bound to a foreign repo slug
   * still receives the full gate.
   */
  factoryRepoSlug?: string;
  /**
   * The git remote to push to. Defaults to `'origin'`. Set this when the PR
   * target is a non-`origin` remote — e.g. a repo whose `origin` is a GitLab
   * host but which has a `github` mirror remote the PR is opened against (the
   * AC-4 cats case). The slug in `repoSlug` and this remote must name the same
   * GitHub repo.
   */
  remote?: string;
  /** Where the token comes from; defaults to the operator's `GITHUB_TOKEN`. */
  gitToken?: GitTokenSource;
  /** The repo's default branch, which is never pushed to. Absent when nobody has said which it is. */
  defaultBranch?: string;
}

/**
 * Factory that returns the `push_branch` ToolImpl for a specific tree. The
 * tool:
 *   1. Asks its {@link GitTokenSource} for the token at execute time, and
 *      pushes nothing when there is none.
 *   2. Commits the tree's work and runs the gates over the commit it will push.
 *   3. Asks for the token again and pushes that commit via `GIT_ASKPASS` — token
 *      never in argv. A job's source answers only while the job is still this worker's.
 *   4. Appends a `branch-pushed` event.
 *   5. A fast-forward repeat is allowed (git is idempotent for ff pushes).
 */
export function pushBranchTool(deps: PushBranchDeps): ToolImpl {
  const { worktreeRoot, baseSha, branch, treeId, store, repoSlug, factoryRepoSlug } = deps;
  const remote = deps.remote ?? 'origin';
  const gitToken = deps.gitToken ?? operatorGitToken();

  return {
    def: {
      name: 'push_branch',
      description:
        'Push the tree\'s branch to the bound repo\'s origin. Runs the process-clean gate before pushing — a dirty diff (factory-internal content) is refused with the offending file:line list. The GitHub token stays in the engine; it never appears in the transcript. A fast-forward repeat is allowed. A diff or a commit message that adds a secret value is refused with its file, line, and kind.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },

    async execute(goal: Goal, _args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
      // 1. Refuse before touching the worktree when the push may not happen at
      //    all: work reaches the default branch by review, never from here.
      if (branch === deps.defaultBranch) {
        return { ok: false, output: `push_branch: ${branch} is the repo's default branch; the factory only pushes branches of its own.` };
      }
      const credential = await gitToken.token();
      if (!credential.ok) return { ok: false, output: `push_branch: ${credential.reason}` };

      // 2. Resolve where the push goes: the job's own repo, or the checkout's
      //    remote (default 'origin'; the harness may bind a different one, e.g. a
      //    `github` mirror when origin is GitLab).
      const target = pushTargetFor(gitToken, worktreeRoot, remote);
      if (target === null) {
        return {
          ok: false,
          output: `push_branch: no "${remote}" remote is configured for this worktree's repo.`,
        };
      }

      const elsewhere = offOwnBranch(worktreeRoot, branch);
      if (elsewhere !== null) return { ok: false, output: `push_branch: ${elsewhere}` };

      // 2a. A secret value is refused before it enters the branch's history.
      const uncommitted = uncommittedSecretRefusal(worktreeRoot);
      if (uncommitted !== null) return { ok: false, output: `push_branch: ${uncommitted}` };

      // 2b. Commit the tree's uncommitted work onto the branch HEAD BEFORE the
      //     clean gate + push. The build leaves wrote to the shared worktree but
      //     did not commit (collectTree runs only after the whole tree, i.e. after
      //     this open-pr leaf). Without this the branch HEAD has no feature commit
      //     and the PR carries nothing (AC-4 cats run #4).
      let sha: string;
      try {
        commitWorktreeWork(worktreeRoot);
        sha = runGit(worktreeRoot, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]).trim();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, output: `push_branch: failed to commit worktree work: ${msg}` };
      }

      // From here on the commit is what counts, whatever the branch does next.
      const committed = committedSecretRefusal(worktreeRoot, baseSha, sha);
      if (committed !== null) return { ok: false, output: `push_branch: ${committed}` };

      // 3. Process-clean gate (AC-20, ADR-025). Run over the diff before any
      //    push; a dirty diff refuses naming offending file:line; nothing reaches
      //    the remote.
      //
      //    Target-aware pattern selection (security: keyed on ACTUAL push target,
      //    NOT on goal.type):
      //      - repoSlug === factoryRepoSlug (both set and equal) → this push's
      //        declared target IS the factory's own repo. Factory vocabulary
      //        (corellia, improve-factory, toolimpl, etc.) is legitimate in
      //        factory source diffs. Apply only ALWAYS_DANGEROUS_PATTERNS.
      //      - Otherwise (foreign repo, or factoryRepoSlug unset) → apply the full
      //        PROCESS_CLEAN_PATTERNS set (always-dangerous + foreign-repo-only).
      //        This is the safe default and covers the case where an improve-factory
      //        goal tree is bound to a foreign repo slug — the gate does NOT narrow
      //        based on goal.type alone.
      const isFactoryRepo =
        repoSlug !== undefined &&
        factoryRepoSlug !== undefined &&
        repoSlug === factoryRepoSlug;
      const patterns = isFactoryRepo ? ALWAYS_DANGEROUS_PATTERNS : undefined; // undefined → full set (default)
      let diff: string;
      try {
        diff = await getDiffForCleanCheck(worktreeRoot, sha, branch, remote, store);
      } catch (e) {
        const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
        return { ok: false, output: `push_branch: could not read the diff for the process-clean gate (${msg})` };
      }
      const cleanResult = scanDiffForProcessLanguage(diff, patterns);
      if (!cleanResult.ok) {
        const lines = cleanResult.offenses.slice(0, 20).join('\n');
        const truncated = cleanResult.offenses.length > 20
          ? `\n...and ${cleanResult.offenses.length - 20} more`
          : '';
        return {
          ok: false,
          output:
            `push_branch: process-clean gate rejected the diff — factory-internal content detected.\n` +
            `Offending locations:\n${lines}${truncated}`,
        };
      }

      // 4. Push via GIT_ASKPASS — token never in argv. The token is asked for
      //    again: the gate can take long enough for the job to be lost.
      const latest = await gitToken.token();
      if (!latest.ok) return { ok: false, output: `push_branch: ${latest.reason}` };
      try {
        await pushWithToken(worktreeRoot, sha, branch, target, latest.token);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, output: `push_branch: ${msg}` };
      }
      if (target.to === target.url) recordPushed(worktreeRoot, sha, branch, remote);

      // 5. Append branch-pushed event.
      await store.append({
        type: 'branch-pushed',
        at: Date.now(),
        goalId: goal.id,
        treeId,
        branch,
        remote: target.url,
        sha,
      });

      return {
        ok: true,
        output: `push_branch: pushed ${branch} to ${target.url}`,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// open_pr ToolImpl
// ---------------------------------------------------------------------------

/**
 * Options for the open_pr ToolImpl factory.
 */
export interface OpenPrDeps {
  /** The tree's branch name (e.g. `tree/<treeId>`). */
  branch: string;
  /** The treeId — used for idempotence guard (pr-opened lookup) and event. */
  treeId: string;
  /** The GitHub owner/repo slug, e.g. `acme/factory`. Derived from origin URL at factory config time. */
  repoSlug: string;
  /** Append `pr-opened` to the log on success. */
  store: EventStore;
  /** Injectable fetch transport; defaults to `realFetchTransport` in production. */
  fetchTransport?: FetchTransport;
  /** Where the token comes from; defaults to the operator's `GITHUB_TOKEN`. */
  gitToken?: GitTokenSource;
  /** The branch a PR is opened against unless the call names another; defaults to `main`. */
  defaultBranch?: string;
}

/**
 * Extract `owner/repo` from a GitHub remote URL. Handles HTTPS and SSH forms:
 *   https://github.com/owner/repo.git  →  owner/repo
 *   git@github.com:owner/repo.git      →  owner/repo
 * Returns null if the URL is not a recognised GitHub remote.
 */
export function extractRepoSlug(url: string): string | null {
  // HTTPS: https://github.com/owner/repo[.git]
  const https = url.match(/^https?:\/\/[^/]*github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/)?$/i);
  if (https?.[1]) return https[1];

  // SSH: git@github.com:owner/repo[.git]
  const ssh = url.match(/^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/i);
  if (ssh?.[1]) return ssh[1];

  return null;
}

/**
 * Factory that returns the `open_pr` ToolImpl for a specific tree. The tool:
 *   1. Checks the event log for a prior `pr-opened` for this treeId —
 *      idempotence: refuses with the existing URL on a repeat call.
 *   2. Asks its {@link GitTokenSource} for the token at execute time.
 *   3. Calls the GitHub REST API (POST /repos/{owner}/{repo}/pulls) via the
 *      injectable fetch transport.
 *   4. Returns the PR URL and appends a `pr-opened` event.
 *
 * No merge/approve/close capability — structural (ADR-025, R13).
 */
export function openPrTool(deps: OpenPrDeps): ToolImpl {
  const { branch, treeId, repoSlug, store, fetchTransport = realFetchTransport, gitToken = operatorGitToken(), defaultBranch = 'main' } = deps;

  return {
    def: {
      name: 'open_pr',
      description:
        'Open a pull request for the tree\'s branch on the bound GitHub repo. The body should carry proof artifacts, learned notes, and commit SHAs. Idempotent: a second call for the same tree refuses and returns the existing PR URL. No merge, approve, or close capability exists.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'PR title (concise, human-readable).' },
          body: {
            type: 'string',
            description:
              'PR body in Markdown. Include: proof artifacts, learned notes, commit SHAs, and context for the reviewer.',
          },
          base: {
            type: 'string',
            description: `Base branch for the PR (defaults to "${defaultBranch}").`,
          },
        },
        required: ['title', 'body'],
      },
    },

    async execute(goal: Goal, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
      // 1. Idempotence: check the event log for a prior pr-opened for this treeId.
      const allEvents = await store.list({ type: 'pr-opened' });
      const prior = allEvents.find(
        (e) => e.type === 'pr-opened' && e.treeId === treeId,
      );
      if (prior && prior.type === 'pr-opened') {
        return {
          ok: false,
          output:
            `open_pr: a PR for tree "${treeId}" already exists: ${prior.url}\n` +
            `Call push_branch again if you have new commits to add, but open_pr is a one-shot operation.`,
        };
      }

      // 2. Ask for the token at execute time.
      const credential = await gitToken.token();
      if (!credential.ok) return { ok: false, output: `open_pr: ${credential.reason}` };

      // 3. Validate args.
      const title = typeof args['title'] === 'string' ? args['title'].trim() : '';
      const body = typeof args['body'] === 'string' ? args['body'] : '';
      const base = typeof args['base'] === 'string' && args['base'].trim()
        ? args['base'].trim()
        : defaultBranch;

      if (!title) {
        return { ok: false, output: 'open_pr: "title" must be a non-empty string.' };
      }

      // 4. Call the GitHub REST API.
      const apiUrl = `https://api.github.com/repos/${repoSlug}/pulls`;
      let response: FetchResponse;
      try {
        response = await fetchTransport(apiUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${credential.token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ title, body, head: branch, base }),
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, output: `open_pr: fetch failed: ${msg}` };
      }

      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const json = await response.json() as Record<string, unknown>;
          if (typeof json['message'] === 'string') detail = json['message'];
        } catch { /* ignore json parse errors */ }
        return { ok: false, output: `open_pr: GitHub API error: ${detail}` };
      }

      let prUrl: string;
      try {
        const json = await response.json() as Record<string, unknown>;
        prUrl = typeof json['html_url'] === 'string' ? json['html_url'] : '';
        if (!prUrl) throw new Error('html_url missing from GitHub response');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, output: `open_pr: could not read PR URL from GitHub response: ${msg}` };
      }

      // 5. Append pr-opened event.
      await store.append({
        type: 'pr-opened',
        at: Date.now(),
        goalId: goal.id,
        treeId,
        branch,
        url: prUrl,
      });

      return { ok: true, output: `open_pr: PR opened: ${prUrl}` };
    },
  };
}
