/**
 * `push_branch` and `open_pr` — the PR-opening boundary tools (ADR-025).
 *
 * Both tools run IN THE ENGINE PROCESS, not in any spawned child. The GitHub
 * token comes from a {@link GitTokenSource} at execute time — the job's own
 * repo-scoped credential (ADR-053), or the operator's `GITHUB_TOKEN` — and is
 * passed to git via GIT_ASKPASS (never placed in argv). The transcript and
 * the event log never contain a credential (ADR-012).
 *
 * Token-passing approach: GIT_ASKPASS.
 *   Rationale: placing the token in a remote URL (https://token@host) would
 *   expose it in `git remote -v` output and in reflog messages — both
 *   user-visible, both risk surfaces. GIT_ASKPASS provides the token to git's
 *   credential-query path via a tiny helper script that writes the token to
 *   stdout; the token never appears in argv (no ps-visible leak) and git does
 *   not write it to any log. The helper is written to a secure tmpfile, chmod
 *   0700, referenced via GIT_ASKPASS, then deleted after push — it is never
 *   left on disk. On failure the cleanup still runs (try/finally).
 *
 * A job's credential also decides where the push goes: to its repo on GitHub
 * over HTTPS, whatever the checkout's remote says, with the checkout's hooks
 * and credential helpers off. Hooks run as children that could ask the askpass
 * helper for the token, and a helper could answer in the token's place or
 * store it.
 *
 * Process-clean gate (AC-20): `push_branch` runs `scanDiffForProcessLanguage`
 *   over `git diff HEAD origin/<branch>` (or the full diff when the remote
 *   branch does not yet exist) before pushing. A dirty diff refuses and names
 *   every offending file:line; nothing reaches the remote.
 *
 * Idempotence:
 *   - `push_branch`: a fast-forward repeat is allowed; git itself is
 *     idempotent for fast-forward pushes when the remote already has the ref.
 *   - `open_pr`:  a second call for the same treeId is refused and returns
 *     the existing URL, read from `pr-opened` events in the event log.
 */

import { execFileSync, execFile } from 'node:child_process';
import { writeFileSync, unlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import type { Goal } from '../contract/goal.js';
import type { ToolImpl } from '../contract/tool.js';
import type { EventStore } from '../contract/events.js';
import { operatorGitToken, type GitTokenSource } from './git-token.js';
import { knownAssets } from '../eventlog/external-world.js';
import { isUnmodifiedDownload } from '../library/declared-needs-checks.js';
import { scanDiffForProcessLanguage, ALWAYS_DANGEROUS_PATTERNS } from './process-clean.js';
import { scrubEnv } from './scrub-env.js';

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
 * Write a tiny GIT_ASKPASS helper to a secure tmpfile, set it executable, and
 * return its path. Git runs it once per prompt, with the prompt as its
 * argument: the username is `x-access-token`, which GitHub expects beside an
 * installation token and accepts beside any other, and the password is the
 * token. Caller MUST delete the file after use (try/finally).
 *
 * The token never appears in argv or any git command string — only inside the
 * helper file's content, which is 0700 and tmpdir-scoped.
 */
function writeAskpassHelper(token: string): string {
  const name = `corellia-askpass-${randomBytes(8).toString('hex')}.sh`;
  const path = join(tmpdir(), name);
  // A GitHub token is an alphanumeric opaque string; quoting it keeps the
  // script well formed if one ever is not.
  const quoted = `'${token.replace(/'/g, "'\\''")}'`;
  writeFileSync(
    path,
    `#!/bin/sh\ncase "$1" in\n  Username*) printf '%s\\n' x-access-token ;;\n  *) printf '%s\\n' ${quoted} ;;\nesac\n`,
    { mode: 0o700 },
  );
  chmodSync(path, 0o700);
  return path;
}

/**
 * Get the URL for a named remote (default `origin`), used for the tool's output
 * and the `branch-pushed` event. A checkout cloned with a token in its URL would
 * put that token in both, so any user part of an HTTP(S) URL is dropped. Returns
 * null if the remote is not configured.
 */
function getRemoteUrl(repoRoot: string, remote = 'origin'): string | null {
  try {
    return execFileSync('git', ['-C', repoRoot, 'remote', 'get-url', remote], {
      stdio: 'pipe',
      encoding: 'utf-8',
    }).trim().replace(/^(https?:\/\/)[^/@]*@/i, '$1');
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
  gitArgs: string[];
}

/** The push target for a token: its own repo when it has one, else the checkout's remote. */
function pushTargetFor(source: GitTokenSource, repoRoot: string, remote: string): PushTarget | null {
  if (source.repo !== null) {
    const url = `https://github.com/${source.repo}.git`;
    return { to: url, url, gitArgs: ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper='] };
  }
  const url = getRemoteUrl(repoRoot, remote);
  return url === null ? null : { to: remote, url, gitArgs: [] };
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
  execFileSync('git', ['-C', repoRoot, 'add', '--all'], { stdio: 'pipe' });
  const status = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], {
    stdio: 'pipe', encoding: 'utf-8',
  }).trim();
  if (status.length === 0) return 0;
  execFileSync('git', ['-C', repoRoot, 'commit', '-m', 'feat: deliver tree work'], { stdio: 'pipe' });
  return 1;
}

/** Room for a diff that vendors a large text file, which git prints in full. */
const DIFF_MAX_BYTES = 256 * 1024 * 1024;

/**
 * What this push would add: the diff against the remote branch, or, before that
 * branch exists, against the newest commit the remote already has. Used by the
 * process-clean gate before pushing. Unmodified downloads are left out — their
 * text was written outside, so the factory's own vocabulary rules do not apply.
 *
 * Throws when the diff cannot be read, so an unreadable diff is never a clean one.
 */
async function getDiffForCleanCheck(
  repoRoot: string,
  branch: string,
  remote: string,
  store: EventStore,
): Promise<string> {
  const range = pushRange(repoRoot, branch, remote);
  if (range === null) return '';
  const downloads = await unmodifiedDownloads(repoRoot, store);
  const exclusions = downloads.map((path) => `:(exclude,literal)${path}`);
  return execFileSync('git', ['-C', repoRoot, 'diff', '--unified=0', range, '--', '.', ...exclusions], {
    stdio: 'pipe',
    encoding: 'utf-8',
    maxBuffer: DIFF_MAX_BYTES,
  });
}

/** The commits a push would send, or null for a repo with no commit to compare. */
function pushRange(repoRoot: string, branch: string, remote: string): string | null {
  const revision = (args: string[]): string | null => {
    try {
      return execFileSync('git', ['-C', repoRoot, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();
    } catch {
      return null;
    }
  };
  const remoteBranch = `${remote}/${branch}`;
  if (revision(['rev-parse', '--verify', remoteBranch]) !== null) return `${remoteBranch}...HEAD`;
  const remoteRefs = revision(['for-each-ref', '--format=%(refname)', `refs/remotes/${remote}`]) ?? '';
  const shared = remoteRefs.length > 0 ? revision(['merge-base', 'HEAD', ...remoteRefs.split('\n')]) : null;
  const base = shared ?? revision(['rev-list', '--max-parents=0', 'HEAD'])?.split('\n')[0];
  return base === undefined ? null : `${base}..HEAD`;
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

/**
 * Run `git push` with the token injected via GIT_ASKPASS. The token never
 * appears in argv. The askpass helper is deleted in a finally block regardless
 * of push outcome.
 */
function pushWithToken(
  repoRoot: string,
  branch: string,
  target: PushTarget,
  token: string,
): Promise<void> {
  const helperPath = writeAskpassHelper(token);
  return new Promise((resolve, reject) => {
    try {
      // The askpass helper is the sole credential path: the child's environment
      // holds none of the factory's secrets, the operator's token included.
      const env: NodeJS.ProcessEnv = {
        ...scrubEnv(),
        GIT_ASKPASS: helperPath,
        GIT_TERMINAL_PROMPT: '0',        // Prevent interactive prompts.
        GIT_SSH_COMMAND: 'ssh -oBatchMode=yes', // No interactive SSH either.
      };

      const child = execFile(
        'git',
        [...target.gitArgs, '-C', repoRoot, 'push', target.to, `${branch}:${branch}`],
        { env },
        (err) => {
          try { unlinkSync(helperPath); } catch { /* already gone */ }
          // Git's own stderr rides on the message; nothing in it may carry the token out.
          if (err) reject(new Error(`git push failed: ${err.message.replaceAll(token, '***')}`));
          else resolve();
        },
      );
      // Swallow stdout/stderr from git push — they may contain the token
      // echo in credential-query protocols. We only care about the exit code.
      child.stdout?.resume();
      child.stderr?.resume();
    } catch (e) {
      try { unlinkSync(helperPath); } catch { /* already gone */ }
      reject(e);
    }
  });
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
}

/**
 * Factory that returns the `push_branch` ToolImpl for a specific tree. The
 * tool:
 *   1. Asks its {@link GitTokenSource} for the token at execute time, and
 *      pushes nothing when there is none.
 *   2. Runs the process-clean gate over the diff.
 *   3. Pushes via `GIT_ASKPASS` — token never in argv.
 *   4. Appends a `branch-pushed` event.
 *   5. A fast-forward repeat is allowed (git is idempotent for ff pushes).
 */
export function pushBranchTool(deps: PushBranchDeps): ToolImpl {
  const { worktreeRoot, branch, treeId, store, repoSlug, factoryRepoSlug } = deps;
  const remote = deps.remote ?? 'origin';
  const gitToken = deps.gitToken ?? operatorGitToken();

  return {
    def: {
      name: 'push_branch',
      description:
        'Push the tree\'s branch to the bound repo\'s origin. Runs the process-clean gate before pushing — a dirty diff (factory-internal content) is refused with the offending file:line list. The GitHub token stays in the engine; it never appears in the transcript. A fast-forward repeat is allowed.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },

    async execute(goal: Goal, _args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
      // 1. Refuse before touching the worktree when there is no token to push with.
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

      // 2b. Commit the tree's uncommitted work onto the branch HEAD BEFORE the
      //     clean gate + push. The build leaves wrote to the shared worktree but
      //     did not commit (collectTree runs only after the whole tree, i.e. after
      //     this open-pr leaf). Without this the branch HEAD has no feature commit
      //     and the PR carries nothing (AC-4 cats run #4).
      try {
        commitWorktreeWork(worktreeRoot);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, output: `push_branch: failed to commit worktree work: ${msg}` };
      }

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
        diff = await getDiffForCleanCheck(worktreeRoot, branch, remote, store);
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

      // 4. Push via GIT_ASKPASS — token never in argv.
      try {
        await pushWithToken(worktreeRoot, branch, target, credential.token);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, output: `push_branch: ${msg}` };
      }

      // 5. Append branch-pushed event.
      await store.append({
        type: 'branch-pushed',
        at: Date.now(),
        goalId: goal.id,
        treeId,
        branch,
        remote: target.url,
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
  const { branch, treeId, repoSlug, store, fetchTransport = realFetchTransport, gitToken = operatorGitToken() } = deps;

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
            description: 'Base branch for the PR (defaults to "main").',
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
        : 'main';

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
