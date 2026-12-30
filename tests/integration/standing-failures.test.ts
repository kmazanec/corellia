/**
 * A check that was red before the tree started. The repo's own `test` script fails
 * on the base commit, and each tree is judged on what it did to that.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { recordedRuns } from '../../src/replay/recorded-run.js';
import { replayRun } from '../../src/replay/replay-run.js';
import { buildScript, commissionFor, fixtureRepo, frontDoor, git } from '../helpers/commission-tree.js';

const testFile = (name: string, module: string, call: string, expected: string): string =>
  [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import * as subject from '../src/${module}.js';`,
    `test('${name}', () => assert.equal(subject.${call}, ${expected}));`,
    '',
  ].join('\n');

const REPO = {
  'package.json': JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'node --test' } }),
  'src/tax.js': 'export const tax = () => 0;\n',
  'src/sum.js': 'export const sum = (a, b) => a + b;\n',
  'tests/tax.test.js': testFile('taxes a sale', 'tax', 'tax(100)', '20'),
  'tests/sum.test.js': testFile('adds two numbers', 'sum', 'sum(1, 2)', '3'),
};
const DEFAULTS = { sandbox: { declaredScripts: { test: 'npm-script:test' } } };
const CRITERIA = { receipt: { file: 'src/receipt.js' }, tests: { script: 'test' } } as const;
const RECEIPT = { 'src/receipt.js': 'export const receipt = () => "TOTAL";\n' };
const FIXED_TAX = { 'src/tax.js': 'export const tax = (cents) => cents / 5;\n' };
const BROKEN_SUM = { 'src/sum.js': 'export const sum = (a, b) => a - b;\n' };

let remove: () => void = () => {};
afterEach(() => remove());

function repoWith(files: Record<string, string> = {}): string {
  const fixture = fixtureRepo({ ...REPO, ...files });
  remove = fixture.remove;
  return fixture.repo;
}

describe('a script that was already red on the base commit', () => {
  it('does not stop unrelated work, and is named in what is delivered', async () => {
    const repo = repoWith();
    const door = frontDoor(repo, buildScript(CRITERIA, [RECEIPT]), DEFAULTS);
    const report = await door.listener.commission(commissionFor());

    expect(report.blockers).toEqual([]);
    expect(report.findings.join('\n')).toMatch(/"test".*taxes a sale/s);
    const assessed = await door.eventsOf('round-assessed');
    expect(assessed).toHaveLength(1);
    expect(assessed[0]).toMatchObject({ passingCount: 1, criteriaTotal: 1, outcome: 'done', diffDigest: ['standing:tests'] });

    const branch = (await door.eventsOf('worktree-collected'))[0]!.branch;
    expect(git(repo, 'log', '-1', '--format=%B', branch)).toContain('taxes a sale');
    // The base checkout is gone, and the run it made is on the record.
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    const commands = (await door.eventsOf('script-ran')).map((event) => event.command);
    expect(commands.filter((command) => command.includes('at base'))).toHaveLength(1);

    const [run] = recordedRuns(await door.store.list());
    expect((await replayRun(run!, createRegistry(starterTypes()))).outcome.kind).toBe('reproduced');
  });

  it('still counts against a tree that breaks something else in it', async () => {
    const door = frontDoor(repoWith(), buildScript(CRITERIA, [{ ...RECEIPT, ...BROKEN_SUM }]), DEFAULTS);
    const report = await door.listener.commission(commissionFor());

    const blockers = report.blockers.join('\n');
    expect(blockers).toContain('tests');
    expect(blockers).toContain('adds two numbers');
    expect((await door.eventsOf('round-assessed')).some((event) => event.outcome === 'done')).toBe(false);
  });

  it('must turn green when fixing it is what was asked for', async () => {
    const asked = commissionFor({ title: 'Fix the failing tests', spec: { description: 'Sales tax is wrong.' } });
    const unfixed = frontDoor(repoWith(), buildScript(CRITERIA, [RECEIPT]), DEFAULTS);
    expect((await unfixed.listener.commission(asked)).blockers.join('\n')).toContain('taxes a sale');
    remove();

    const fixed = frontDoor(repoWith(), buildScript(CRITERIA, [RECEIPT, FIXED_TAX]), DEFAULTS);
    expect((await fixed.listener.commission(asked)).blockers).toEqual([]);
    expect((await fixed.eventsOf('round-assessed')).at(-1)).toMatchObject({ passingCount: 2, criteriaTotal: 2 });
  });

  it('must turn green when the commission itself declares it', async () => {
    const door = frontDoor(repoWith(), buildScript(CRITERIA, [RECEIPT]));
    const report = await door.listener.commission(commissionFor({ declaredScripts: { test: 'npm-script:test' } }));
    expect(report.blockers.join('\n')).toContain('taxes a sale');
  });

  it('proves nothing on its own', async () => {
    const door = frontDoor(repoWith(), buildScript({ tests: { script: 'test' } }, [RECEIPT]), DEFAULTS);
    const report = await door.listener.commission(commissionFor());
    expect(report.blockers.join('\n')).toContain('No acceptance criterion was assessed');
  });

  it('stays unmet, and says why, when its output names no failure to compare', async () => {
    const repo = repoWith({ 'checks/opaque.mjs': 'process.exit(1);\n' });
    const criteria = { receipt: { file: 'src/receipt.js' }, opaque: { script: 'opaque' } } as const;
    const door = frontDoor(repo, buildScript(criteria, [RECEIPT]), {
      sandbox: { declaredScripts: { opaque: 'checks/opaque.mjs' } },
    });
    const report = await door.listener.commission(commissionFor());
    expect(report.blockers.join('\n')).toContain('was already failing before this work began');
  });
});
