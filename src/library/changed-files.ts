/** What differs between two trees, file by file, as git counts it. */

import type { ReviewFile } from '../contract/review.js';
import { PLAIN_DIFF } from './git-snapshot.js';
import { runGit } from './repo-git.js';

export interface ChangedFile extends Omit<ReviewFile, 'inScope'> {
  /** Where the file was in the first tree. Differs from `path` for a rename. */
  basePath: string;
  /** Git's ids for the content on each side. Null where the file does not exist. */
  before: string | null;
  after: string | null;
  /** Git counts no lines in it, for what it holds or because the repo says so. */
  binary: boolean;
}

const STATUS: Record<string, ReviewFile['status']> = { A: 'added', D: 'deleted', R: 'renamed' };

export function changedFiles(root: string, base: string, head: string): ChangedFile[] {
  const counts = lineCounts(root, base, head);
  // Each entry is `:<mode> <mode> <id> <id> <status>`, its path, and for a rename the path it moved to.
  const fields = runGit(root, ['diff', '--raw', '--no-abbrev', '-z', ...PLAIN_DIFF, base, head]).split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const [, , before, after, letters] = fields[i++]!.split(' ') as [string, string, string, string, string];
    const basePath = fields[i++]!;
    const status = STATUS[letters.charAt(0)] ?? 'modified';
    const path = status === 'renamed' ? fields[i++]! : basePath;
    files.push({
      path,
      basePath,
      status,
      before: status === 'added' ? null : before,
      after: status === 'deleted' ? null : after,
      ...(counts.get(path) ?? { additions: 0, deletions: 0, binary: false }),
    });
  }
  return files;
}

/** Added and deleted lines by path. Git reports `-` for a binary file, which counts as zero. */
function lineCounts(root: string, base: string, head: string): Map<string, Pick<ChangedFile, 'additions' | 'deletions' | 'binary'>> {
  const fields = runGit(root, ['diff', '--numstat', '-z', ...PLAIN_DIFF, base, head]).split('\0');
  const counts = new Map<string, Pick<ChangedFile, 'additions' | 'deletions' | 'binary'>>();
  for (let i = 0; i + 1 < fields.length; ) {
    const [additions, deletions, inline] = fields[i++]!.split('\t');
    // A rename leaves the path empty here and lists the old and new paths after it.
    const path = inline !== undefined && inline !== '' ? inline : fields[(i += 2) - 1]!;
    counts.set(path, { additions: Number(additions) || 0, deletions: Number(deletions) || 0, binary: additions === '-' });
  }
  return counts;
}
