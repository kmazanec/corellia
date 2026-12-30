import type { GoalTypeDef } from '../../contract/goal-type.js';
import { artifactPresent, filesWithinScope, processClean } from '../checks.js';
import {
  scaffoldContractExported,
  scaffoldContractTested,
  scaffoldScriptsGreen,
} from '../scaffold-checks.js';
import { SCAFFOLD_PROJECT, SCAFFOLD_SPEC_SCHEMA, scaffoldSpecInput } from '../scaffold-spec.js';

export function buildTypes(): GoalTypeDef[] {
  return [
    {
      // The first project files in a repo that has none: a skeleton that
      // typechecks and tests green around one frozen contract file. Everything
      // else in a greenfield tree builds on it.
      name: SCAFFOLD_PROJECT,
      kind: 'make',
      family: 'build',
      leafOnly: true,
      // Two rungs at one tier: the second attempt sees what the gate found.
      tier: { default: 'high', ladder: ['high', 'high'] },
      deterministic: [
        artifactPresent,
        filesWithinScope,
        processClean,
        scaffoldContractExported,
        scaffoldContractTested,
        scaffoldScriptsGreen,
      ],
      judgeType: 'critique-code',
      grants: ['fs.read', 'fs.write', 'test.run_scoped', 'repo.command'],
      requiresScope: true,
      inputSchema: SCAFFOLD_SPEC_SCHEMA,
      validateInput: scaffoldSpecInput,
    },

    {
      name: 'freeze-contract',
      kind: 'make',
      family: 'build',
      leafOnly: true,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [artifactPresent, filesWithinScope, processClean],
      judgeType: 'critique-code',
      grants: ['fs.read', 'fs.write', 'test.run_scoped', 'repo.command'],
      // Region-anchored producing leaf — scope is the region it writes within (ADR-039).
      requiresScope: true,
    },

    {
      name: 'implement',
      kind: 'make',
      family: 'build',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [artifactPresent, filesWithinScope, processClean],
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
      ],
      // Region-anchored producing leaf — scope is the region it writes within (ADR-039).
      requiresScope: true,
    },

    {
      name: 'characterize',
      kind: 'make',
      family: 'build',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [artifactPresent, filesWithinScope],
      judgeType: 'critique-code',
      // Characterize writes only to test directories; no production-code writes.
      grants: ['fs.read', 'fs.write_test_dirs', 'test.run_impacted', 'repo.command'],
      // Region-anchored producing leaf — scope is the region it pins behavior for (ADR-039).
      requiresScope: true,
    },
  ];
}
