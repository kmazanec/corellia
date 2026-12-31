/**
 * From an empty directory to a project, end to end: the real listener, engine,
 * library, and gates, with a scripted brain and no network.
 *
 * One commission takes an empty directory to a branch whose own typecheck and
 * tests pass and which carries a deploy kit. The human step, merging that branch
 * and installing, is played by the test; the factory never does it. A second,
 * ordinary commission then builds on the frozen contract from a tree that forks
 * from the merged result.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import type { StepOutput } from '../../src/contract/brain.js';
import type { CommissionInput } from '../../src/contract/brief.js';
import type { ChildPlan } from '../../src/contract/decision.js';
import type { Artifact } from '../../src/contract/report.js';
import { Engine } from '../../src/engine/engine.js';
import { FIRST_COMMIT_SHA } from '../../src/engine/repo-bootstrap.js';
import { sanitizeTreeId } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { Listener } from '../../src/listener/listener.js';
import { CHECKLIST, CONFIG, DEPLOY_SPEC, SCRIPT } from '../library/deploy-kit/kit-fixture.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function emptyDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'corellia-greenfield-')));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8', stdio: 'pipe' }).trim();

// ── The project the scripted leaves write ─────────────────────────────────────

const TSC = resolve('node_modules/typescript/bin/tsc');
const CONTRACT = [
  '/** @typedef {{ name: string, cents: number }} Item */',
  '',
  '/** @param {Item[]} items @returns {number} */',
  'export function total(items) {',
  '  return items.reduce((sum, item) => sum + item.cents, 0);',
  '}',
  '',
].join('\n');
const SKELETON: Record<string, string> = {
  'package.json': `${JSON.stringify(
    {
      name: 'shop',
      private: true,
      type: 'module',
      scripts: {
        setup: `node -e "fs.mkdirSync('node_modules', { recursive: true })"`,
        typecheck: `node ${TSC} --noEmit -p tsconfig.json`,
        test: 'node --test',
      },
    },
    null,
    2,
  )}\n`,
  'tsconfig.json': `${JSON.stringify({
    compilerOptions: { strict: true, checkJs: true, noEmit: true, module: 'NodeNext', target: 'ES2022', types: [] },
    include: ['src'],
  })}\n`,
  'src/contract.js': CONTRACT,
};
const CONTRACT_TEST = {
  'tests/contract.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { total } from '../src/contract.js';",
    "test('totals the items', () => assert.equal(total([{ name: 'a', cents: 2 }, { name: 'b', cents: 3 }]), 5));",
    '',
  ].join('\n'),
};
const RECEIPT = {
  'src/receipt.js': [
    "import { total } from './contract.js';",
    '',
    "/** @param {import('./contract.js').Item[]} items */",
    'export const receipt = (items) => `Total: ${total(items)}`;',
    '',
  ].join('\n'),
};
const DISCOUNT = {
  'src/discount.js': [
    "import { total } from './contract.js';",
    '',
    "/** @param {import('./contract.js').Item[]} items @param {number} percent */",
    'export const discounted = (items, percent) => Math.round(total(items) * (1 - percent / 100));',
    '',
  ].join('\n'),
  'tests/discount.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { discounted } from '../src/discount.js';",
    "test('takes a percentage off', () => assert.equal(discounted([{ name: 'a', cents: 200 }], 10), 180));",
    '',
  ].join('\n'),
};
const KIT = {
  [DEPLOY_SPEC.configPath]: CONFIG,
  [DEPLOY_SPEC.scriptPath]: SCRIPT,
  [DEPLOY_SPEC.checklistPath]: CHECKLIST,
};

// ── Script helpers ────────────────────────────────────────────────────────────

const usage = { promptTokens: 1, completionTokens: 1, costUsd: 0 };
const artifactOf = (files: Record<string, string>): Artifact => ({
  kind: 'files',
  files: Object.entries(files).map(([path, content]) => ({ path, content })),
});

/** A leaf's turns: write each file through the broker, then emit all of them. */
function writeThenEmit(files: Record<string, string>, emitted = files): StepOutput[] {
  return [
    {
      kind: 'tool-calls',
      calls: Object.entries(files).map(([path, content], i) => ({
        id: `w${i}-${path}`,
        name: 'write_file',
        args: { path, content },
      })),
      usage,
    },
    { kind: 'artifact', artifact: artifactOf(emitted), usage },
  ];
}

function criteria(...scripts: string[]): StepOutput[] {
  const list = scripts.map((script) => ({ id: script, claim: `${script} is green`, check: { script } }));
  return [{ kind: 'artifact', artifact: { kind: 'text', text: JSON.stringify({ criteria: list }) }, usage }];
}

function child(localId: string, type: string, over: Partial<ChildPlan>): ChildPlan {
  return { localId, type, title: localId, spec: {}, dependsOn: [], scope: ['src/'], budgetShare: 0.25, ...over };
}

function commission(over: Partial<CommissionInput>): CommissionInput {
  return {
    id: 'shop',
    title: 'Ship the shop',
    spec: { description: 'A shop that prints receipts' },
    scope: ['package.json', 'tsconfig.json', 'src/', 'tests/', 'deploy/', 'scripts/', 'docs/'],
    budget: { attempts: 5, tokens: 1_000_000, toolCalls: 400, wallClockMs: 600_000 },
    ...over,
  };
}

function frontDoor(repoRoot: string, script: Script) {
  const store = new InMemoryEventStore();
  const pass = { pass: true, findings: [] };
  const engine = new Engine({
    registry: createRegistry(starterTypes()),
    brain: new ScriptedBrain({
      judge: { 'deliver-intent': [pass], 'scaffold-project': [pass], implement: [pass], 'prepare-deploy': [pass] },
      ...script,
    }),
    store,
    memory: { query: async () => [] },
    sandbox: { repoRoot, declaredScripts: {} },
  });
  return { store, listener: new Listener({ engine, store, repoRoot }) };
}

const SCAFFOLD = child('scaffold', 'scaffold-project', {
  scope: ['package.json', 'tsconfig.json', 'src/', 'tests/'],
  spec: {
    stack: 'JavaScript with JSDoc types on Node, node:test',
    contract: { path: 'src/contract.js', exports: ['total'] },
    scripts: { install: 'setup', typecheck: 'typecheck', test: 'test' },
  },
});

describe('greenfield — from an empty directory to the next increment', () => {
  it('scaffolds a green project with a deploy kit, which a second commission builds on', async () => {
    const repo = emptyDir();

    // ── The first commission ────────────────────────────────────────────────
    const first = frontDoor(repo, {
      decide: {
        'deliver-intent': [
          // Forgets that the repo is empty; the gate sends it back.
          { kind: 'split', children: [child('receipt', 'implement', {})] },
          // Never says that the build children wait for the scaffold; the gate adds it.
          {
            kind: 'split',
            children: [
              child('criteria', 'author-acceptance-criteria', {}),
              SCAFFOLD,
              child('receipt', 'implement', { dependsOn: ['criteria'] }),
              child('kit', 'prepare-deploy', {
                dependsOn: ['receipt'],
                spec: DEPLOY_SPEC,
                scope: ['deploy/', 'scripts/', 'docs/'],
              }),
            ],
          },
        ],
      },
      step: {
        criteria: criteria('typecheck', 'test'),
        // The first attempt leaves the contract untested; the second sees the finding and adds the test.
        scaffold: [
          ...writeThenEmit(SKELETON),
          ...writeThenEmit(CONTRACT_TEST, { ...SKELETON, ...CONTRACT_TEST }),
        ],
        receipt: writeThenEmit(RECEIPT),
        kit: writeThenEmit(KIT),
      },
    });
    const report = await first.listener.commission(commission({ greenfield: true }));
    expect(report.blockers).toEqual([]);

    const events = await first.store.list();
    const received = events.flatMap((e) => (e.type === 'goal-received' ? [e.goalId] : []));
    const at = (type: string, goalId: string) =>
      events.findIndex((e) => e.type === type && e.goalId === goalId);
    expect(received).toContain('shop/scaffold');
    expect(at('goal-received', 'shop/receipt')).toBeGreaterThan(at('emitted', 'shop/scaffold'));
    const gateRuns = events.flatMap((e) =>
      e.type === 'deterministic-checked' && e.goalId === 'shop/scaffold' ? [e.verdict] : [],
    );
    expect(gateRuns.map((verdict) => verdict.pass)).toEqual([false, true]);
    expect(JSON.stringify(gateRuns[0])).toContain('scaffold-contract-tested');

    // The target's own branch still holds only the first commit: nothing was merged.
    expect(git(repo, 'rev-parse', 'main')).toBe(FIRST_COMMIT_SHA);

    // ── The human step ──────────────────────────────────────────────────────
    git(repo, 'merge', '--ff-only', '--quiet', `tree/${sanitizeTreeId('shop')}`);
    for (const script of ['setup', 'typecheck', 'test']) {
      const run = spawnSync('npm', ['run', script], { cwd: repo, encoding: 'utf-8' });
      expect(run.status, `${script}: ${run.stdout}${run.stderr}`).toBe(0);
    }
    expect(git(repo, 'status', '--porcelain')).toBe('');

    // The delivered script refuses without the confirmation, and says why.
    const refusal = spawnSync('bash', [DEPLOY_SPEC.scriptPath], { cwd: repo, encoding: 'utf-8' });
    expect(refusal.status).toBe(64);
    expect(refusal.stderr).toContain('--confirm-deploy');

    // ── The next increment, commissioned the ordinary way ───────────────────
    const merged = git(repo, 'rev-parse', 'main');
    const second = frontDoor(repo, {
      decide: {
        'deliver-intent': [
          {
            kind: 'split',
            children: [
              child('criteria-2', 'author-acceptance-criteria', { budgetShare: 0.4 }),
              child('discount', 'implement', {
                dependsOn: ['criteria-2'],
                scope: ['src/', 'tests/'],
                budgetShare: 0.4,
              }),
            ],
          },
        ],
      },
      step: { 'criteria-2': criteria('typecheck', 'test'), discount: writeThenEmit(DISCOUNT) },
    });
    const next = await second.listener.commission(
      commission({
        id: 'discounts',
        title: 'Add discounts',
        scope: ['src/', 'tests/'],
        declaredScripts: { typecheck: 'npm-script:typecheck', test: 'npm-script:test' },
      }),
    );
    expect(next.blockers).toEqual([]);
    const branch = `tree/${sanitizeTreeId('discounts')}`;
    expect(git(repo, 'merge-base', 'main', branch)).toBe(merged);
    expect(git(repo, 'diff', '--name-only', 'main', branch, '--', 'src', 'tests').split('\n')).toEqual([
      'src/discount.js',
      'tests/discount.test.js',
    ]);
    const ran = (await second.store.list({ type: 'script-ran' })).flatMap((e) =>
      e.type === 'script-ran' ? [e.command] : [],
    );
    expect(ran).toEqual(expect.arrayContaining(['typecheck', 'test']));
  });
});

describe('greenfield — at the front door', () => {
  const never: Script = {};

  it('leaves an empty directory alone when the commission does not ask for greenfield', async () => {
    const repo = emptyDir();
    const { listener } = frontDoor(repo, never);
    const outcome = await listener.commission(commission({})).then(
      (report) => report.blockers.length,
      () => 'rejected',
    );
    expect(outcome).not.toBe(0);
    expect(existsSync(join(repo, '.git'))).toBe(false);
  });

  it('refuses a directory with files in it before any goal starts', async () => {
    const repo = emptyDir();
    writeFileSync(join(repo, 'notes.txt'), 'mine\n');
    const { listener, store } = frontDoor(repo, never);
    await expect(listener.commission(commission({ greenfield: true }))).rejects.toThrow(/not empty/);
    expect(readdirSync(repo)).toEqual(['notes.txt']);
    expect(await store.list()).toEqual([]);
  });

  it('refuses a commission that names a different repo from the one its tree would run in', async () => {
    const [bound, named] = [emptyDir(), emptyDir()];
    const { listener } = frontDoor(bound, never);
    await expect(listener.commission(commission({ greenfield: true, repoRoot: named }))).rejects.toThrow(
      /would run in/,
    );
    expect([...readdirSync(bound), ...readdirSync(named)]).toEqual([]);
  });
});
