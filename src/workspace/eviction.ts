/**
 * Keeping managed clones within the disk they are given (ADR-064).
 *
 * Before a new clone is made, the least recently used ones go until there are
 * fewer than the limit and the disk has its reserve free. A clone goes only
 * when nothing in it would be missed: no worker holds it, it has no tree
 * worktree (which is what a held, parked, or preserved tree leaves behind), and
 * every commit in it is on GitHub. When that frees too little, the new clone
 * waits, and the message says why.
 */

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, rename, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';

import { clonesByLastUse, hold, type CloneSlot } from './clone-slots.js';
import { runCommand } from './command.js';
import { WorkspaceOutage } from './failures.js';
import { scrubEnv } from '../engine/scrub-env.js';

export interface DiskLimits {
  /** The most clones to keep, over every repo. */
  maxClones: number;
  /** Bytes to leave free on the disk before starting a clone. */
  minFreeBytes: number;
}

const GIT_TIME_LIMIT_MS = 60_000;

/** Make room for one more clone, or throw a {@link WorkspaceOutage}. */
export async function makeRoom(root: string, limits: DiskLimits, log: (line: string) => void): Promise<void> {
  const clones = await clonesByLastUse(root);
  let count = clones.length;
  const isRoom = async (): Promise<boolean> => count < limits.maxClones && (await freeBytes(root)) >= limits.minFreeBytes;

  for (const clone of clones) {
    if (await isRoom()) return;
    if (!(await evict(clone))) continue;
    count -= 1;
    log(`removed the idle clone at ${clone.path}`);
  }
  if (await isRoom()) return;
  throw new WorkspaceOutage(
    `there is no room for another clone under ${root}: ${count} of at most ${limits.maxClones} are kept, ` +
      `${gib(await freeBytes(root))} GiB is free and ${gib(limits.minFreeBytes)} must stay so, and every clone left is in use ` +
      `or holds work that is nowhere else. Give the workspace more room, or remove the tree worktrees nobody needs`,
  );
}

/** Whether a clone holds a tree, or commits that no remote branch has. A clone that cannot be read is taken to. */
export async function holdsUnfinishedWork(clonePath: string): Promise<boolean> {
  if (await hasTrees(clonePath)) return true;
  const { code, stdout } = await runCommand(
    'git',
    [`--git-dir=${join(clonePath, '.git')}`, 'rev-list', '--count', '--all', '--not', '--remotes'],
    { env: scrubEnv(), timeLimitMs: GIT_TIME_LIMIT_MS },
  );
  return code !== 0 || stdout.trim() !== '0';
}

export async function hasTrees(clonePath: string): Promise<boolean> {
  const dir = join(clonePath, '.corellia', 'worktrees');
  return existsSync(dir) && (await readdir(dir)).length > 0;
}

/** Remove a directory so that a crash part-way leaves nothing under its name. */
export async function removeWhole(path: string): Promise<void> {
  const doomed = `${path}.removing-${randomBytes(4).toString('hex')}`;
  await rename(path, doomed);
  await rm(doomed, { recursive: true, force: true });
}

async function evict(clone: CloneSlot): Promise<boolean> {
  const held = await hold(clone);
  if (!held) return false;
  try {
    if (!existsSync(clone.path)) return true; // another worker has just removed it
    if (await holdsUnfinishedWork(clone.path)) return false;
    await removeWhole(clone.path);
    return true;
  } finally {
    await held.release();
  }
}

async function freeBytes(root: string): Promise<number> {
  const { bavail, bsize } = await statfs(root);
  return bavail * bsize;
}

const gib = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);
