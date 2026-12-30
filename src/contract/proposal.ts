/**
 * Proposals: root goals the factory would like to run but may not start itself.
 *
 * DESIGN.md "Admission" — the factory never approves its own work queue. A
 * commissioned intent is admitted by being commissioned; everything else (an
 * out-of-scope finding a tree returned, an external signal) is filed as a
 * proposal and waits for a human to approve it into a root or reject it.
 *
 * The queue has no store of its own: a proposal is a `proposal-filed` event and
 * its outcome a `proposal-decided` event, so the open queue is a projection of
 * the log like every other view.
 */

import type { CommissionInput } from './brief.js';

/**
 * Where a proposal came from.
 *
 * - `finding` — a tree returned it as an out-of-scope finding.
 * - `signal`  — an external system (monitor, ticket, webhook) raised it.
 * - `backlog` — the factory picked it out of its own issue backlog.
 */
export type ProposalSource = 'finding' | 'signal' | 'backlog';

export interface Proposal {
  /** Stable id; filing the same id twice is a no-op, so sources may retry. */
  id: string;
  source: ProposalSource;
  title: string;
  /** The repo the work would land in (`owner/name`), or null for the default repo. */
  repo: string | null;
  /** The commission that runs if a human approves. Its id is the resulting root goal id. */
  commission: CommissionInput;
  /** One or two sentences a human can decide on without opening anything else. */
  rationale: string;
  /** Pointers to what prompted it: goal ids, URLs, file paths. Never bodies. */
  evidence: string[];
}

export type ProposalDecision = 'approved' | 'rejected';
