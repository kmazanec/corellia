/**
 * Makes one managed clone ready for one job (ADR-064): the right repo, with the
 * remote's current default branch checked out.
 *
 * The checkout is detached and no local default branch exists, so a tree can
 * fork from the branch but nothing can be committed to it here.
 *
 * A clone is built beside its place and moved there once it is whole, so a crash
 * leaves nothing that could be mistaken for one. What an earlier job's scripts
 * may have changed in `.git` to make git run a program or call another host is
 * written afresh each time, because this job's token is about to be used in it.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { githubRemote, TOKEN_ONLY_ARGS, withGitToken } from '../engine/git-askpass.js';
import { scrubEnv } from '../engine/scrub-env.js';
import { runCommand, type CommandResult } from './command.js';
import { hasTrees, removeWhole } from './eviction.js';
import { WorkspaceOutage, WorkspaceRefusal } from './failures.js';

export interface CloneSource {
  /** `owner/name` on GitHub. */
  repo: string;
  /** GitHub's id for it, when the job has one. */
  repoId: string | null;
  defaultBranch: string;
  /** Good for reading the repo; null reads it as anyone can. */
  token: string | null;
}

export interface CloneOptions {
  log: (line: string) => void;
  signal?: AbortSignal;
}

const FETCH_TIME_LIMIT_MS = 20 * 60_000;
const LOCAL_TIME_LIMIT_MS = 10 * 60_000;

/** The clone cannot be used as it is and has to be made again. */
class DamagedClone extends Error {}

/** Bring the clone at `path` up to date, making it first when there is none or the one there is damaged. */
export async function prepareClone(path: string, source: CloneSource, opts: CloneOptions): Promise<void> {
  await assertBranchName(source);
  await removeLeftovers(path);
  if (existsSync(path)) {
    try {
      await assertOrigin(path, source.repo);
      await checkOutDefaultBranch(path, source, opts);
      return;
    } catch (err) {
      if (!(err instanceof DamagedClone)) throw err;
      await clearAway(path, err.message, opts.log);
    }
  }
  await create(path, source, opts);
}

async function create(path: string, source: CloneSource, opts: CloneOptions): Promise<void> {
  const incoming = `${path}.incoming-${randomBytes(4).toString('hex')}`;
  try {
    const { code, stderr } = await runCommand('git', ['init', '--quiet', '--template=', incoming], {
      env: scrubEnv(),
      timeLimitMs: LOCAL_TIME_LIMIT_MS,
      ...signalOf(opts),
    });
    if (code !== 0) throw new WorkspaceOutage(`could not start a clone of ${source.repo}: ${lastLine(stderr)}`);
    await checkOutDefaultBranch(incoming, source, opts);
    await rename(incoming, path);
  } catch (err) {
    await rm(incoming, { recursive: true, force: true });
    // There is nothing older to blame in a clone just made.
    if (err instanceof DamagedClone) throw new WorkspaceOutage(`could not clone ${source.repo}: ${err.message}`);
    throw err;
  }
  opts.log(`cloned ${source.repo} into ${path}`);
}

async function checkOutDefaultBranch(path: string, source: CloneSource, opts: CloneOptions): Promise<void> {
  await resetGitDir(path, source);
  await fetchDefaultBranch(path, source, opts);

  const local = async (args: string[]): Promise<void> => {
    const { code, stderr } = await git(path, args, { env: scrubEnv(), timeLimitMs: LOCAL_TIME_LIMIT_MS, ...signalOf(opts) });
    if (code === null) throw cutShort(source, opts);
    if (code !== 0) throw new DamagedClone(`git ${args[0]} failed: ${lastLine(stderr)}`);
  };
  await local(['checkout', '--quiet', '--force', '--detach', trackingRef(source)]);
  // Trees, and the installs they link to, outlive the job that made them. Anything else untracked is litter.
  await local(['clean', '-fdq', '-e', '/.corellia', '-e', 'node_modules', '-e', '.venv']);
  assertTreesStayInside(path, source.repo);
}

/** Fetch the default branch alone, with the job's token. */
async function fetchDefaultBranch(path: string, source: CloneSource, opts: CloneOptions): Promise<void> {
  const { repo, defaultBranch, token } = source;
  const args = [
    ...TOKEN_ONLY_ARGS,
    // A connection that goes quiet is dropped, and tidying up happens now rather than behind the job's back.
    ...['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60', '-c', 'gc.autoDetach=false'],
    ...['fetch', '--quiet', '--no-tags', '--no-recurse-submodules'],
    ...[githubRemote(repo), `+refs/heads/${defaultBranch}:${trackingRef(source)}`],
  ];
  const { code, stderr } = await withGitToken(token, (env) =>
    git(path, args, { env: { ...env, LC_ALL: 'C' }, timeLimitMs: FETCH_TIME_LIMIT_MS, ...signalOf(opts) }),
  );
  if (code === 0) return;
  if (code === null) throw cutShort(source, opts);

  const said = lastLine(token === null ? stderr : stderr.replaceAll(token, '***'));
  if (/couldn't find remote ref/i.test(stderr)) {
    throw new WorkspaceRefusal(`${repo} has no branch ${defaultBranch} on GitHub, which is registered as its default: sync the repo in the console`);
  }
  if (/Authentication failed|could not read (Username|Password)|repository .*not found|returned error: 40[134]/i.test(stderr)) {
    const why = token === null ? 'the job came with no GitHub token' : 'its token was turned down';
    throw new WorkspaceRefusal(`GitHub did not let the factory read ${repo}; ${why}: ${said}`);
  }
  if (!(await isIntact(path, opts))) throw new DamagedClone(`git fetch failed: ${said}`);
  throw new WorkspaceOutage(`could not fetch ${repo} from GitHub: ${said}`);
}

/** Git was stopped part-way, which says nothing about the clone. */
function cutShort({ repo }: CloneSource, opts: CloneOptions): WorkspaceOutage {
  return new WorkspaceOutage(`getting ${repo} ready was cut short: ${opts.signal?.aborted ? 'the worker is shutting down' : 'git ran out of time'}`);
}

/** Whether every object the clone's branches need is there. Slow, so asked only once something has failed. */
async function isIntact(path: string, opts: CloneOptions): Promise<boolean> {
  const { code } = await git(path, ['fsck', '--connectivity-only', '--no-dangling', '--no-progress'], {
    env: scrubEnv(),
    timeLimitMs: LOCAL_TIME_LIMIT_MS,
    ...signalOf(opts),
  });
  return code === 0;
}

/** Refuse a checkout of anything but the job's repo. One whose origin cannot be read is damaged. */
async function assertOrigin(path: string, repo: string): Promise<void> {
  const { code, stdout } = await runCommand('git', ['config', '--file', join(path, '.git', 'config'), '--get', 'remote.origin.url'], {
    env: scrubEnv(),
    timeLimitMs: LOCAL_TIME_LIMIT_MS,
  });
  if (code !== 0) throw new DamagedClone('it names no origin');
  if (stdout.trim().toLowerCase() === githubRemote(repo).toLowerCase()) return;
  throw new WorkspaceRefusal(`the clone at ${path} has another origin than ${repo}: remove it if nothing in it is needed`);
}

/** The branch name comes from the registry and goes into a refspec. */
async function assertBranchName({ repo, defaultBranch }: CloneSource): Promise<void> {
  const { code } = await runCommand('git', ['check-ref-format', `refs/heads/${defaultBranch}`], {
    env: scrubEnv(),
    timeLimitMs: LOCAL_TIME_LIMIT_MS,
  });
  if (code !== 0) throw new WorkspaceRefusal(`${JSON.stringify(defaultBranch)}, registered as the default branch of ${repo}, is not a branch name`);
}

/** A repo that tracks `.corellia` as a link would have its trees written wherever the link points. */
function assertTreesStayInside(path: string, repo: string): void {
  for (const dir of [join(path, '.corellia'), join(path, '.corellia', 'worktrees')]) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new WorkspaceRefusal(`${repo} tracks .corellia as a link, which would put the factory's worktrees outside the clone: remove it from the repo`);
    }
  }
}

/**
 * Write the clone's settings as the factory wants them, and clear the lock files
 * a killed git left: the clone is this worker's alone, so no lock is live.
 */
async function resetGitDir(path: string, source: CloneSource): Promise<void> {
  const gitDir = join(path, '.git');
  const settings = ['config.worktree', 'hooks', join('info', 'attributes')];
  const locks = ['index', 'HEAD', 'config', 'packed-refs', trackingRef(source)].map((name) => `${name}.lock`);
  for (const name of [...settings, ...locks]) await rm(join(gitDir, name), { recursive: true, force: true });
  try {
    await writeFile(join(gitDir, 'config'), await gitConfig(source.repo));
  } catch (err) {
    throw new DamagedClone(`its git settings cannot be written (${(err as NodeJS.ErrnoException).code ?? 'unknown error'})`);
  }
}

async function gitConfig(repo: string): Promise<string> {
  const { code } = await runCommand('git', ['config', '--global', '--get', 'user.email'], { env: scrubEnv(), timeLimitMs: LOCAL_TIME_LIMIT_MS });
  // Commits need an author; the operator's own global settings win when there are any.
  const user = code === 0 ? '' : '[user]\n\tname = corellia\n\temail = corellia@noreply.invalid\n';
  return `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tlogallrefupdates = true\n[remote "origin"]\n\turl = ${githubRemote(repo)}\n${user}`;
}

/** Get a damaged clone out of the way. One with trees in it is kept under another name, since somebody may want them. */
async function clearAway(path: string, damage: string, log: (line: string) => void): Promise<void> {
  if (!(await hasTrees(path))) {
    await removeWhole(path);
    log(`replacing the clone at ${path}: ${damage}`);
    return;
  }
  const aside = `${path}.damaged-${Date.now()}`;
  await rename(path, aside);
  log(`replacing the clone at ${path}: ${damage}. The trees in it are kept at ${aside}`);
}

/** Drop what a crash left of building or removing this clone. Only the holder of the clone's lock gets here. */
async function removeLeftovers(path: string): Promise<void> {
  const prefix = basename(path);
  for (const name of await readdir(dirname(path))) {
    if (name.startsWith(`${prefix}.incoming-`) || name.startsWith(`${prefix}.removing-`)) {
      await rm(join(dirname(path), name), { recursive: true, force: true });
    }
  }
}

/** Run git on exactly this clone: with the directory spelled out, git never looks for a repo further up. */
function git(path: string, args: string[], opts: Parameters<typeof runCommand>[2]): Promise<CommandResult> {
  return runCommand('git', [`--git-dir=${join(path, '.git')}`, `--work-tree=${path}`, ...args], { ...opts, cwd: path });
}

const trackingRef = ({ defaultBranch }: CloneSource): string => `refs/remotes/origin/${defaultBranch}`;

const signalOf = (opts: CloneOptions): { signal?: AbortSignal } => (opts.signal !== undefined ? { signal: opts.signal } : {});

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.trim() || 'git gave no reason';
}
