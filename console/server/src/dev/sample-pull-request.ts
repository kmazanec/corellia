/**
 * What becomes of the pull request a sample run opened (ADR-066): a check fails, a
 * reviewer comments, one revision deals with both, and it is ready for a person.
 * What the revision is given comes from the factory's own rules, so it reads as a
 * real one does.
 */

import {
  decide,
  projectPullRequests,
  revisionCommission,
  sampleRun,
  type CommissionInput,
  type FactoryEvent,
  type Goal,
  type ItemOutcome,
  type PullRequestRecord,
  type PullRequestSnapshot,
  type ReviewItem,
} from '../factory.js';

const HEAD = 'c0ffee1234567890abcdef1234567890abcdef12';
const REVISED_HEAD = '7d1e0c2b9a8f7e6d5c4b3a29181706f5e4d3c2b1';
const MINUTE = 60_000;

const ANSWERS: Record<string, { outcome: ItemOutcome; text: string }> = {
  check: { outcome: 'done', text: 'The test read the wall clock, so it failed whenever a minute turned over. It now uses the injected clock.' },
  naming: { outcome: 'done', text: 'Renamed it to `takeToken`, here and where it is called.' },
  question: { outcome: 'answered', text: 'Yes: a bucket is made full, so the first sixty calls after a restart go through. The test “starts full” holds it to that.' },
};

/** The run, followed by what happens to the pull request it opened. One that opened none is given back as it is. */
export function withReview(run: readonly FactoryEvent[], stepMs = 1_500): FactoryEvent[] {
  const root = run.find((e) => e.type === 'goal-received');
  const opened = run.find((e) => e.type === 'pr-opened');
  if (root?.type !== 'goal-received' || opened === undefined) return [...run];
  let at = run.at(-1)!.at;
  const tick = (): number => (at += stepMs);
  const about = { goalId: root.goalId, url: opened.url };
  const [record] = projectPullRequests([{ jobId: root.goalId, event: opened }]);

  const waiting: FactoryEvent = { type: 'pr-standing-changed', at: tick(), ...about, standing: 'settling', reason: 'Not every check has finished.', headSha: HEAD };
  const { standing, reason, revise } = decide(record!, reviewed(at), { followed: true, leftUsd: 10, jobs: new Map(), now: at });
  const found: FactoryEvent = { type: 'pr-standing-changed', at: tick(), ...about, standing, reason, headSha: HEAD };
  const queuedAt = tick();
  const revision = revisionOf(record!, revise, root.goal, tick());
  at = revision.at(-1)!.at;
  return [
    ...run,
    waiting,
    found,
    { type: 'pr-revision-queued', at: queuedAt, ...about, jobId: revision[0]!.goalId, round: 1, items: revise.map((item) => item.id), headSha: HEAD },
    ...revision,
    { type: 'pr-standing-changed', at: tick(), ...about, standing: 'settling', reason: 'The checks have only just finished, and more may follow.', headSha: REVISED_HEAD },
    { type: 'pr-standing-changed', at: tick(), ...about, standing: 'ready', reason: 'Its checks pass, nothing is unanswered, and it merges cleanly.', headSha: REVISED_HEAD },
  ];
}

/** The pull request once a check has failed on it and a reviewer has been through it. */
function reviewed(now: number): PullRequestSnapshot {
  const then = now - 30 * MINUTE;
  const check = { startedAt: then, finishedAt: then, onBase: null };
  const comment = { on: 'line' as const, by: 'mara', path: 'src/ingress/rate-limit.ts', at: then };
  return {
    state: 'open',
    draft: false,
    base: 'main',
    headSha: HEAD,
    mergeable: true,
    checks: [
      { ...check, key: 'typecheck', name: 'typecheck', state: 'passed', output: '' },
      { ...check, key: 'test', name: 'test', state: 'failed', output: FAILED_TEST },
    ],
    feedback: [
      { ...comment, id: 'comment-9001', githubId: 9001, line: 12, text: '`take` says nothing about what it takes. Could this be `takeToken`?' },
      { ...comment, id: 'comment-9002', githubId: 9002, line: 3, text: 'Does a key start with a full bucket after a restart?\n\nI could not find a test that says so.' },
    ],
    directions: [],
    ending: null,
  };
}

const FAILED_TEST = `FAIL tests/ingress/rate-limit.test.ts > refuses the 61st call in a minute
AssertionError: expected 200 to be 429

 ❯ tests/ingress/rate-limit.test.ts:18:34
     16|   for (let i = 0; i < 60; i++) expect((await call()).status).toBe(200);
     17|
     18|   expect((await call()).status).toBe(429);
       |                                  ^

Tests  1 failed | 41 passed (42)
Error: Process completed with exit code 1.`;

/** The revision's own job, which answers everything it was given. */
function revisionOf(record: PullRequestRecord, items: ReviewItem[], { title, spec, scope, budget }: Goal, startAt: number): FactoryEvent[] {
  const origin: CommissionInput = { id: record.pullRequest.openedBy, title, spec, scope, budget };
  const commission = revisionCommission({ record, snapshot: { base: 'main', headSha: HEAD }, items, origin, held: { criteria: [], unmet: [] }, leftUsd: 10 });
  const { id, title: named, spec: given } = commission;
  const rootGoal: Goal = { id, type: 'revise-pr', parentId: null, title: named, spec: given, intent: 'production', scope, budget: commission.budget, memories: [] };
  const run = sampleRun({ jobId: id, title: named, startAt, modules: ['Deal with the review and the failed check'], rootGoal });
  const at = run.at(-1)!.at;
  const { url, branch } = record.pullRequest;
  return [
    ...run.slice(0, -1),
    { type: 'branch-pushed', at, goalId: id, treeId: id, branch, remote: 'origin' },
    ...items.map((item): FactoryEvent => {
      const { outcome, text } = ANSWERS[item.kind === 'check' ? 'check' : item.id === 'comment-9001' ? 'naming' : 'question']!;
      return { type: 'review-item-answered', at, goalId: id, url, item: item.id, outcome, text, ...(outcome === 'done' ? { sha: REVISED_HEAD } : {}) };
    }),
    run.at(-1)!,
  ];
}
