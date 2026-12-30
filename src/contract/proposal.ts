/**
 * Proposals: root goals the factory would like to run but may not start itself.
 *
 * DESIGN.md "Admission" — the factory never approves its own work queue. A
 * commissioned intent is admitted by being commissioned; everything else (an
 * out-of-scope finding a tree returned, an external signal) is filed as a
 * proposal and waits for a human to approve it into a root or reject it. The one
 * exception is upkeep the operator has allowed in advance (ADR-055).
 *
 * The queue has no store of its own: a proposal is a `proposal-filed` event and
 * its outcome a `proposal-decided` event, so the open queue is a projection of
 * the log like every other view.
 */

import type { CommissionInput } from './brief.js';
import type { JobKind } from './jobs.js';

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
  /** The repo the work would land in (`owner/name`), as it was called at the time, or null for the default repo. */
  repo: string | null;
  /** GitHub's id for that repo, which a rename does not change. Absent when the factory was not told it. */
  repoId?: string;
  /** The commission that runs if a human approves. Its id is the resulting root goal id. */
  commission: CommissionInput;
  /** One or two sentences a human can decide on without opening anything else. */
  rationale: string;
  /** Pointers to what prompted it: goal ids, URLs, file paths. Never bodies. */
  evidence: string[];
  /** The org the repo is registered to, whose people may see and decide it. Absent when no org owns the repo. */
  orgId?: string;
  /** The kind of job an approval queues. Defaults to `product`. */
  jobKind?: JobKind;
  /**
   * What the proposal is about, stable across sightings (one issue, one branch's
   * CI, one repo's knowledge). Triage keeps at most one open proposal per key,
   * repo, and org.
   */
  dedupeKey?: string;
  /** Digest of the evidence. After a decision, the same digest does not ask again. */
  evidenceDigest?: string;
}

export type ProposalDecision = 'approved' | 'rejected';

/** Who a decision is by when the factory's own rules took it. The colon keeps it from being a GitHub login. */
export const TRIAGE_ACTOR = 'corellia:triage';
