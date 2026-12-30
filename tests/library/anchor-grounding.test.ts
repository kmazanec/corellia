import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anchorsGrounded } from '../../src/library/anchor-grounding.js';
import { makeGoal, textArtifact } from '../engine/stubs.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function worktree(): string {
  const root = mkdtempSync(join(tmpdir(), 'corellia-ground-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init'], { cwd: root, stdio: 'pipe' });
  writeFileSync(join(root, 'store.ts'), 'export interface EventStore {}\n// followers\n');
  return root;
}

function check(anchor: string, commission = 'Add a `--live` flag that prints "watching run".') {
  return anchorsGrounded.run(
    makeGoal({ title: 'Author the criteria', spec: { description: 'Define done for the live view.' } }),
    textArtifact(JSON.stringify({ criteria: [{ id: 'c1', claim: 'it works', check: { file: 'src/x.ts', anchor } }] })),
    { sandboxRoot: worktree(), commissionText: async () => commission },
  );
}

describe('anchors-grounded', () => {
  it('accepts a string the commission states, quotes included', async () => {
    expect((await check('--live')).ok).toBe(true);
    expect((await check('"watching run"')).ok).toBe(true);
  });

  it('accepts a name the worktree contains, tracked or not', async () => {
    expect((await check('EventStore')).ok).toBe(true);
  });

  it('rejects a name found in neither, with a way to repair it', async () => {
    const result = await check('follow');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('criterion "c1" anchor "follow"');
    expect(result.prescription).toContain('drop the anchor');
  });

  it('has nothing to say about bare files, scripts, or a missing worktree', async () => {
    const criteria = [
      { id: 'a', claim: 'exists', check: { file: 'src/x.ts' } },
      { id: 'b', claim: 'green', check: { script: 'test' } },
    ];
    const artifact = textArtifact(JSON.stringify({ criteria }));
    expect((await anchorsGrounded.run(makeGoal({}), artifact, { sandboxRoot: worktree() })).ok).toBe(true);
    const guess = textArtifact(JSON.stringify({ criteria: [{ id: 'c', claim: 'x', check: { file: 'f', anchor: 'zzz' } }] }));
    expect((await anchorsGrounded.run(makeGoal({}), guess)).ok).toBe(true);
  });
});
