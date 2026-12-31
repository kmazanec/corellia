/**
 * The proposal queue as a projection of the log: every proposal ever filed, with
 * what became of it. The first filing and the first decision count; an update
 * applies only while the proposal is open.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Proposal, ProposalDecision } from '../contract/proposal.js';

export interface ProposalRecord {
  proposal: Proposal;
  /**
   * Counts the versions of an open proposal, from 1. A decision names the one it
   * was made on, so text that changed after a person read it is not approved.
   */
  revision: number;
  state: 'open' | ProposalDecision;
  /** Why triage left it to a person. */
  heldBecause: string | null;
  filedAt: number;
  updatedAt: number;
  decision: { by: string; at: number; reason: string | null; jobId: string | null } | null;
  /** True once the problem was seen to end, so the same evidence later is a new problem. */
  resolved: boolean;
}

/** Whose a proposal is: an org's repo. */
export type Place = Pick<Proposal, 'repo' | 'repoId' | 'orgId'>;

/** What a proposal is about: whose it is, and its dedupe key. */
export type Subject = Place & Pick<Proposal, 'dedupeKey'>;

/**
 * One string per {@link Place}. The repo is GitHub's id where that is known, so
 * a renamed repo keeps its proposals and a new one of the old name has none.
 */
export function placeKey({ repo, repoId, orgId }: Place): string {
  return `${orgId ?? ''}/${repoId ?? repo ?? ''}`;
}

/** The `signalId` of a sighting of `subject` with this evidence. */
export function signalId(subject: Subject, evidence: string): string {
  return `${placeKey(subject)}:${subject.dedupeKey ?? ''}@${evidence}`;
}

/** The evidence part of the {@link signalId} that says a problem ended. No digest is spelled this way. */
export const RESOLVED = 'resolved';

/** Every proposal in `events`, oldest first. */
export function projectProposals(events: Iterable<FactoryEvent>): ProposalRecord[] {
  const records = new Map<string, ProposalRecord>();
  for (const e of events) {
    switch (e.type) {
      case 'proposal-filed':
        if (!records.has(e.proposal.id)) records.set(e.proposal.id, filed(e));
        break;
      case 'proposal-updated': {
        const record = records.get(e.proposal.id);
        if (record?.state !== 'open') break;
        Object.assign(record, { proposal: e.proposal, revision: record.revision + 1, updatedAt: e.at });
        break;
      }
      case 'proposal-decided': {
        const record = records.get(e.proposalId);
        if (record?.state !== 'open') break;
        const decision = { by: e.by, at: e.at, reason: e.reason ?? null, jobId: e.jobId ?? null };
        Object.assign(record, { state: e.decision, updatedAt: e.at, decision });
        break;
      }
      case 'signal-received':
        for (const r of records.values()) if (signalId(r.proposal, RESOLVED) === e.signalId) r.resolved = true;
        break;
    }
  }
  return [...records.values()];
}

function filed(e: Extract<FactoryEvent, { type: 'proposal-filed' }>): ProposalRecord {
  return {
    proposal: e.proposal,
    revision: 1,
    state: 'open',
    heldBecause: e.reason ?? null,
    filedAt: e.at,
    updatedAt: e.at,
    decision: null,
    resolved: false,
  };
}
