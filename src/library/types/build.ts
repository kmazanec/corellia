import type { GoalTypeDef } from '../../contract/goal-type.js';
import { artifactPresent, filesWithinScope, processClean } from '../checks.js';
import { declaredAssetsVendored, declaredFactsCited } from '../declared-needs-checks.js';
import { specWithExternalFacts, specWithExternalNeeds } from '../external-needs.js';
import { codeParses } from '../code-parses.js';
import { noSecretValues } from '../secret-diff.js';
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
      // The spec names the stack, the contract, and the scripts, and the gate runs
      // them, so the work is determined. The climb is a second attempt that has
      // seen what the first one's scripts printed.
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [
        artifactPresent,
        filesWithinScope,
        processClean,
        noSecretValues,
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
        codeParses,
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
      deterministic: [artifactPresent, filesWithinScope, codeParses, noSecretValues],
      judgeType: 'critique-code',
      // Characterize writes only to test directories; no production-code writes.
      grants: ['fs.read', 'fs.write_test_dirs', 'test.run_impacted', 'repo.command'],
      // Region-anchored producing leaf — scope is the region it pins behavior for (ADR-039).
      requiresScope: true,
    },
  ];
}
