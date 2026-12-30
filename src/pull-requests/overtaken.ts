/**
 * The end of a revision that somebody pushed ahead of (ADR-066). Their commit
 * stands, and what the revision was given is looked at again from there. The job
 * says so in its detail, which is all the control plane sees of why it ended.
 */

import type { RevisionTerms } from './types.js';

const OVERTAKEN = 'Somebody pushed to this pull request while it was being revised';

export class Overtaken extends Error {
  constructor(branch: string) {
    super(`${OVERTAKEN}, so nothing was put on ${branch} over their work.`);
    this.name = 'Overtaken';
  }
}

export function wasOvertaken(job: RevisionTerms['lastRevision']): boolean {
  return job?.state === 'failed' && job.detail?.startsWith(OVERTAKEN) === true;
}
