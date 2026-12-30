import { describe, expect, it } from 'vitest';

import { AcceptProposalRequest } from '../../server/src/api/schemas';
import type { Proposal } from '../src/api/proposals';
import { draftOf, editsOf, isRefresh, quotedEvidence, rebased, whatChanged, type DecisionDraft } from '../src/lib/proposal-decision';
import { PROPOSAL } from './proposal-fixture';

const newer = (over: object, rest: Partial<Proposal> = {}): Proposal => ({ ...PROPOSAL, revision: 2, ...rest, commission: { ...PROPOSAL.commission, ...over } as Proposal['commission'] });
const edited = (over: Partial<DecisionDraft>) => editsOf(PROPOSAL, { ...draftOf(PROPOSAL), ...over });

describe('editsOf', () => {
  it('is undefined for a proposal accepted as it is', () => {
    expect(edited({})).toEqual({ edits: undefined });
    expect(edited({ title: ' Fix the flaky login test ' })).toEqual({ edits: undefined });
  });

  it('sends what was changed, as the control plane takes it, and nothing else', () => {
    const outcome = edited({ title: 'Mend login', constraints: 'Do not skip it\n\n Keep it fast ', scope: '', intent: 'spike', ceiling: '2.50', minutes: '20' });
    expect(outcome).toEqual({
      edits: {
        title: 'Mend login',
        constraints: ['Do not skip it', 'Keep it fast'],
        scope: [],
        intent: 'spike',
        spendCeilingUsd: 2.5,
        budget: { attempts: 3, tokens: 200_000, toolCalls: 100, wallClockMs: 1_200_000 },
      },
    });
    expect(AcceptProposalRequest.safeParse({ revision: 1, ...outcome }).success).toBe(true);
  });

  it('keeps a time limit that is no whole number of minutes when another limit is changed', () => {
    expect(edited({ attempts: '4' })).toEqual({ edits: { budget: { attempts: 4, tokens: 200_000, toolCalls: 100, wallClockMs: 100_000 } } });
  });

  it('says what is wrong, field by field', () => {
    expect(edited({ title: 'x', description: ' ', ceiling: '', attempts: '1.5', minutes: '0' })).toEqual({
      errors: {
        title: expect.any(String) as string,
        description: expect.any(String) as string,
        ceiling: expect.any(String) as string,
        attempts: expect.any(String) as string,
        minutes: expect.any(String) as string,
      },
    });
  });
});

describe('a proposal that changed while it was read', () => {
  const latest = newer(
    { title: 'Fix login and logout', scope: ['src/login', 'src/logout'], spec: { ...PROPOSAL.commission.spec, evidence: 'BEGIN\n> both fail\nEND' } },
    { rationale: 'Two issues ask for it.', evidence: [...PROPOSAL.evidence, 'https://github.com/acme/widgets/issues/8'] },
  );

  it('is shown part by part, was and now', () => {
    expect(whatChanged(PROPOSAL, latest)).toEqual([
      { part: 'Why it is proposed', was: 'An issue asks for it.', now: 'Two issues ask for it.' },
      { part: 'Title', was: 'Fix the flaky login test', now: 'Fix login and logout' },
      { part: 'Scope', was: 'src/login\ntest', now: 'src/login\nsrc/logout' },
      { part: 'Evidence quoted', was: 'BEGIN\n> it fails\nEND', now: 'BEGIN\n> both fail\nEND' },
      { part: 'What prompted it', was: PROPOSAL.evidence.join('\n'), now: latest.evidence.join('\n') },
    ]);
    expect(whatChanged(PROPOSAL, newer({}))).toEqual([]);
  });

  it('keeps what the person typed over the new version, and takes the rest from it', () => {
    const next = rebased({ ...draftOf(PROPOSAL), title: 'Mend login', ceiling: '2' }, PROPOSAL, latest);
    expect(next).toEqual({ ...draftOf(latest), title: 'Mend login', ceiling: '2' });
    expect(editsOf(latest, next)).toEqual({ edits: { title: 'Mend login', spendCeilingUsd: 2 } });
  });
});

describe('a knowledge refresh', () => {
  const refresh = newer({ rootType: 'map-repo', spec: { categories: ['stack'], reason: 'Merged changes' }, scope: [] });

  it('sends only its limits, which are all that may be changed', () => {
    expect(isRefresh(refresh)).toBe(true);
    expect(quotedEvidence(refresh)).toBeNull();
    expect(editsOf(refresh, { ...draftOf(refresh), ceiling: '1' })).toEqual({ edits: { spendCeilingUsd: 1 } });
  });
});
