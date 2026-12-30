import type { GoalTypeDef } from '../../contract/goal-type.js';
import { artifactPresent, filesWithinScope, processClean } from '../checks.js';
import { deployKitChecks } from '../deploy-kit/checks.js';
import { DEPLOY_SPEC_SCHEMA, deploySpecInput } from '../deploy-kit/spec.js';
import { REVISE_PR_SPEC_SCHEMA, revisePrInput } from '../revise-pr-spec.js';

export function deliverTypes(): GoalTypeDef[] {
  return [
    {
      name: 'deliver-intent',
      kind: 'make',
      family: 'deliver',
      leafOnly: false,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [],
      judgeType: 'judge-integration',
      // The root type that commissions intent accepts only spawn + retrieval
      // grants; no code tools, because satisfying intent directly is not its job.
      grants: ['retrieval.api', 'classify_risk', 'spawn'],
      // The root literally cannot satisfy — it has no producing tool. A `satisfy`
      // decision here (e.g. the brain taking the easy exit after a judge-rejected
      // split) is invalid: the engine coerces it to an actionable block instead of
      // looping the attempt loop to an empty-artifact `step-loop:failed` dead-end.
      mustDecompose: true,
      // The milestone loop (ADR-031): the split dispatch arm routes through
      // runMilestone, re-deciding against a frozen acceptance-criteria
      // done-condition each round. maxRounds 50 is a runaway-backstop, NOT a
      // budget proxy (the $15 ceiling and no-progress halt are the real
      // terminators); a commission MAY override it via goal.maxRounds.
      iterative: { maxRounds: 50, acceptanceJudge: 'judge-acceptance' },
    },

    {
      // `prepare-deploy` — the last mile, up to the human's hand. It writes the
      // provider config, a one-command deploy script, and a checklist. It holds
      // file grants only: no shell, no network, and nothing that could run what
      // it wrote.
      name: 'prepare-deploy',
      kind: 'make',
      family: 'deliver',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [artifactPresent, filesWithinScope, processClean, ...deployKitChecks],
      judgeType: 'critique-code',
      grants: ['fs.read', 'fs.write'],
      requiresScope: true,
      inputSchema: DEPLOY_SPEC_SCHEMA,
      validateInput: deploySpecInput,
    },

    {
      // `open-pr` — the ship step. The deliver root spawns this leaf LAST
      // (depending on every build child), once the work is written and verified.
      // It holds repo.branch + repo.pr so the broker exposes push_branch /
      // open_pr; its job is to push the tree's branch and open exactly one PR.
      name: 'open-pr',
      kind: 'make',
      family: 'deliver',
      leafOnly: true,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [artifactPresent],
      judgeType: null,
      grants: ['repo.branch', 'repo.pr'],
    },

    {
      // `revise-pr` — the root of a run that sees one of the factory's own open
      // pull requests through review (ADR-066). It iterates like `deliver-intent`,
      // held to the first delivery's criteria as well as its own, and like it can
      // only spawn. Its spec is built by the control plane, so it takes no free text.
      name: 'revise-pr',
      kind: 'make',
      family: 'deliver',
      leafOnly: false,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [],
      judgeType: 'judge-integration',
      grants: ['retrieval.api', 'classify_risk', 'spawn'],
      mustDecompose: true,
      iterative: { maxRounds: 50, acceptanceJudge: 'judge-acceptance' },
      inputSchema: REVISE_PR_SPEC_SCHEMA,
      validateInput: revisePrInput,
    },

    {
      // `update-pr` — the ship step of a revision, and the last child of every
      // round that ships. It pushes to the pull request it was given and answers
      // each item, and holds no grant to open another.
      name: 'update-pr',
      kind: 'make',
      family: 'deliver',
      leafOnly: true,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [artifactPresent],
      judgeType: null,
      grants: ['repo.branch', 'repo.review'],
    },
  ];
}
