/** The admission rules, folded over a log the way the queue folds them. */

import { describe, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import type { JobState } from '../../src/contract/jobs.js';
import type { Candidate } from '../../src/triage/candidate.js';
import { approvalEvent, rejectionEvent } from '../../src/triage/decisions.js';
import { PROPOSAL_EVENTS, projectProposals } from '../../src/triage/proposal-records.js';
import { refreshProposal } from '../../src/triage/refresh-proposal.js';
import { CI_KEY, failingCiProposal, issueProposal } from '../../src/triage/signal-proposals.js';
import {
  HOLD_EVERYTHING,
  MAX_OPEN_PER_REPO,
  mayStart,
  REMEMBER_MS,
  resolutionEvents,
  SETTLE_MS,
  triage,
  triageEvents,
  withdrawalEvents,
  type Triage,
  type TriagePolicy,
} from '../../src/triage/triage.js';

const REPO = { repo: 'acme/widgets', orgId: '7' };
const issue = (number: number, body = 'It breaks.') => issueProposal(REPO, 'corellia', { number, title: 'Broken', body });
const refresh = (sha: string, ...categories: Parameters<typeof refreshProposal>[1]['categories']) =>
  refreshProposal(REPO, { sha, categories, url: `https://github.com/acme/widgets/commit/${sha}` });

class Log {
  events: FactoryEvent[] = [];
  jobs = new Map<string, JobState>();
  now = 1_000;
  policy: TriagePolicy = HOLD_EVERYTHING;

  get records() {
    return projectProposals(this.events);
  }
  get open() {
    return this.records.filter((r) => r.state === 'open');
  }
  offer(candidate: Candidate): Triage {
    const ctx = { records: this.records, jobs: this.jobs, policy: this.policy, now: this.now };
    const verdict = triage(candidate, ctx);
    this.events.push(...triageEvents(candidate, verdict, ctx));
    return verdict;
  }
  approve(job: JobState): string {
    const [record] = this.open;
    this.events.push(approvalEvent(record!, 'ada', this.now));
    this.jobs.set(record!.proposal.commission.id, job);
    return record!.proposal.commission.id;
  }
  reject(): void {
    this.events.push(rejectionEvent(this.open[0]!, 'ada', this.now, 'not worth it'));
  }
}

describe('admission triage', () => {
  it('holds what nobody commissioned for a person, and says why', () => {
    const log = new Log();
    expect(log.offer(issue(1))).toEqual({ outcome: 'hold', reason: 'waits for a person' });
    expect(log.records).toMatchObject([{ state: 'open', revision: 1, heldBecause: 'waits for a person', proposal: { repo: 'acme/widgets', orgId: '7' } }]);
    expect(log.events).toContainEqual(expect.objectContaining({ type: 'signal-received', channel: 'issue' }));
  });

  it('keeps one open proposal per subject, and replaces its evidence when that changes', () => {
    const log = new Log();
    log.offer(issue(1));
    const [first] = log.records;
    const before = log.events.length;
    expect(log.offer(issue(1)).outcome).toBe('merge');
    expect(log.events).toHaveLength(before);

    expect(log.offer(issue(1, 'It breaks on Tuesdays.')).outcome).toBe('merge');
    const [second, ...others] = log.records;
    expect(others).toEqual([]);
    expect(second).toMatchObject({ revision: 2, state: 'open', proposal: { id: first!.proposal.id, commission: { id: first!.proposal.commission.id } } });
    expect(JSON.stringify(second!.proposal.commission.spec)).toContain('on Tuesdays');
  });

  it('does not ask again on evidence a person has decided, until it changes or is old', () => {
    const log = new Log();
    log.offer(issue(1));
    log.reject();
    const before = log.events.length;
    expect(log.offer(issue(1)).outcome).toBe('reject');
    expect(log.events).toHaveLength(before);
    expect(log.offer(issue(1, 'New details.')).outcome).toBe('hold');

    const later = new Log();
    later.offer(issue(2));
    later.reject();
    later.now += REMEMBER_MS + 1;
    expect(later.offer(issue(2)).outcome).toBe('hold');
  });

  it('merges a sighting into the job already working on it', () => {
    const log = new Log();
    log.offer(issue(1));
    const jobId = log.approve('running');
    expect(log.offer(issue(1, 'Edited meanwhile.'))).toMatchObject({ outcome: 'merge', update: null, reason: expect.stringContaining(jobId) });
    log.jobs.set(jobId, 'done');
    expect(log.offer(issue(1)).outcome).toBe('reject');
    expect(log.offer(issue(1, 'Edited meanwhile.')).outcome).toBe('hold');
  });

  it('withdraws a proposal whose cause is gone, without remembering it as an answer', () => {
    const log = new Log();
    log.offer(issue(1));
    log.events.push(...withdrawalEvents(log.records[0]!.proposal, 'issue #1 was closed', log.records, log.now));
    expect(log.records[0]).toMatchObject({ state: 'rejected', decision: { by: 'corellia:triage', reason: 'issue #1 was closed' } });
    expect(log.offer(issue(1)).outcome).toBe('hold');
  });

  it('treats the same CI failure after a recovery as a new one, and before it as decided', () => {
    const failing = () => failingCiProposal(REPO, { sha: 'a'.repeat(40), checks: ['lint'] });
    const log = new Log();
    log.offer(failing());
    log.reject();
    expect(log.offer(failing()).outcome).toBe('reject');
    const resolved = () => resolutionEvents({ repo: REPO.repo, dedupeKey: CI_KEY }, 'CI passes again', log.records, log.now);
    log.events.push(...resolved());
    expect(resolved()).toEqual([]);
    expect(log.offer(failing()).outcome).toBe('hold');
  });

  it('stops filing when a person already has enough to decide, and records that once', () => {
    const log = new Log();
    for (let n = 1; n <= MAX_OPEN_PER_REPO; n++) log.offer(issue(n));
    expect(log.offer(issue(99))).toMatchObject({ outcome: 'reject', reason: expect.stringContaining('already wait') });
    const before = log.events.length;
    log.offer(issue(99));
    expect(log.events).toHaveLength(before);
    expect(log.offer({ ...issue(99), repo: 'acme/other' }).outcome).toBe('hold');
    log.reject();
    expect(log.offer(issue(99)).outcome).toBe('hold');
  });

  it('keeps repos and orgs apart', () => {
    const log = new Log();
    log.offer(issue(1));
    log.offer({ ...issue(1), orgId: '8' });
    log.offer({ ...issue(1), repo: 'acme/other' });
    expect(log.open).toHaveLength(3);
  });
});

describe('merges', () => {
  it('collapse into one refresh that covers every category they touched', () => {
    const log = new Log();
    log.offer(refresh('a', 'stack'));
    log.offer(refresh('b', 'architecture'));
    log.offer(refresh('c', 'stack'));
    expect(log.open).toHaveLength(1);
    expect(log.open[0]!.proposal).toMatchObject({
      jobKind: 'maintenance',
      commission: { rootType: 'map-repo', spec: { categories: ['architecture', 'stack'] }, spendCeilingUsd: 2 },
      evidence: ['a', 'b', 'c'].map((sha) => `https://github.com/acme/widgets/commit/${sha}`),
    });
  });

  it('need no second refresh while a queued one will read them, and do once it has started', () => {
    const log = new Log();
    log.offer(refresh('a', 'stack', 'deps'));
    const jobId = log.approve('queued');
    expect(log.offer(refresh('b', 'deps')).outcome).toBe('merge');
    expect(log.offer(refresh('c', 'architecture')).outcome).toBe('hold');
    log.events.push(rejectionEvent(log.open[0]!, 'ada', log.now, 'no'));
    log.jobs.set(jobId, 'running');
    expect(log.offer(refresh('d', 'deps')).outcome).toBe('hold');
  });

  it('start by themselves only where the operator allowed it, after the burst has settled', () => {
    const allowed: TriagePolicy = { refreshesItself: (repo) => repo === 'acme/widgets' };
    const log = new Log();
    log.offer(refresh('a', 'stack'));
    log.offer(issue(1));
    log.offer(failingCiProposal(REPO, { sha: 'b', checks: ['lint'] }));
    const startable = (policy: TriagePolicy, at: number) => log.records.filter((r) => mayStart(r, policy, at) !== null).map((r) => r.proposal.dedupeKey);
    expect(startable(HOLD_EVERYTHING, log.now + 10 * SETTLE_MS)).toEqual([]);
    expect(startable({ refreshesItself: (repo) => repo === 'acme/other' }, log.now + SETTLE_MS)).toEqual([]);
    expect(startable(allowed, log.now + SETTLE_MS - 1)).toEqual([]);
    expect(startable(allowed, log.now + SETTLE_MS)).toEqual(['merge:knowledge']);
  });
});

it('reads its queue back from the event types it says it needs', () => {
  const log = new Log();
  log.offer(issue(1));
  log.offer(issue(1, 'x'));
  log.approve('queued');
  expect(new Set(log.events.map((e) => e.type))).toEqual(new Set(PROPOSAL_EVENTS));
});
