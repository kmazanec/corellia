/**
 * Whose memory a queue job may write (ADR-060).
 *
 * A fleet serves repos of different owners, and the spec of a curate goal is
 * written by a model that has read one of them. What it wrote about another
 * repo, or for every repo, would be read by someone else's jobs.
 *
 * An improvement job is the one job with two repos to speak for: it runs on the
 * factory's repo and has read the log of a run on another. It may file what it
 * learned about that one. Which repo that is comes from the commission the queue
 * wrote, never from the model.
 */

import type { MemoryNamespace } from './ledger.js';

export interface MemoryConfinement {
  /** Another repo the goal may write about, as project memory names it. */
  alsoAbout?: string;
}

/** Why a goal may not write in `place`, or null when it may. Without a confinement, every place is open. */
export function confinementObjection(
  goal: { project?: string; confined?: MemoryConfinement },
  place: MemoryNamespace,
): string | null {
  if (goal.confined === undefined) return null;
  const repos = [goal.project, goal.confined.alsoAbout].filter((repo) => repo !== undefined);
  const isAllowed = place.layer === 'project' && place.namespace !== undefined && repos.includes(place.namespace);
  if (isAllowed) return null;
  return `this job may write only what is about its own repo${goal.confined.alsoAbout !== undefined ? ` or ${goal.confined.alsoAbout}` : ''}`;
}
