/**
 * The checkouts a repo-agnostic worker works in (ADR-064): for each job, a clone
 * of its repo that is the job's alone, on the remote's current default branch,
 * with its dependencies installed.
 */

import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { latestAttemptPath } from '../engine/tree-attempts.js';
import { sanitizeTreeId } from '../engine/worktree.js';
import { repoDir, takeSlot } from './clone-slots.js';
import { installDependencies } from './dependencies.js';
import { makeRoom, type DiskLimits } from './eviction.js';
import { tryLock } from './file-lock.js';
import { prepareClone, type CloneSource } from './managed-clone.js';
import { purgeRemoved, type RemovalsOf } from './purge.js';

export interface ManagedWorkspacesOptions {
  /** The directory the clones live under. Workers on one host may share it. */
  root: string;
  limits: DiskLimits;
  log: (line: string) => void;
  /** Aborted when the worker is shutting down; stops a clone or install part-way. */
  signal?: AbortSignal;
}

export interface ManagedWorkspace {
  repoRoot: string;
  /** Let the clone go. What is in it stays for the next job. */
  release(): Promise<void>;
}

export class ManagedWorkspaces {
  readonly #o: ManagedWorkspacesOptions;

  constructor(opts: ManagedWorkspacesOptions) {
    this.#o = opts;
  }

  /** Create the root, and fail now rather than at the first job if it cannot be locked or written. */
  async start(): Promise<void> {
    await mkdir(this.#o.root, { recursive: true, mode: 0o700 });
    const lock = await tryLock(join(this.#o.root, '.lock-check'));
    await lock?.release();
  }

  /**
   * Make a clone of `source.repo` ready for `jobId`: the one holding a worktree
   * of that job when it is free, so a resumed job finds what it left. Throws a
   * `WorkspaceRefusal` or a `WorkspaceOutage` when it cannot.
   */
  async open(jobId: string, source: CloneSource): Promise<ManagedWorkspace> {
    const { root, limits, log, signal } = this.#o;
    const treeId = sanitizeTreeId(jobId);
    const slot = await takeSlot(repoDir(root, source.repo, source.repoId, source.removals), (path) => latestAttemptPath(path, treeId) !== null);
    try {
      if (!existsSync(slot.path)) await makeRoom(root, limits, log);
      const opts = { log, ...(signal !== undefined ? { signal } : {}) };
      await prepareClone(slot.path, source, opts);
      await installDependencies(slot.path, source.repo, opts);
    } catch (err) {
      await slot.release();
      throw err;
    }
    return { repoRoot: slot.path, release: () => slot.release() };
  }

  /** Delete the clones of repos an admin has removed since they were made. */
  purgeRemoved(removalsOf: RemovalsOf): Promise<void> {
    return purgeRemoved(this.#o.root, removalsOf, this.#o.log);
  }
}
