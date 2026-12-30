import { describe, expect, it } from 'vitest';
import { readHunks } from '../../src/library/unified-diff.js';

const HEADERS = 'diff --git a/a b/a\nindex 1..2 100644\n--- a/a\n+++ b/a\n';

describe('readHunks', () => {
  it('numbers the lines of every hunk on both sides, and leaves out what git quotes after a header', () => {
    expect(readHunks(`${HEADERS}@@ -1,2 +1,3 @@\n a\n+b\n c\n@@ -10 +11 @@ function secret() {\n-d\n+e\n`)).toEqual([
      { header: '@@ -1,2 +1,3 @@', lines: [{ sign: ' ', text: 'a', before: 1, after: 1 }, { sign: '+', text: 'b', after: 2 }, { sign: ' ', text: 'c', before: 2, after: 3 }] },
      { header: '@@ -10 +11 @@', lines: [{ sign: '-', text: 'd', before: 10 }, { sign: '+', text: 'e', after: 11 }] },
    ]);
  });

  it('takes lines of the file that look like parts of a diff for lines of the file', () => {
    const [hunk, ...others] = readHunks(`${HEADERS}@@ -1,2 +1,2 @@\n--- a/x\n-@@ -9 +9 @@\n+++ b/x\n+diff --git a b\n`);
    expect(others).toEqual([]);
    expect(hunk!.lines.map((line) => line.sign + line.text)).toEqual(['--- a/x', '-@@ -9 +9 @@', '+++ b/x', '+diff --git a b']);
  });

  it('reads an unchanged empty line without its space, git’s remark, and a diff that was cut short', () => {
    expect(readHunks('@@ -1,2 +1,2 @@\n\n-a\n\\ No newline at end of file\n+b')[0]!.lines).toEqual([
      { sign: ' ', text: '', before: 1, after: 1 },
      { sign: '-', text: 'a', before: 2 },
      { sign: '\\', text: 'No newline at end of file' },
      { sign: '+', text: 'b', after: 2 },
    ]);
    expect(readHunks('@@ -1,90 +1,90 @@\n a')).toEqual([{ header: '@@ -1,90 +1,90 @@', lines: [{ sign: ' ', text: 'a', before: 1, after: 1 }] }]);
    expect(readHunks('')).toEqual([]);
  });
});
