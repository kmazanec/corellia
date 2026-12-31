/**
 * Deciding a proposal (ADR-055). An approval turns the proposal's commission into
 * a job; the person approving may change what the job is asked to do and what it
 * may touch and spend, and nothing else.
 */

import type { CommissionInput } from '../contract/brief.js';
import type { FactoryEvent } from '../contract/events.js';
import type { Budget, Intent } from '../contract/goal.js';
import type { ProposalRecord } from './proposal-records.js';
import { isRefresh } from './refresh-proposal.js';

/** What a person may change as they approve. A field left out keeps what was proposed. */
export interface CommissionEdits {
  title?: string | undefined;
  description?: string | undefined;
  constraints?: string[] | undefined;
  scope?: string[] | undefined;
  intent?: Intent | undefined;
  budget?: Budget | undefined;
  spendCeilingUsd?: number | undefined;
}

export type DecisionRefusal = { ok: false; error: 'conflict' | 'invalid'; message: string };

/** Null when `record` may be decided as the caller saw it. */
export function refuseDecision({ proposal, state, revision, decision }: ProposalRecord, seen: number): DecisionRefusal | null {
  if (state !== 'open') return { ok: false, error: 'conflict', message: `proposal ${proposal.id} was already ${state} by ${decision?.by ?? 'someone'}` };
  if (revision === seen) return null;
  return { ok: false, error: 'conflict', message: `proposal ${proposal.id} changed since you read it; read it again` };
}

/** The commission to run, with the approver's changes. Its id, root type, and quoted evidence stay as proposed. */
export function approvedCommission({ proposal }: ProposalRecord, edits: CommissionEdits): { ok: true; commission: CommissionInput } | DecisionRefusal {
  const { title, description, constraints, scope, intent, budget, spendCeilingUsd } = edits;
  if (isRefresh(proposal) && [title, description, constraints, scope, intent].some((e) => e !== undefined)) {
    return { ok: false, error: 'invalid', message: 'only the budget and spend ceiling of a knowledge refresh can be changed' };
  }
  const { commission } = proposal;
  return {
    ok: true,
    commission: {
      ...commission,
      ...(title === undefined ? {} : { title }),
      spec: {
        ...(commission.spec as Record<string, unknown>),
        ...(description === undefined ? {} : { description }),
        ...(constraints === undefined ? {} : { constraints }),
      },
      ...(scope === undefined ? {} : { scope }),
      ...(intent === undefined ? {} : { intent }),
      ...(budget === undefined ? {} : { budget }),
      ...(spendCeilingUsd === undefined ? {} : { spendCeilingUsd }),
    },
  };
}

export function approvalEvent({ proposal }: ProposalRecord, by: string, at: number, reason?: string): FactoryEvent {
  return {
    type: 'proposal-decided',
    at,
    goalId: proposal.id,
    proposalId: proposal.id,
    decision: 'approved',
    by,
    jobId: proposal.commission.id,
    ...(reason === undefined ? {} : { reason }),
  };
}

export function rejectionEvent({ proposal }: ProposalRecord, by: string, at: number, reason: string): FactoryEvent {
  return { type: 'proposal-decided', at, goalId: proposal.id, proposalId: proposal.id, decision: 'rejected', by, reason };
}
