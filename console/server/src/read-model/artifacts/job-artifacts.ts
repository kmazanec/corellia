/**
 * Everything a job produced, folded from its events alone: no worktree, no log
 * file, and no call to GitHub is needed to read it. It works the same while the
 * job runs, showing what there is so far.
 *
 * The contents are model output and repo text. They go out as plain strings with
 * their sizes capped, and nothing here vouches for a URL.
 */

import type { FactoryEvent } from '../../factory.js';
import { acceptance, type AcceptanceSheet } from './acceptance.js';
import type { CappedList } from './capped.js';
import { branches, changes, type Branch, type Changes } from './delivery.js';
import { emissions, type Emission } from './emissions.js';
import { knowledge, lookups, type KnowledgeEntry, type Lookups, type RegionEntry } from './knowledge.js';

export interface JobArtifacts {
  branches: CappedList<Branch>;
  /** Null until the job's run has ended, whether its work was then collected or kept. */
  changes: Changes | null;
  acceptance: CappedList<AcceptanceSheet>;
  emissions: CappedList<Emission>;
  knowledge: { artifacts: CappedList<KnowledgeEntry>; regions: CappedList<RegionEntry> };
  lookups: Lookups;
}

export function jobArtifacts(events: readonly FactoryEvent[], now: number): JobArtifacts {
  return {
    branches: branches(events),
    changes: changes(events),
    acceptance: acceptance(events),
    emissions: emissions(events),
    knowledge: knowledge(events),
    lookups: lookups(events, now),
  };
}
