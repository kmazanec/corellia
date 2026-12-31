import { describe, expect, it } from 'vitest';
import { parseFactoryEvent } from '../../src/contract/event-parser.js';

describe('parseFactoryEvent pattern trust event', () => {
  it('accepts pattern-trust-signed events', () => {
    const parsed = parseFactoryEvent({
      type: 'pattern-trust-signed',
      at: 1,
      goalId: 'g1',
      shape: 'shape-a',
      from: 'provisional',
      to: 'trusted',
      signer: 'keith',
      rationale: 'worked repeatedly',
    });

    expect(parsed).toMatchObject({ type: 'pattern-trust-signed', to: 'trusted' });
  });

  it('rejects invalid pattern trust statuses', () => {
    const parsed = parseFactoryEvent({
      type: 'pattern-trust-signed',
      at: 1,
      goalId: 'g1',
      shape: 'shape-a',
      from: 'none',
      to: 'trusted',
      signer: 'keith',
      rationale: 'worked repeatedly',
    });

    expect(parsed).toBeNull();
  });

  it('rejects missing signer or rationale', () => {
    expect(parseFactoryEvent({
      type: 'pattern-trust-signed',
      at: 1,
      goalId: 'g1',
      shape: 'shape-a',
      from: 'provisional',
      to: 'trusted',
      rationale: 'worked repeatedly',
    })).toBeNull();
  });
});

describe('parseFactoryEvent judge verdict', () => {
  const verdict = {
    type: 'judge-verdict', at: 1, goalId: 'g1', judgeType: 'judge-split', tier: 'mid',
    verdict: { pass: false, findings: [] },
  };

  it('keeps the split proposal a failing verdict sent back, which is optional', () => {
    const proposal = [{ localId: 'a', type: 'implement', title: 'a', spec: {}, dependsOn: [], scope: [], budgetShare: 1 }];
    expect(parseFactoryEvent({ ...verdict, proposal })).toEqual({ ...verdict, proposal });
    expect(parseFactoryEvent(verdict)).toEqual(verdict);
    expect(parseFactoryEvent({ ...verdict, proposal: 'a' })).toBeNull();
  });
});

describe('parseFactoryEvent — front-door and external-world events', () => {
  const base = { at: 1, goalId: 'g1' };
  const proposal = {
    id: 'p1',
    source: 'finding',
    title: 'Fix the flaky retry',
    repo: null,
    commission: { id: 'p1', title: 'Fix the flaky retry', spec: {}, scope: ['src/a'] },
    rationale: 'Seen while building g1.',
    evidence: ['g1'],
  };
  const asset = { url: 'https://example.test/a.pdf', path: 'public/a.pdf', sha256: 'ab', bytes: 3, contentType: 'application/pdf' };
  const fact = {
    id: 'rate',
    claim: 'The rate is 5%.',
    value: '5%',
    source: { url: 'https://example.test', sha256: 'ab', retrievedAt: 1, excerpt: '5%' },
    confidence: 'high',
  };
  const manifest = {
    scope: ['src/'],
    scopeConforms: true,
    files: [],
    symbols: [],
    contracts: [],
    tests: { files: [], casesAdded: 0, casesRemoved: 0 },
  };
  const candidate = { id: 'm2', summary: 's', ref: 'r' };

  const accepted = [
    { type: 'criterion-amended', criterionId: 'c1', from: 'a', to: 'b', evidence: 'src/a.ts' },
    { type: 'criterion-overruled', criterionId: 'c1', claim: 'it retries', item: 'comment-7' },
    { type: 'review-manifest', treeId: 't1', manifest },
    { type: 'diff-recorded', treeId: 't1', diff: { files: [{ path: 'a', patch: '' }, { path: 'b', omitted: 'binary' }], total: 3 } },
    { type: 'asset-acquired', asset },
    { type: 'fact-grounded', fact },
    { type: 'fact-checked', factId: 'rate', outcome: 'changed', detail: 'the excerpt is gone' },
    { type: 'memory-conflict', candidate, existingId: 'm1', resolution: 'escalated', reason: 'opposite claims' },
    { type: 'memory-evicted', memoryId: 'm1', reason: 'contradicted', supersededBy: 'm2' },
    { type: 'proposal-filed', proposal },
    { type: 'proposal-filed', proposal: { ...proposal, repoId: '70', orgId: '7', jobKind: 'maintenance', dedupeKey: 'k', evidenceDigest: 'd' }, reason: 'waits' },
    { type: 'proposal-updated', proposal, reason: 'newer evidence' },
    { type: 'proposal-decided', proposalId: 'p1', decision: 'approved', by: 'keith', jobId: 'p1' },
    { type: 'signal-received', channel: 'alerts', signalId: 's1', summary: 'error rate up' },
    { type: 'merge-observed', repo: 'o/r', sha: 'abc', paths: ['src/a.ts'], categories: ['stack'] },
    { type: 'repo-status-changed', repo: 'o/r', status: 'revoked', actor: 'github' },
  ];

  it.each(accepted)('accepts $type', (event) => {
    expect(parseFactoryEvent({ ...base, ...event })).toMatchObject({ type: event.type });
  });

  const rejected: Array<[string, Record<string, unknown>]> = [
    ['an unknown proposal source', { type: 'proposal-filed', proposal: { ...proposal, source: 'factory' } }],
    ['an unknown job kind', { type: 'proposal-filed', proposal: { ...proposal, jobKind: 'urgent' } }],
    ['an update that does not say why', { type: 'proposal-updated', proposal }],
    ['a proposal with no commission', { type: 'proposal-filed', proposal: { ...proposal, commission: undefined } }],
    ['an unknown decision', { type: 'proposal-decided', proposalId: 'p1', decision: 'maybe', by: 'keith' }],
    ['an unattributed decision', { type: 'proposal-decided', proposalId: 'p1', decision: 'approved' }],
    ['a fact with no source digest', { type: 'fact-grounded', fact: { ...fact, source: { url: 'https://example.test' } } }],
    ['an unknown fact-check outcome', { type: 'fact-checked', factId: 'rate', outcome: 'fine', detail: '' }],
    ['an asset with no digest', { type: 'asset-acquired', asset: { ...asset, sha256: undefined } }],
    ['an unknown knowledge category', { type: 'merge-observed', repo: 'o/r', sha: 'abc', paths: [], categories: ['vibes'] }],
    ['a diff whose lines are not text', { type: 'diff-recorded', treeId: 't1', diff: { files: [{ path: 'a', patch: ['+a'] }], total: 1 } }],
    ['an unknown repo status', { type: 'repo-status-changed', repo: 'o/r', status: 'paused', actor: 'keith' }],
  ];

  it.each(rejected)('rejects %s', (_label, event) => {
    expect(parseFactoryEvent({ ...base, ...event })).toBeNull();
  });
});
