/**
 * Where managed clones live, and who may use which (ADR-064).
 *
 *   <root>/repos/<owner>/<name>@<id>/<n>        an ordinary git checkout
 *   <root>/repos/<owner>/<name>@<id>/<n>.lock   held by the worker using it
 *
 * `<id>` is GitHub's id for the repo, so a repo that takes over another's name
 * gets none of its clones. A repo without one is kept under its name alone. For a
 * repo registered again after it was removed, `-<removals>` follows the id, so
 * clones from before a removal are told from ones made since by their place alone.
 *
 * A job has its clone to itself for as long as it runs. Two jobs on one repo get
 * a clone each, so neither moves the other's HEAD or reinstalls dependencies
 * under it. Clones are reused, lowest number first, and a new one is made only
 * when every existing one is taken.
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir, stat, utimes } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import { WorkspaceRefusal } from './failures.js';
import { tryLock, type FileLock } from './file-lock.js';

export interface CloneSlot {
  /** Where the clone is, or will be. */
  path: string;
  lockPath: string;
}

/** A slot this worker holds. */
export interface HeldSlot extends CloneSlot {
  /** Let another worker have it, and note when it was last used. */
  release(): Promise<void>;
}

// What GitHub allows in an owner and in a repo name.
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const ID = /^\d{1,20}$/;

/**
 * The directory for a repo's clones. Refuses anything but a plain `owner/name`,
 * so no slug can name a path outside the root. GitHub ignores case in names, so
 * the directory is lower case and two spellings share it.
 */
export function repoDir(root: string, slug: string, repoId: string | null, removals = 0): string {
  const [owner = '', name = '', ...rest] = slug.split('/');
  const wellFormed = rest.length === 0 && OWNER.test(owner) && NAME.test(name) && !/^\.+$/.test(name) && (repoId === null || ID.test(repoId));
  const repos = resolve(root, 'repos');
  const dir = resolve(repos, owner.toLowerCase(), name.toLowerCase() + (repoId === null ? '' : `@${repoId}${removals === 0 ? '' : `-${removals}`}`));
  if (!wellFormed || !dir.startsWith(repos + sep)) {
    throw new WorkspaceRefusal(`${JSON.stringify(slug)} is not a GitHub owner/name, so it cannot be cloned`);
  }
  return dir;
}

/** Where one repo's clones from one registration are. */
export interface RepoDir {
  path: string;
  repoId: string;
  /** How many times the repo had been removed when they were made. */
  removals: number;
}

const REPO_DIR = /^([a-z0-9._-]{1,100})@(\d{1,20})(?:-([1-9]\d{0,8}))?$/;

/** Every directory {@link repoDir} made for a repo with an id. */
export async function repoDirsById(root: string): Promise<RepoDir[]> {
  const repos = join(root, 'repos');
  const found: RepoDir[] = [];
  for (const owner of (await directories(repos)).filter((name) => OWNER.test(name))) {
    for (const name of await directories(join(repos, owner))) {
      const [, , repoId, removals] = REPO_DIR.exec(name) ?? [];
      if (repoId !== undefined) found.push({ path: join(repos, owner, name), repoId, removals: Number(removals ?? 0) });
    }
  }
  return found;
}

/** Take a clone of the repo: the one `prefers` picks out if it is free, else the first that is, else a slot for a new one. */
export async function takeSlot(dir: string, prefers: (clonePath: string) => boolean): Promise<HeldSlot> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const existing = await slotsIn(dir);
  const ordered = [...existing.filter((s) => prefers(s.path)), ...existing.filter((s) => !prefers(s.path))];
  for (const slot of ordered) {
    const held = await hold(slot);
    if (held) return held;
  }
  for (let n = 1; ; n += 1) {
    const slot = slotAt(dir, n);
    const held = existing.some((s) => s.path === slot.path) ? null : await hold(slot);
    if (held) return held;
  }
}

/** Every clone under the root, least recently used first. */
export async function clonesByLastUse(root: string): Promise<CloneSlot[]> {
  const repos = join(root, 'repos');
  const slots: CloneSlot[] = [];
  for (const owner of await directories(repos)) {
    for (const name of await directories(join(repos, owner))) slots.push(...(await slotsIn(join(repos, owner, name))));
  }
  const used = await Promise.all(slots.map(async (slot) => ({ slot, at: await lastUsed(slot) })));
  return used.sort((a, b) => a.at - b.at).map(({ slot }) => slot);
}

/** Take one slot, or null when another worker has it. */
export async function hold(slot: CloneSlot): Promise<HeldSlot | null> {
  const lock: FileLock | null = await tryLock(slot.lockPath);
  if (!lock) return null;
  return {
    ...slot,
    async release() {
      const now = new Date();
      await utimes(slot.lockPath, now, now).catch(() => {});
      await lock.release();
    },
  };
}

/** Where a repo's `n`th clone is, or would be. */
export const slotAt = (dir: string, n: number): CloneSlot => ({ path: join(dir, String(n)), lockPath: join(dir, `${n}.lock`) });

/** The clones a repo has, in number order. A name that is not a plain number is something unfinished or set aside. */
async function slotsIn(dir: string): Promise<CloneSlot[]> {
  const numbers = (await directories(dir)).filter((name) => /^[1-9]\d*$/.test(name)).map(Number);
  return numbers.sort((a, b) => a - b).map((n) => slotAt(dir, n));
}

async function directories(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function lastUsed(slot: CloneSlot): Promise<number> {
  return stat(slot.lockPath).then((s) => s.mtimeMs, () => 0);
}
