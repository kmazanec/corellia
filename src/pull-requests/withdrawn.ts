/**
 * The end of a revision that was taken back because of what became of its pull
 * request (ADR-066): it was closed, or somebody told the factory to leave it
 * alone. The job says so in its detail, which is how one of these is told from a
 * job that a person cancelled.
 */

import type { RevisionJob } from './types.js';

const WITHDRAWN = 'Withdrawn because ';

/** The detail of a job withdrawn for `why`, a clause that reads on from “because”. */
export const withdrawnBecause = (why: string): string => `${WITHDRAWN}${why}.`;

export const wasWithdrawn = ({ detail }: RevisionJob): boolean => detail?.startsWith(WITHDRAWN) === true;
