/**
 * `answer_review`: how a revision tells reviewers what it did about each item
 * (ADR-066). Like `open_pr` it runs in the engine, which alone holds the token.
 *
 * An answer is recorded as soon as it is posted, so a run that dies half-way says
 * nothing twice. What an answer claims is checked before anybody reads it: `done`
 * needs a commit that this revision put on the pull request, and of a conflict that commit
 * has to have the base branch in it.
 */

import type { EventStore } from '../../contract/events.js';
import type { ItemOutcome, ReviewItem } from '../../contract/pull-request.js';
import type { ToolImpl } from '../../contract/tool.js';
import { isAncestor } from '../../library/repo-git.js';
import { findSecretValues } from '../../library/secret-values.js';
import { knownRemoteHead } from '../git-push.js';
import type { GitTokenSource } from '../git-token.js';
import type { FetchTransport } from '../pr-tools.js';
import { processPatternsFor, scanDiffForProcessLanguage } from '../process-clean.js';
import type { TreeWorktree } from '../worktree.js';
import { answerPoster, clipped, MAX_ANSWER_CHARS, type Answer, type Posted } from './answer-post.js';
import { recordedAnswers } from './answers.js';
import type { BaseMerge } from './base-merge.js';
import type { PullRequestRevision } from './pull-request-revision.js';
import { pushedBy, whatIsUnpushed } from './revised-branch.js';

const OUTCOMES: readonly ItemOutcome[] = ['done', 'answered', 'declined', 'out-of-scope'];

export interface AnswerReviewDeps {
  revision: PullRequestRevision;
  /** Why the factory may not write to this pull request, or null. */
  refusal: () => Promise<string | null>;
  worktree: TreeWorktree;
  remote: string;
  repoSlug: string;
  factoryRepoSlug: string | undefined;
  store: EventStore;
  gitToken: GitTokenSource;
  fetchTransport: FetchTransport;
  now: () => number;
}

export function answerReviewTool(deps: AnswerReviewDeps): ToolImpl {
  const { revision, store, worktree } = deps;
  const { pullRequest, items } = revision.spec;
  const refused = (reason: string): { ok: false; output: string } => ({ ok: false, output: `answer_review: ${reason}` });

  return {
    def: {
      name: 'answer_review',
      description:
        'Answer every item this revision was given, in one call. A comment on a line is answered in its thread, and the rest share one comment. ' +
        'Refused while an item has no answer, and for "done" until the change is pushed. An item already answered is not answered twice.',
      parameters: {
        type: 'object',
        properties: {
          answers: {
            type: 'array',
            description: 'One answer for each item.',
            items: {
              type: 'object',
              properties: {
                item: { type: 'string', description: 'The id of the item.' },
                outcome: {
                  type: 'string',
                  enum: OUTCOMES,
                  description:
                    'done: the pull request now has a change that deals with it. answered: it asked something and this is the answer. ' +
                    'declined: not done, for the reason given. out-of-scope: it asks for more than the pull request was commissioned for.',
                },
                text: { type: 'string', description: 'A sentence or two for the person who wrote the item: what changed, the answer, or the reason.' },
              },
              required: ['item', 'outcome', 'text'],
            },
          },
        },
        required: ['answers'],
      },
    },

    async execute(goal, args) {
      const notOurs = await deps.refusal();
      if (notOurs !== null) return refused(`${notOurs}.`);

      const given = readAnswers(args['answers'], items);
      if (typeof given === 'string') return refused(given);
      const recorded = await recordedAnswers(worktree.goalId, store);
      const missing = items.filter(({ id }) => !recorded.has(id) && !given.some(({ item }) => item.id === id));
      if (missing.length > 0) return refused(`no answer for ${missing.map(({ id }) => id).join(', ')}. Every item needs one.`);
      const answers = given.filter(({ item }) => !recorded.has(item.id));
      if (answers.length === 0) return { ok: true, output: 'answer_review: every item is already answered. There is nothing left to do.' };

      const head = knownRemoteHead(worktree.root, pullRequest.branch, deps.remote) ?? revision.spec.headSha;
      const wrong =
        whyNotOfConflict(answers, revision.merge, (sha) => isAncestor(worktree.root, sha, head)) ??
        whyNotDone(answers, {
          unpushed: whatIsUnpushed(worktree, pullRequest.branch, deps.remote),
          pushed: await pushedBy(worktree.goalId, pullRequest.branch, store),
        }) ??
        unfitToPost(answers, deps);
      if (wrong !== null) return refused(wrong);

      const poster = answerPoster({ ...deps, pullRequest, headSha: head });
      const record = async ({ item, outcome, text }: Answer, { id: replyId }: Posted): Promise<void> => {
        const about = { goalId: goal.id, url: pullRequest.url, item: item.id };
        const pointers = { ...(outcome === 'done' ? { sha: head } : {}), ...(replyId === undefined ? {} : { replyId }) };
        await store.append({ type: 'review-item-answered', at: deps.now(), ...about, outcome, text, ...pointers });
      };

      try {
        const elsewhere: Answer[] = [];
        for (const answer of answers) {
          const { item } = answer;
          const reply = item.kind === 'comment' && item.on === 'line' ? await poster.inThread(answer, item) : null;
          if (reply === null) elsewhere.push(answer);
          else await record(answer, reply);
        }
        if (elsewhere.length > 0) {
          const comment = await poster.inConversation(elsewhere);
          for (const answer of elsewhere) await record(answer, comment);
        }
      } catch (err) {
        return refused(`${err instanceof Error ? err.message : String(err)}. What was posted is recorded, so call again with the same answers to post the rest.`);
      }
      return { ok: true, output: `answer_review: answered ${answers.map(({ item }) => item.id).join(', ')} on ${pullRequest.url}` };
    },
  };
}

/** The answers in a call, or what is wrong with them. */
function readAnswers(value: unknown, items: readonly ReviewItem[]): Answer[] | string {
  if (!Array.isArray(value)) return '"answers" must be a list of { item, outcome, text }.';
  const answers: Answer[] = [];
  for (const entry of value as unknown[]) {
    const { item: id, outcome, text } = (entry ?? {}) as Record<string, unknown>;
    const item = items.find((candidate) => candidate.id === id);
    if (item === undefined) return `there is no item ${JSON.stringify(id)}. The items are ${items.map((known) => known.id).join(', ')}.`;
    if (answers.some((answer) => answer.item === item)) return `${item.id} is answered twice in this call. Give it one answer.`;
    if (!OUTCOMES.includes(outcome as ItemOutcome)) return `the outcome for ${item.id} must be one of ${OUTCOMES.join(', ')}.`;
    if (typeof text !== 'string' || text.trim() === '') return `the answer to ${item.id} has no text.`;
    answers.push({ item, outcome: outcome as ItemOutcome, text: clipped(text.trim(), MAX_ANSWER_CHARS) });
  }
  return answers;
}

/** Why `done` would not be true, or null. */
function whyNotDone(answers: readonly Answer[], { unpushed, pushed }: { unpushed: string | null; pushed: string[] }): string | null {
  const done = answers.filter(({ outcome }) => outcome === 'done').map(({ item }) => item.id);
  if (done.length === 0) return null;
  if (unpushed !== null) return `${done.join(', ')} cannot be done yet: ${unpushed}. Call push_branch first.`;
  if (pushed.length > 0) return null;
  return `${done.join(', ')} cannot be done: this revision has pushed nothing. If the item needed no change, or somebody else has made it, its outcome is "answered" or "declined".`;
}

/** Why the outcome given for the conflict is not what became of it, or null. */
function whyNotOfConflict(answers: readonly Answer[], merge: BaseMerge | undefined, isOnPullRequest: (sha: string) => boolean): string | null {
  const answer = answers.find(({ item }) => item.kind === 'conflict');
  if (answer === undefined) return null;
  const { item, outcome } = answer;
  const isMerge = merge?.is === 'drafted' || merge?.is === 'pushed';
  if (isMerge && isOnPullRequest(merge.baseSha)) {
    return outcome === 'done' ? null : `the outcome for ${item.id} is "done": the base branch is merged in, and the pull request has the merge.`;
  }
  if (outcome === 'declined') return null;
  if (isMerge) return `${item.id} is not dealt with: the merge of the base branch is not on the pull request. Call push_branch first, or decline the item with the reason.`;
  if (merge?.is === 'not-needed') {
    return outcome === 'answered' ? null : `the outcome for ${item.id} is "answered": ${merge.why}, and nothing was merged here.`;
  }
  return `${item.id} can only be declined: the base branch is not merged in here${merge === undefined ? '' : `, because ${merge.why}`}.`;
}

/** Why these words may not go to the pull request, or null: they are held to what a pushed diff is. */
function unfitToPost(answers: readonly Answer[], { repoSlug, factoryRepoSlug }: AnswerReviewDeps): string | null {
  for (const { item, text } of answers) {
    const secret = findSecretValues(text).find((match) => match.plausible);
    if (secret !== undefined) return `the answer to ${item.id} contains a secret value (${secret.kind}). Remove it.`;
    const added = text.split('\n').map((line) => `+${line}`).join('\n');
    const clean = scanDiffForProcessLanguage(added, processPatternsFor(repoSlug, factoryRepoSlug));
    if (!clean.ok) {
      const lines = clean.offenses.map((offense) => offense.replace(/^.*?:\d+: \+/, '')).join('\n');
      return `the answer to ${item.id} speaks of how the work was run. Say only what a reviewer needs. The lines at fault:\n${lines}`;
    }
  }
  return null;
}
