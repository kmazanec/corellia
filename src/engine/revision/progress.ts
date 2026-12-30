/** How far a revision has got with its pull request: what each round is held to beside the acceptance criteria. */

import type { EventStore } from '../../contract/events.js';
import type { RevisionChecks } from '../../contract/goal-type.js';
import type { RevisePrSpec } from '../../contract/pull-request.js';
import { answeredCheckId, PUSHED_CHECK_ID } from '../../library/revise-pr-spec.js';
import type { TreeWorktree } from '../worktree.js';
import { recordedAnswers } from './answers.js';
import { whatIsUnpushed } from './revised-branch.js';

export function revisionChecks(tree: { spec: RevisePrSpec; worktree: TreeWorktree; remote: string; store: EventStore }): RevisionChecks {
  const { spec, worktree, remote, store } = tree;
  return {
    spec,
    async results() {
      const unpushed = whatIsUnpushed(worktree, spec.pullRequest.branch, remote);
      const answers = await recordedAnswers(worktree.goalId, store);
      return [
        { id: PUSHED_CHECK_ID, ok: unpushed === null, detail: unpushed ?? 'the pull request has all of the work' },
        ...spec.items.map(({ id }) => {
          const outcome = answers.get(id)?.outcome;
          return { id: answeredCheckId(id), ok: outcome !== undefined, detail: outcome ?? 'nobody has been given an answer' };
        }),
      ];
    },
  };
}
