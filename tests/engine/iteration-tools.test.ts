/**
 * What a delivery writes about itself, against fixture worktrees: the record,
 * the catalog rows, the log line, and the source issue's next step.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { recordDelivery } from '../../src/engine/iteration-tools.js';
import type { DeliveryRecord } from '../../src/engine/iteration-record.js';
import { lintDocs } from '../../scripts/lint-docs.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DIR = '2026-06-26-20-add-a-greeting-command';

const FILES: Record<string, string> = {
  'docs/log.md': '---\ntype: log\n---\n\n# Log\n\nNewest first.\n\n## 2026-06-01\n\n- **Iteration 1** ([old](iterations/2026-06-01-00-old/index.md)).\n',
  'docs/iterations/index.md': '# Iterations\n\n| Dir | Iteration | Status |\n|---|---|---|\n| [old](2026-06-01-00-old/index.md) | Old | shipped |\n\nMore below.\n',
  'docs/iterations/2026-06-01-00-old/index.md': '---\ntype: iteration\n---\n',
  'docs/adrs/index.md': '# ADRs\n\n- [ADR-001 — First](ADR-001-first.md) — why.\n',
  'docs/adrs/ADR-001-first.md': '---\ntype: adr\n---\n\n# ADR-001: First\n\n## Decision\n\nYes.\n',
  'docs/adrs/ADR-002-greet.md': '---\ntype: adr\n---\n\n# ADR-002: Greet politely\n\n## Decision\n\nYes.\n',
  'docs/issues/index.md': '# Issues\n\n## High severity\n\n| Issue | Kind | Status | Tags |\n|---|---|---|---|\n| [greet](greet.md) | bug | open | cli |\n',
  'docs/issues/greet.md':
    '---\ntype: issue\nkind: bug\nseverity: high\nstatus: open\n---\n\n# Greet\n\n## Problem\n\nSilence.\n\n## Acceptance hint\n\nIt greets.\n',
};

function worktree(files: Record<string, string> = FILES): string {
  const root = mkdtempSync(join(tmpdir(), 'corellia-iter-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function delivery(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    title: 'Add a greeting command',
    intentId: 'issue-greet-1',
    at: new Date(2026, 5, 26, 20, 0, 0).getTime(),
    sourceIssue: 'greet',
    evidence: {
      goals: [{ type: 'deliver-intent', count: 1, blocked: 0 }, { type: 'implement', count: 3, blocked: 1 }],
      spentUsd: 1.234,
      tokens: 5000,
      elapsedMs: 600_000,
      rounds: [{ round: 1, passing: 2, total: 2, outcome: 'done' }],
      verdicts: [{ name: 'critique-code', passed: 3, failed: 1 }],
      repairs: 1,
      escalations: 0,
      blockers: [{ title: 'Say hello', type: 'implement', reason: 'missing /home/op/work/src/hello.ts\nstack' }],
      pullRequests: ['https://github.com/acme/w/pull/7'],
    },
    adrs: [{ id: 'ADR-002', file: 'ADR-002-greet.md' }],
    undelivered: [],
    ...overrides,
  };
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf-8');

describe('recordDelivery', () => {
  it("writes a record holding the run's evidence", () => {
    const root = worktree();
    recordDelivery(root, delivery());

    const record = read(root, `docs/iterations/${DIR}/index.md`);
    for (const line of [
      'type: iteration',
      'status: delivered',
      'from the issue `greet`',
      '- Pull request: <https://github.com/acme/w/pull/7>',
      '- [ADR-002](../../adrs/ADR-002-greet.md)',
      '- **Goals:** 4 (1 `deliver-intent`, 3 `implement`, 1 blocked)',
      '- **Spend:** $1.23, 5000 tokens, 10 min',
      '- **Round 1:** 2/2 criteria passing, done',
      '- **Verdicts:** critique-code 3 passed, 1 failed',
      '- **Blocked:** Say hello (`implement`): missing hello.ts',
    ]) {
      expect(record).toContain(line);
    }
    expect(record).not.toContain('/home/op');
  });

  it('catalogs the record and the ADR the work left out, and logs both in date order', () => {
    const root = worktree();
    recordDelivery(root, delivery());

    expect(read(root, 'docs/iterations/index.md')).toContain(
      `| [old](2026-06-01-00-old/index.md) | Old | shipped |\n| [${DIR}](${DIR}/index.md) | Add a greeting command | delivered |\n\nMore below.`,
    );
    expect(read(root, 'docs/adrs/index.md').match(/ADR-002-greet\.md/g)).toHaveLength(1);
    expect(read(root, 'docs/log.md')).toContain(
      `Newest first.\n\n## 2026-06-26\n\n- **Add a greeting command** — delivered ([${DIR}](iterations/${DIR}/index.md)).` +
        ' Decisions: [ADR-002](adrs/ADR-002-greet.md). Resolved issue `greet`.\n\n## 2026-06-01',
    );
  });

  it.each([
    ['whole', []],
    ['partial', [{ goalId: 'x/b', title: 'Say goodbye', blocker: 'no goodbye' }]],
  ])('leaves docs that pass the docs lint after a %s delivery', (_name, undelivered) => {
    const root = worktree();
    recordDelivery(root, delivery({ undelivered }));
    expect(lintDocs(join(root, 'docs')).hardViolations).toEqual([]);
  });

  it('deletes the source issue once all of its work is delivered', () => {
    const root = worktree();
    recordDelivery(root, delivery());
    expect(existsSync(join(root, 'docs/issues/greet.md'))).toBe(false);
    expect(read(root, 'docs/issues/index.md')).not.toContain('greet');
  });

  it('keeps the source issue, naming what is left, when a module blocked', () => {
    const root = worktree();
    recordDelivery(root, delivery({ undelivered: [{ goalId: 'x/b', title: 'Say goodbye', blocker: 'no goodbye' }] }));

    const issue = read(root, 'docs/issues/greet.md');
    expect(issue).toContain('status: partially-fixed');
    expect(issue).toContain('Remaining: Say goodbye.');
    expect(read(root, `docs/iterations/${DIR}/index.md`)).toContain('## Not delivered\n\n- **Say goodbye**: no goodbye');
    expect(read(root, 'docs/log.md')).toContain('partially delivered; 1 module blocked');
  });

  it.each([null, 'ghost'])('moves no issue when the source is %j', (sourceIssue) => {
    const root = worktree();
    recordDelivery(root, delivery({ sourceIssue }));
    expect(existsSync(join(root, 'docs/issues/greet.md'))).toBe(true);
    expect(read(root, 'docs/log.md')).not.toContain('issue `');
  });

  it('keeps the first record when the same intent is delivered twice in an hour', () => {
    const root = worktree();
    recordDelivery(root, delivery());
    const log = read(root, 'docs/log.md');
    recordDelivery(root, delivery({ intentId: 'again' }));
    expect(read(root, `docs/iterations/${DIR}/index.md`)).toContain('issue-greet-1');
    expect(read(root, 'docs/log.md')).toBe(log);
  });

  it('adds nothing to a repo that keeps no iteration records', () => {
    const root = worktree({ 'README.md': '# Product\n' });
    recordDelivery(root, delivery());
    expect(readdirSync(root)).toEqual(['README.md']);
  });

  it('writes nothing when a document it keeps is a link out of the repo', () => {
    const elsewhere = worktree({ 'log.md': '# Notes\n' });
    const root = worktree();
    rmSync(join(root, 'docs/log.md'));
    symlinkSync(join(elsewhere, 'log.md'), join(root, 'docs/log.md'));
    recordDelivery(root, delivery());
    expect(read(elsewhere, 'log.md')).toBe('# Notes\n');
    expect(existsSync(join(root, 'docs/issues/greet.md'))).toBe(true);
  });

  it('still moves the source issue of a repo that keeps only a backlog', () => {
    const { 'docs/issues/index.md': index, 'docs/issues/greet.md': issue } = FILES;
    const root = worktree({ 'docs/issues/index.md': index!, 'docs/issues/greet.md': issue! });
    recordDelivery(root, delivery());
    expect(readdirSync(join(root, 'docs'))).toEqual(['issues']);
    expect(readdirSync(join(root, 'docs/issues'))).toEqual(['index.md']);
  });
});
