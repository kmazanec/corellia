/**
 * Deleting the clones of a repo an admin removed (ADR-064).
 *
 * Only a record that the repo was removed deletes anything. A repo that is
 * missing from what was read, or a read that failed, says nothing. The record
 * counts removals and a clone's directory says how many there had been when it
 * was made, so what a removal deletes never includes a clone made after it.
 *
 * Unlike eviction this takes clones that hold a tree or commits GitHub lacks: the
 * admin was told so and asked for it. One in use is left for a later pass.
 *
 * Nothing is deleted but what the workspace makes under its own names, in a
 * directory that is where it says it is: a link is neither followed nor removed.
 */

import { readdir, realpath, rm, rmdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { hold, repoDirsById, slotAt, type HeldSlot, type RepoDir } from './clone-slots.js';
import { hasTrees, removeWhole } from './eviction.js';

/** How many times each of these repos has been removed, by GitHub's id. One that never was is left out. */
export type RemovalsOf = (repoIds: string[]) => Promise<ReadonlyMap<string, number>>;

/** Delete what the root holds of repos removed since it was made. */
export async function purgeRemoved(root: string, removalsOf: RemovalsOf, log: (line: string) => void): Promise<void> {
  const dirs = await repoDirsById(root);
  if (dirs.length === 0) return;
  const removals = await removalsOf([...new Set(dirs.map((dir) => dir.repoId))]);
  for (const dir of dirs) {
    if (dir.removals >= (removals.get(dir.repoId) ?? 0)) continue;
    try {
      await purge(root, dir, log);
    } catch (err) {
      if (isMissing(err)) continue; // another worker on this root got there first
      log(`could not delete the clones at ${dir.path}, whose repo was removed: ${(err as Error).message}`);
    }
  }
}

/** A slot's lock, its clone, or what a crash or damage left beside that. */
const SLOT_ENTRY = /^([1-9]\d*)(\.lock|(?:\.(?:incoming|removing|damaged)-[0-9a-f]+)*)$/;

async function purge(root: string, dir: RepoDir, log: (line: string) => void): Promise<void> {
  const place = relative(root, dir.path);
  if ((await realpath(dir.path)) !== join(await realpath(root), place)) {
    log(`left ${dir.path} alone, though its repo was removed: a link leads there`);
    return;
  }
  const held: HeldSlot[] = [];
  try {
    for (const [n, names] of await slotEntries(dir.path)) {
      const slot = await hold(slotAt(dir.path, n));
      if (slot === null) continue;
      held.push(slot);
      for (const name of names) await remove(join(dir.path, name), log);
      await rm(slot.lockPath, { force: true });
    }
    // Refused while anything is left in it: a clone in use, or something the workspace did not make.
    await rmdir(dir.path).catch(() => {});
  } finally {
    for (const slot of held) await slot.release();
  }
}

/** The directories the workspace made in a repo's directory, by the slot they belong to. */
async function slotEntries(dir: string): Promise<Map<number, string[]>> {
  const slots = new Map<number, string[]>();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const [, n, suffix] = SLOT_ENTRY.exec(entry.name) ?? [];
    const isLock = suffix === '.lock';
    if (n === undefined || !(isLock ? entry.isFile() : entry.isDirectory())) continue;
    const names = slots.get(Number(n)) ?? [];
    slots.set(Number(n), isLock ? names : [...names, entry.name]);
  }
  return slots;
}

async function remove(path: string, log: (line: string) => void): Promise<void> {
  const unfinished = await hasTrees(path);
  await removeWhole(path);
  log(`deleted ${path}, whose repo was removed${unfinished ? ', with the unfinished work in it' : ''}`);
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';
