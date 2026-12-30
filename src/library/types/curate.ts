import type { GoalTypeDef } from '../../contract/goal-type.js';
import { consolidationInput } from '../../memory/curation-spec.js';

export function curateTypes(): GoalTypeDef[] {
  return [
    /**
     * `promote-memory` — takes one lesson into the layer and namespace its spec
     * names, or rejects it. The spec carries the lesson and the place; the
     * brokered `write_memory` tool holds the write to both.
     */
    {
      name: 'promote-memory',
      kind: 'evolve',
      family: 'curate',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid'] },
      deterministic: [],
      judgeType: null,
      // The curate family holds the only memory-write grants in the library.
      grants: ['memory.write'],
    },

    /**
     * `consolidate-memory` — merges the memories of one namespace that say the
     * same thing. The spawner (`src/memory/consolidate.ts`) folds the event log
     * and puts the namespace's memories, with their record of use, in the spec.
     *
     * It writes through `write_memory` and `retire_memory`, which hold the rules:
     * a merge needs two sources on one subject, and a trusted memory leaves only
     * for another trusted one. A retired memory's text stays in the log.
     *
     * Grants: memory.write (curate family) + event-log.read only. No product
     * repo access, no pattern-store access.
     */
    {
      name: 'consolidate-memory',
      kind: 'evolve',
      family: 'curate',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [],
      judgeType: null,
      grants: ['memory.write', 'event-log.read'],
      validateInput: consolidationInput,
    },
  ];
}
