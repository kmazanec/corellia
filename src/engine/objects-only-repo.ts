/**
 * An empty repo that borrows a checkout's objects and has none of its settings
 * (ADR-064, ADR-066).
 *
 * What a repo's own scripts wrote to its git config can send a push to another
 * host, or through a proxy that reads it, and its attributes can name programs for a
 * merge to run. A command that must not go by either runs from here.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runGit } from '../library/repo-git.js';

export interface ObjectsOnlyRepo {
  gitDir: string;
  /** The checkout's object store. Git is to find its objects there, and put new ones there. */
  objectDir: string;
  remove(): void;
}

/** Make one. Whoever does takes it away again. */
export function objectsOnlyRepo(checkout: string): ObjectsOnlyRepo {
  const objectDir = resolve(checkout, runGit(checkout, ['rev-parse', '--git-path', 'objects']).trim());
  const gitDir = mkdtempSync(join(tmpdir(), 'corellia-git-'));
  const remove = (): void => rmSync(gitDir, { recursive: true, force: true });
  try {
    runGit(gitDir, ['init', '--quiet', '--bare', '--template=', '.']);
  } catch (err) {
    remove();
    throw err;
  }
  return { gitDir, objectDir, remove };
}
