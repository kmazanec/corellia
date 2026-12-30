/**
 * Installs a managed clone's dependencies. A tree's worktree has none of its
 * own: it links to its clone's (ADR-016), so its scripts need them there.
 *
 * The install runs the repo's own lifecycle scripts, so it gets the same
 * environment as every other script of the repo: this process's, less every
 * secret. It runs again only when what decides it has changed.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { scrubEnv } from '../engine/scrub-env.js';
import { runCommand, type CommandResult } from './command.js';
import { WorkspaceOutage, WorkspaceRefusal } from './failures.js';
import type { CloneOptions } from './managed-clone.js';

const INSTALL_TIME_LIMIT_MS = 15 * 60_000;

/** The files that decide what an npm install produces. */
const INSTALL_INPUTS = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc'];

/** Lockfiles of package managers the worker image does not carry. */
const OTHER_LOCKFILES = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];

const QUIET = ['--include=dev', '--no-audit', '--no-fund', '--loglevel=error'];

/** Install what the clone at `path` needs, if it is not installed already. */
export async function installDependencies(path: string, repo: string, opts: CloneOptions): Promise<void> {
  const args = npmInstall(path);
  if (args === null) {
    const other = OTHER_LOCKFILES.find((name) => existsSync(join(path, name)));
    if (other !== undefined) opts.log(`${repo} installs from ${other}, which this worker has no program for: its scripts run without dependencies`);
    return;
  }

  // Kept with the clone, so a clone made again installs again.
  const stamp = join(path, '.git', 'corellia-installed');
  const wanted = fingerprint(path);
  if ((await readFile(stamp, 'utf8').catch(() => '')) === wanted) return;

  await rm(stamp, { force: true });
  opts.log(`installing the dependencies of ${repo} (npm ${args[0]})`);
  const result = await runCommand('npm', args, {
    env: scrubEnv(),
    cwd: path,
    timeLimitMs: INSTALL_TIME_LIMIT_MS,
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
  });
  if (result.code !== 0) throw installFailure(repo, args[0]!, result, opts);
  await writeFile(stamp, wanted);
}

/** The npm command that installs the repo, or null for a repo npm does not install. */
function npmInstall(path: string): string[] | null {
  const has = (name: string): boolean => existsSync(join(path, name));
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return ['ci', ...QUIET];
  if (!has('package.json') || OTHER_LOCKFILES.some(has)) return null;
  return ['install', '--no-package-lock', ...QUIET];
}

function fingerprint(path: string): string {
  const hash = createHash('sha256').update(process.version);
  for (const name of INSTALL_INPUTS) {
    const file = join(path, name);
    hash.update(`\0${name}\0`).update(existsSync(file) ? readFileSync(file) : '');
  }
  return hash.digest('hex');
}

/** A registry that cannot be reached is waited for; an install the repo itself breaks needs a person. */
function installFailure(repo: string, command: string, { code, stderr }: CommandResult, opts: CloneOptions): Error {
  if (opts.signal?.aborted) return new WorkspaceOutage(`installing the dependencies of ${repo} was cut short: the worker is shutting down`);
  if (/\b(EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ERR_SOCKET_TIMEOUT|E50[0-4]|E429)\b/.test(stderr)) {
    return new WorkspaceOutage(`the package registry could not be reached to install the dependencies of ${repo}`);
  }
  const why = code === null ? `it took more than ${INSTALL_TIME_LIMIT_MS / 60_000} minutes` : stderr.trim().slice(-300) || `npm exited ${code}`;
  return new WorkspaceRefusal(`the dependencies of ${repo} did not install (npm ${command}): ${why}`);
}
