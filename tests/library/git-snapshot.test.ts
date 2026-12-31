import { afterEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotWorkingTree } from '../../src/library/git-snapshot.js';

let root = '';
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', encoding: 'utf-8' });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('sees an edit made in the same second as the last add, and of the same length', async () => {
  root = mkdtempSync(join(tmpdir(), 'corellia-snapshot-'));
  git('init', '-q');
  // Git tells files apart by whole seconds, so the add and the edit have to fall in one.
  await sleep(1_050 - (Date.now() % 1_000));
  writeFileSync(join(root, 'a.txt'), 'one');
  git('add', '--all');
  writeFileSync(join(root, 'a.txt'), 'two');
  await sleep(1_100);
  expect(git('show', `${snapshotWorkingTree(root)}:a.txt`)).toBe('two');
});
