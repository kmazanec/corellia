/**
 * A repo that has a checkout's commits and none of its settings (ADR-064).
 *
 * What a repo's own scripts wrote to its git config can send a push to another
 * host, or through a proxy that reads it. So git runs from here, a bare repo made
 * for the occasion, when a job's token goes with the command.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runGit } from '../library/repo-git.js';

/** Run `use` with the directory of such a repo, which is gone when it ends. */
export async function withObjectsOf<T>(checkout: string, use: (gitDir: string) => Promise<T>): Promise<T> {
  const objects = resolve(checkout, runGit(checkout, ['rev-parse', '--git-path', 'objects']).trim());
  const gitDir = mkdtempSync(join(tmpdir(), 'corellia-push-'));
  try {
    runGit(tmpdir(), ['init', '--quiet', '--bare', '--template=', gitDir]);
    mkdirSync(join(gitDir, 'objects', 'info'), { recursive: true });
    writeFileSync(join(gitDir, 'objects', 'info', 'alternates'), `${objects}\n`);
    return await use(gitDir);
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}
