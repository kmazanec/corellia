/** What the control plane's short names for proposals mean to a person. */

import type { Proposal } from '../api/proposals';

export const SOURCES: Record<Proposal['source'], string> = { finding: 'found by a job', signal: 'from GitHub', backlog: 'from the backlog' };
export const KINDS: Record<Proposal['kind'], string> = { product: 'product work', improvement: 'improvement', maintenance: 'maintenance' };

/** Deciders that are not a GitHub login. The colon keeps the names from being anybody's. */
const DECIDERS: Record<string, string> = { 'corellia:operator': 'the operator', 'corellia:triage': "the factory, as its operator's rules allow" };

export const decidedBy = (by: string): string => DECIDERS[by] ?? by;
