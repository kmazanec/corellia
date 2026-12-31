/**
 * What the input channels hand to triage: a proposal that says what it is about
 * and what it rests on, so a second sighting is recognised as one.
 */

import { createHash, randomBytes } from 'node:crypto';

import type { Proposal } from '../contract/proposal.js';

export type Candidate = Proposal & Required<Pick<Proposal, 'dedupeKey' | 'evidenceDigest'>>;

/** The repo a channel is reading: its registered spelling, GitHub's id for it, and the org it is registered to. */
export interface RepoRef {
  repo: string;
  repoId: string | null;
  orgId: string | null;
}

export function repoFields({ repo, repoId, orgId }: RepoRef): Pick<Proposal, 'repo' | 'repoId' | 'orgId'> {
  return { repo, ...(repoId === null ? {} : { repoId }), ...(orgId === null ? {} : { orgId }) };
}

/** An id nobody else holds. Ids are shared by every org, so none is built from a repo's name. */
export function freshId(stem: string): string {
  return `${stem}-${randomBytes(6).toString('hex')}`;
}

export function digestOf(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}
