/** How a pull request ended, as ground truth for whoever judged the work (ADR-066, ADR-024). */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { parseFactoryEvent } from '../../src/contract/event-parser.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import { buildGoldenPair } from '../../src/eval/golden/curate.js';
import { expectedPass } from '../../src/eval/golden/golden-set.js';
import { goldenCandidates, labeledGoldenCandidates } from '../../src/eventlog/projections.js';
import { conclude } from '../../src/pull-requests/conclusion.js';
import { projectPullRequests, type LoggedEvent } from '../../src/pull-requests/record.js';
import { REVERT_WINDOW_MS, revertsIn, takesBack, type LandedCommit } from '../../src/pull-requests/reverts.js';
import type { PullRequestSnapshot } from '../../src/pull-requests/types.js';
import { answered, concluded, DAY, HOUR, MERGE, NOW, opened, ORIGIN, pushed, recordOf, revised, snapshot, stood, URL } from './fixtures.js';

const REVERT = 'd'.repeat(40);
const over = (state: 'merged' | 'closed', lastWord: string | null, at = NOW - HOUR): PullRequestSnapshot =>
  snapshot({ state, ending: { by: 'ada', at, mergeSha: state === 'merged' ? MERGE : null, lastWord } });
const commit = (message: string, sha = REVERT): LandedCommit => ({ sha, message, by: 'grace' });

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');
const received = (id: string, parentId: string | null): FactoryEvent => ({
  type: 'goal-received',
  at: 1,
  goalId: id,
  goal: { id, type: 'implement', parentId, title: id, spec: {}, intent: 'production', scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [] },
});
const judged = (goalId: string): FactoryEvent => ({
  type: 'golden-candidate',
  at: 2,
  goalId,
  judgeType: 'critique-code',
  artifactDigest: sha1('the work'),
  rubricDigest: sha1('the bar'),
  verdictPass: true,
  tier: 'mid',
});

describe('merging and then reverting a pull request', () => {
  it('labels every verdict in its trees, first accepted and then rejected, with the reason', () => {
    const revision = `${ORIGIN}-revision-1`;
    const log: LoggedEvent[] = [
      ...[received(ORIGIN, null), received('module', ORIGIN), received('leaf', 'module'), judged(ORIGIN), judged('leaf')].map((event) => ({ jobId: ORIGIN, event })),
      opened(),
      revised(1, ['comment-1']),
      ...[received(revision, null), received('fix', revision), judged('fix')].map((event) => ({ jobId: revision, event })),
      pushed(1),
      ...[received('elsewhere', null), judged('elsewhere')].map((event) => ({ jobId: 'elsewhere', event })),
    ];
    const events = () => log.map((l) => l.event);
    const labels = () => goldenCandidates(events())['critique-code']!.map((c) => [c.goalId, c.label?.outcome, c.label?.source, c.label?.note]);
    const record = () => projectPullRequests(log)[0]!;
    const add = (added: FactoryEvent[]) => {
      for (const event of added) expect(parseFactoryEvent(JSON.parse(JSON.stringify(event)))).toEqual(event);
      log.push(...added.map((event) => ({ jobId: null, event })));
    };

    add(conclude(record(), over('merged', 'Nice, thank you.'), NOW));
    const merged = ['merged', 'github:pull-request', 'Nice, thank you.'];
    expect(labels()).toEqual([[ORIGIN, ...merged], ['leaf', ...merged], ['fix', ...merged], ['elsewhere', undefined, undefined, undefined]]);

    const landed = commit(`Revert "Limit requests per key (#12)"\n\nThis reverts commit ${MERGE}.\n\nIt locked out every\u202e customer on one key.`);
    const [found] = revertsIn([landed], [record()], 'acme/widgets', NOW + DAY);
    add(conclude(found!.record, found!.revert, NOW + DAY));
    const rejected = ['rejected', 'github:pull-request', 'It locked out every customer on one key.'];
    expect(labels()).toEqual([[ORIGIN, ...rejected], ['leaf', ...rejected], ['fix', ...rejected], ['elsewhere', undefined, undefined, undefined]]);
    expect(record().conclusion).toEqual({ is: 'reverted', at: NOW + DAY, by: 'grace', sha: REVERT, reason: rejected[2] });

    const candidate = labeledGoldenCandidates(events())['critique-code']![1]!;
    const pair = buildGoldenPair({ candidate, goalType: 'implement', artifact: { kind: 'text', text: 'the work' }, rubric: 'the bar', sha: MERGE });
    expect(pair).toMatchObject({ label: 'rejected', labelSource: 'github:pull-request', note: rejected[2] });
    expect(expectedPass(pair.label)).toBe(false);

    // GitHub still calls it merged, and the revert is still in the history.
    expect(conclude(record(), over('merged', 'Nice, thank you.'), NOW + 2 * DAY)).toEqual([]);
    expect(revertsIn([landed], [record()], 'acme/widgets', NOW + 2 * DAY)).toEqual([]);
  });
});

describe('conclude', () => {
  const labels = (events: FactoryEvent[]) => events.flatMap((e) => (e.type === 'golden-label' ? [[e.goalId, e.outcome]] : []));

  it('labels the opener and the revisions that pushed to the branch, and no others', () => {
    const record = recordOf(revised(1, ['a']), pushed(1), revised(2, ['b']), answered(2, 'b', { outcome: 'answered' }), revised(3, ['c']), answered(3, 'c'), revised(4, ['d']), pushed(4));
    const events = conclude(record, over('closed', null), NOW);
    expect(events[0]).toEqual({ type: 'pr-concluded', at: NOW - HOUR, goalId: ORIGIN, url: URL, conclusion: 'closed', by: 'ada' });
    expect(labels(events)).toEqual([[ORIGIN, 'rejected'], [`${ORIGIN}-revision-1`, 'rejected'], [`${ORIGIN}-revision-4`, 'rejected']]);
    expect(events.slice(1).every((e) => e.type === 'golden-label' && e.note === undefined && e.at === NOW)).toBe(true);
  });

  it('says nothing of one that is open, or whose ending is known', () => {
    expect(conclude(recordOf(), snapshot(), NOW)).toEqual([]);
    expect(conclude(recordOf(concluded('merged')), over('merged', null), NOW)).toEqual([]);
    expect(conclude(recordOf(concluded('closed')), over('closed', null), NOW)).toEqual([]);
    const revert = { sha: REVERT, by: null, reason: null };
    expect(conclude(recordOf(), revert, NOW)).toEqual([]);
    expect(conclude(recordOf(concluded('merged'), concluded('reverted')), revert, NOW)).toEqual([]);
  });

  it('ends right for one that was closed, reopened, and ended again', () => {
    const merged = conclude(recordOf(concluded('closed')), over('merged', 'Fine now.'), NOW);
    expect(merged[0]).toMatchObject({ conclusion: 'merged', sha: MERGE, reason: 'Fine now.' });
    expect(labels(merged)).toEqual([[ORIGIN, 'merged']]);
    expect(labels(conclude(recordOf(concluded('closed'), stood('ready', NOW - HOUR)), over('closed', 'Never mind.'), NOW))).toEqual([[ORIGIN, 'rejected']]);
  });

  it('keeps the last word short, plain, and free of credentials', () => {
    const [event] = conclude(recordOf(), over('closed', `No\u200b.\u0007\r\n\r\nUse ghp_9fK2mQ7\u200bxLp4RtV8wZ3nB6cY1.\n${'why '.repeat(400)}`), NOW);
    const { reason } = event as Extract<FactoryEvent, { type: 'pr-concluded' }>;
    expect(reason).toMatch(/^No\. Use \[GitHub token withheld\]\. (why )+wh…$/);
    expect(reason!.length).toBeLessThanOrEqual(500);
  });

  it('does not date an ending after the moment it was noticed', () => {
    expect(conclude(recordOf(), over('merged', null, NOW + HOUR), NOW)[0]).toMatchObject({ at: NOW });
  });
});

describe('revertsIn', () => {
  const merged = recordOf(concluded('merged', { sha: MERGE, at: NOW - 13 * DAY }));
  const found = (message: string, now = NOW) => revertsIn([commit('An unrelated change'), commit(message)], [merged], 'acme/gizmos', now);

  it.each([
    ['the commit', `Revert "Limit"\n\nThis reverts commit ${MERGE}.`],
    ['a merge commit', `Revert "Merge pull request #12"\n\nThis reverts commit ${MERGE}, reversing\nchanges made to ${'e'.repeat(40)}.`],
    ['the start of its sha', `Revert "Limit"\n\nThis reverts commit ${MERGE.slice(0, 9)}.`],
    ['the pull request', 'Revert "Limit" (#13)\n\nReverts Acme/Widgets#12'],
    ['the pull request, by the name its repo has now', 'Revert "Limit" (#13)\n\nReverts acme/Gizmos#12'],
    ['the pull request by number', 'Revert "Limit" (#13)\n\nReverts #12'],
  ])('knows a revert by %s, and that nobody gave a reason', (_label, message) => {
    expect(found(message)).toEqual([{ record: merged, revert: { sha: REVERT, by: 'grace', reason: null } }]);
  });

  it.each([
    ['another commit', `This reverts commit ${'e'.repeat(40)}.`],
    ['another number', 'Reverts #123'],
    ['another repo', 'Reverts acme/gadgets#12'],
    ['a mention', `See the note that says: This reverts commit ${MERGE}.`],
  ])('is not taken in by %s', (_label, message) => {
    expect(found(message)).toEqual([]);
  });

  it('gives every commit that claims to be one, since the first may not be', () => {
    const claims = [commit('Reverts #12', 'e'.repeat(40)), commit(`This reverts commit ${MERGE}.\n\nIt was slow.`)];
    expect(revertsIn(claims, [merged], 'acme/widgets', NOW).map(({ revert }) => [revert.sha, revert.reason])).toEqual([['e'.repeat(40), null], [REVERT, 'It was slow.']]);
  });

  it('is borne out by a commit that touches something the pull request changed', () => {
    expect(takesBack(['docs/a.md', 'src/limit.ts'], ['src/limit.ts'])).toBe(true);
    expect(takesBack(['src/limits.ts'], ['src/limit.ts'])).toBe(false);
    expect(takesBack([], ['src/limit.ts'])).toBe(false);
  });

  it('looks back a fixed time, and only at what stands merged', () => {
    const message = `This reverts commit ${MERGE}.`;
    expect(found(message, NOW - 13 * DAY + REVERT_WINDOW_MS)).toHaveLength(1);
    expect(found(message, NOW - 13 * DAY + REVERT_WINDOW_MS + 1)).toEqual([]);
    expect(revertsIn([commit(message)], [recordOf(), recordOf(concluded('closed'))], 'acme/widgets', NOW)).toEqual([]);
  });
});
