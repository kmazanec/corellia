import type { Proposal } from '../src/api/proposals';

/** An open proposal, as the API shows it. */
export const PROPOSAL: Proposal = {
  id: 'proposal-1',
  source: 'signal',
  title: 'Fix the flaky login test',
  rationale: 'An issue asks for it.',
  repo: 'acme/widgets',
  orgId: '9',
  kind: 'product',
  evidence: ['https://github.com/acme/widgets/issues/7'],
  commission: {
    id: 'job-1',
    title: 'Fix the flaky login test',
    spec: { description: 'Login passes every time', constraints: ['Do not skip it'], provenance: 'GitHub issue #7', evidence: 'BEGIN\n> it fails\nEND' },
    scope: ['src/login', 'test'],
    budget: { attempts: 3, tokens: 200_000, toolCalls: 100, wallClockMs: 100_000 },
    spendCeilingUsd: 5,
  },
  state: 'open',
  revision: 1,
  heldBecause: 'waits for a person',
  filedAt: 1,
  updatedAt: 1,
  decision: null,
};
