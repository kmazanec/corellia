/**
 * Puts a managed clone's `.git` back to what the factory made of it (ADR-064).
 *
 * An earlier job's scripts could write there, and git reads many files from it
 * that change where it connects, what it runs, or which objects it takes: hooks,
 * `commondir`, `config.worktree`, `shallow`, `info/grafts`, and others that
 * newer versions of git add. So a few entries stay and the rest goes. A clone here
 * is always whole and on its own, so nothing it needs is among the rest.
 */

import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** What a clone consists of, and what the trees made from it need. */
const KEPT = new Set(['HEAD', 'config', 'index', 'logs', 'objects', 'packed-refs', 'refs', 'worktrees']);

/** Starts the names of the factory's own notes, which git does not read. */
const OWN_PREFIX = 'corellia-';

/** Leave `.git` with the clone, the factory's notes, and `config` as the only settings. */
export async function resetGitDir(gitDir: string, config: string): Promise<void> {
  if (!lstatSync(gitDir).isDirectory()) throw new Error('.git is not a directory');
  for (const entry of await readdir(gitDir, { withFileTypes: true })) {
    const stays = !entry.isSymbolicLink() && (KEPT.has(entry.name) || entry.name.startsWith(OWN_PREFIX));
    if (!stays) await rm(join(gitDir, entry.name), { recursive: true, force: true });
  }
  // Names other object stores to read from, and caches that git makes again.
  await rm(join(gitDir, 'objects', 'info'), { recursive: true, force: true });

  // Moved into place, so a crash cannot leave the clone without an origin.
  const incoming = join(gitDir, `config.incoming-${randomBytes(4).toString('hex')}`);
  await writeFile(incoming, config, { flag: 'wx' });
  await rename(incoming, join(gitDir, 'config'));
}
