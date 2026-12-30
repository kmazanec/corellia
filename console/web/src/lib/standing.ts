/**
 * What the reader may do in an org or a repo, as far as the control plane has
 * said. It decides only what to offer: the control plane checks every request.
 */

import type { Viewer } from '../api/me';
import type { Fleet } from '../factory';

export interface OrgStanding {
  /** May see what the org spends and how it pays. */
  belongs: boolean;
  /** May settle the org's keys, caps, and payment. */
  runsOrg: boolean;
  factoryAdmin: boolean;
  /** The reader's place in the org, said to them. */
  place: string;
}

/** A role not named here gives nothing: someone may reach an org's repo without belonging to the org. */
export function orgStanding(viewer: Viewer, orgId: string): OrgStanding {
  const role: string | undefined = viewer.orgs.find((org) => org.id === orgId)?.role;
  const { factoryAdmin } = viewer;
  const runsOrg = factoryAdmin || role === 'admin';
  return { factoryAdmin, runsOrg, belongs: runsOrg || role === 'member', place: placeOf(role, factoryAdmin) };
}

function placeOf(role: string | undefined, factoryAdmin: boolean): string {
  if (role === 'admin') return 'You are an admin';
  if (role === 'member') return 'You are a member';
  return factoryAdmin ? 'You run the factory' : 'You reach some of its repos';
}

export interface RepoStanding {
  /** May start work on it and decide what is proposed for it. */
  writes: boolean;
  /** May change its settings. */
  runsRepo: boolean;
}

export function repoStanding(viewer: Viewer, permission: Fleet['repos'][number]['permission']): RepoStanding {
  const runsRepo = viewer.factoryAdmin || permission === 'admin';
  return { runsRepo, writes: runsRepo || permission === 'write' };
}
