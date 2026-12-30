import type { GoalTypeDef } from '../../contract/goal-type.js';
import { artifactPresent, filesWithinScope, processClean } from '../checks.js';
import { declaredAssetsVendored, declaredFactsCited } from '../declared-needs-checks.js';
import { specWithExternalFacts, specWithExternalNeeds } from '../external-needs.js';
import { noSecretValues } from '../secret-diff.js';

export function buildTypes(): GoalTypeDef[] {
  return [
    {
      name: 'freeze-contract',
      kind: 'make',
      family: 'build',
      leafOnly: true,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [artifactPresent, filesWithinScope, processClean, noSecretValues, declaredFactsCited],
      judgeType: 'critique-code',
      grants: ['fs.read', 'fs.write', 'test.run_scoped', 'repo.command'],
      validateInput: specWithExternalFacts,
      // Region-anchored producing leaf — scope is the region it writes within (ADR-039).
      requiresScope: true,
    },

    {
      name: 'implement',
      kind: 'make',
      family: 'build',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [
        artifactPresent,
        filesWithinScope,
        processClean,
        noSecretValues,
        declaredAssetsVendored,
        declaredFactsCited,
      ],
      judgeType: 'critique-code',
      grants: [
        'fs.read',
        'fs.write',
        'test.run_impacted',
        'knowledge.find_symbol',
        'knowledge.find_exemplar',
        'knowledge.impact',
        'knowledge.conventions_for',
        'knowledge.stack_versions',
        'repo.command',
        // The one type that vendors a file from outside (ADR-058). Which hosts it may
        // reach is the commission's and the operator's to say, never the goal's.
        'asset.fetch',
      ],
      validateInput: specWithExternalNeeds,
      // Region-anchored producing leaf — scope is the region it writes within (ADR-039).
      requiresScope: true,
    },

    {
      name: 'characterize',
      kind: 'make',
      family: 'build',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [artifactPresent, filesWithinScope, noSecretValues],
      judgeType: 'critique-code',
      // Characterize writes only to test directories; no production-code writes.
      grants: ['fs.read', 'fs.write_test_dirs', 'test.run_impacted', 'repo.command'],
      // Region-anchored producing leaf — scope is the region it pins behavior for (ADR-039).
      requiresScope: true,
    },
  ];
}
