/** Where a pull request stands, and what a revision of it is given (ADR-066). */

import { describe, expect, it } from 'vitest';

import { CHECKS_APPEAR_MS, CHECKS_FOLLOW_MS, decide, MERGEABLE_MS, OTHER_CHECKS_MS, QUIET_MS } from '../../src/pull-requests/decide.js';
import { checkItemId } from '../../src/pull-requests/outstanding.js';
import { Overtaken } from '../../src/pull-requests/overtaken.js';
import { MAX_REVISIONS, MIN_REVISION_USD } from '../../src/pull-requests/revision-limits.js';
import type { PrDecision } from '../../src/pull-requests/types.js';
import { answered, check, comment, directed, ended, HOUR, MINUTE, NOW, recordOf, revised, snapshot, stood, terms } from './fixtures.js';

const TEST = checkItemId('test');
const redTest = check('test', 'failed');
const OLD_HEAD = 'b'.repeat(40);
const ids = (d: PrDecision): string[] => d.revise.map((i) => i.id);
const standing = (d: PrDecision) => [d.standing, d.lookAgainAt] as const;

describe('a pull request with nothing outstanding', () => {
  it('is ready when its checks pass and it merges cleanly', () => {
    expect(decide(recordOf(), snapshot(), terms())).toEqual({
      standing: 'ready',
      reason: 'Its checks pass, nothing is unanswered, and it merges cleanly.',
      revise: [],
      lookAgainAt: null,
    });
  });

  it('is not ready while a check runs, has only just finished, or the merge is not worked out', () => {
    expect(standing(decide(recordOf(), snapshot({ checks: [check('lint', 'passed'), check('test', 'running')] }), terms()))).toEqual(['settling', null]);
    const finishedAt = NOW - 1_000;
    const justDone = snapshot({ checks: [check('test', 'passed'), check('lint', 'passed', { finishedAt })] });
    expect(standing(decide(recordOf(), justDone, terms()))).toEqual(['settling', finishedAt + CHECKS_FOLLOW_MS]);
    expect(standing(decide(recordOf(), justDone, terms({ now: finishedAt + CHECKS_FOLLOW_MS })))).toEqual(['ready', null]);
    expect(standing(decide(recordOf(), snapshot({ mergeable: null }), terms()))).toEqual(['settling', NOW + MERGEABLE_MS]);
  });

  it('is ready with no checks at all, once a new commit has had time to get some', () => {
    const bare = snapshot({ checks: [] });
    expect(standing(decide(recordOf(), bare, terms()))).toEqual(['settling', NOW + CHECKS_APPEAR_MS]);
    expect(standing(decide(recordOf(stood('ready', NOW - HOUR, OLD_HEAD)), bare, terms()))).toEqual(['settling', NOW + CHECKS_APPEAR_MS]);
    const seen = recordOf(stood('settling', NOW - MINUTE));
    expect(standing(decide(seen, bare, terms()))).toEqual(['settling', NOW - MINUTE + CHECKS_APPEAR_MS]);
    const later = decide(seen, bare, terms({ now: NOW - MINUTE + CHECKS_APPEAR_MS }));
    expect(later).toMatchObject({ standing: 'ready', reason: 'It has no checks, nothing is unanswered, and it merges cleanly.' });
    expect(decide(recordOf(stood('ready', NOW - 1)), bare, terms()).standing).toBe('ready');
  });

  it('is ready when all that fails here fails on the base too, and says so', () => {
    const decision = decide(recordOf(), snapshot({ checks: [redTest, check('lint', 'passed')], failingOnBase: ['test', 'other'] }), terms());
    expect(decision).toMatchObject({ standing: 'ready', reason: 'Nothing is unanswered and it merges cleanly, but “test” fails both here and on main.', revise: [] });
  });

  describe('but a check that finished without an answer', () => {
    const silent = check('deploy', 'unanswered');

    it('is stuck, once the other checks are done, until somebody sees to the check', () => {
      const decision = decide(recordOf(), snapshot({ checks: [silent, check('test', 'passed')] }), terms());
      expect(decision).toEqual({ standing: 'stuck', reason: '“deploy” finished without an answer. Somebody has to run it again or let it go on.', revise: [], lookAgainAt: null });
      expect(decide(recordOf(), snapshot({ checks: [silent, check('e2e', 'unanswered')] }), terms()).reason).toBe(
        '“deploy” and “e2e” finished without an answer. Somebody has to run them again or let them go on.',
      );
      expect(decide(recordOf(), snapshot({ checks: [silent, check('test', 'running')] }), terms()).standing).toBe('settling');
      const finishedAt = NOW - 1;
      expect(standing(decide(recordOf(), snapshot({ checks: [check('deploy', 'unanswered', { finishedAt })] }), terms()))).toEqual(['settling', finishedAt + CHECKS_FOLLOW_MS]);
    });

    it('starts no revision, and holds none back', () => {
      expect(ids(decide(recordOf(), snapshot({ checks: [silent, redTest], feedback: [comment(1)] }), terms()))).toEqual(['comment-1', TEST]);
      expect(ids(decide(recordOf(), snapshot({ checks: [silent, check('test', 'failed', { finishedAt: NOW })] }), terms()))).toEqual([TEST]);
    });

    it('is ready when the check does not pass on the base either', () => {
      for (const base of [{ unansweredOnBase: ['deploy'] }, { failingOnBase: ['deploy'] }]) {
        expect(decide(recordOf(), snapshot({ checks: [silent], ...base }), terms())).toMatchObject({
          standing: 'ready',
          reason: 'Nothing is unanswered and it merges cleanly, but “deploy” has passed neither here nor on main.',
        });
      }
      // What fails here is this pull request's to fix, unless it fails there too.
      expect(ids(decide(recordOf(), snapshot({ checks: [redTest], unansweredOnBase: ['test'] }), terms()))).toEqual([TEST]);
    });
  });

  it('is ready when the last revision failed and people have since settled what it was given', () => {
    expect(decide(recordOf(revised(1, ['comment-1'])), snapshot(), terms(ended('failed'))).standing).toBe('ready');
  });
});

describe('what a revision is given', () => {
  it('is everything outstanding at once, and nothing that was answered', () => {
    const open = snapshot({ feedback: [comment(1), comment(2)], checks: [redTest, check('lint', 'failed')], failingOnBase: ['lint'], mergeable: false });
    const decision = decide(recordOf(revised(1, ['comment-1'], { headSha: OLD_HEAD }), answered(1, 'comment-1')), open, terms(ended('done')));
    expect(decision).toMatchObject({
      standing: 'revising',
      reason: 'A revision is to deal with a comment, the failing check “test”, and a conflict with main.',
      lookAgainAt: null,
    });
    expect(ids(decision)).toEqual(['conflict', 'comment-2', TEST]);
  });

  it('waits until a reviewer has been quiet for a while', () => {
    const last = NOW - MINUTE;
    const writing = snapshot({ feedback: [comment(1), comment(2, { at: last })], checks: [redTest], mergeable: false });
    expect(standing(decide(recordOf(), writing, terms()))).toEqual(['settling', last + QUIET_MS]);
    expect(ids(decide(recordOf(), writing, terms({ now: last + QUIET_MS })))).toHaveLength(4);
  });

  it('does not make words or a conflict wait for checks, and takes the failures there are', () => {
    const checks = [check('build', 'running'), check('test', 'failed', { finishedAt: NOW - 1 })];
    expect(ids(decide(recordOf(), snapshot({ feedback: [comment(1)], checks }), terms()))).toEqual(['comment-1', TEST]);
    expect(ids(decide(recordOf(), snapshot({ checks, mergeable: false }), terms()))).toEqual(['conflict', TEST]);
    expect(ids(decide(recordOf(), snapshot({ feedback: [comment(1)], mergeable: null }), terms()))).toEqual(['comment-1']);
  });

  it('is a failed check once the others are done, or have run on for too long', () => {
    const firstAt = NOW - 5 * MINUTE;
    const checks = [check('test', 'failed', { finishedAt: firstAt }), check('lint', 'failed', { finishedAt: NOW }), check('build', 'running')];
    const waiting = decide(recordOf(), snapshot({ checks }), terms());
    expect(standing(waiting)).toEqual(['settling', firstAt + OTHER_CHECKS_MS]);
    expect(waiting.reason).toBe('Other checks have not finished yet, beside the failing checks “test” and “lint”.');
    expect(ids(decide(recordOf(), snapshot({ checks }), terms({ now: firstAt + OTHER_CHECKS_MS })))).toEqual([TEST, checkItemId('lint')]);
    expect(ids(decide(recordOf(), snapshot({ checks: checks.slice(0, 2) }), terms()))).toHaveLength(2);
  });

  it('is one item for checks that share a name', () => {
    const [item, ...rest] = decide(recordOf(), snapshot({ checks: [check('test', 'failed', { output: 'on linux' }), check('test', 'failed', { output: 'on mac' })] }), terms()).revise;
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ id: TEST, kind: 'check', name: 'test', text: expect.stringMatching(/> on linux\n> on mac/) });
  });
});

describe('a revision already made', () => {
  const asked = snapshot({ feedback: [comment(1)] });
  const once = recordOf(revised(1, ['comment-1']));

  it.each(['queued', 'running', 'parked'] as const)('is never joined by a second while it is %s', (state) => {
    const decision = decide(once, snapshot({ feedback: [comment(1), comment(2)], checks: [redTest] }), terms(ended(state)));
    expect(decision).toMatchObject({ standing: 'revising', revise: [], lookAgainAt: null });
  });

  it('that failed leaves it stuck, with what went wrong, on whatever commit', () => {
    const decision = decide(once, { ...asked, headSha: OLD_HEAD }, terms(ended('failed', 'The tests never passed.\u202e\nSee the log.')));
    expect(decision).toEqual({ standing: 'stuck', reason: 'The last revision did not finish: The tests never passed. See the log.', revise: [], lookAgainAt: null });
    expect(decide(once, asked, terms(ended('cancelled'))).reason).toBe('The last revision was withdrawn before it began.');
  });

  it('shows no credential in what went wrong', () => {
    const { reason } = decide(once, asked, terms(ended('failed', 'push failed for ghp_9fK2mQ7\u200bxLp4RtV8wZ3nB6cY1')));
    expect(reason).toBe('The last revision did not finish: push failed for [GitHub token withheld]');
  });

  it('that finished without an answer to a comment leaves it stuck', () => {
    const decision = decide(once, asked, terms(ended('done')));
    expect(decision).toMatchObject({ standing: 'stuck', reason: 'The last revision ended without an answer to a comment.' });
  });

  it.each(['failed', 'done'] as const)('that %s and fell short is followed by another when somebody says more, or says to go on', (state) => {
    const more = decide(once, snapshot({ feedback: [comment(1), comment(2)] }), terms(ended(state)));
    expect(ids(more)).toEqual(['comment-2', 'comment-1']);
    const resumed = { action: 'resume' as const, by: 'ada', at: NOW - 1, githubId: 5 };
    expect(ids(decide(once, { ...asked, directions: [resumed] }, terms(ended(state))))).toEqual(['comment-1']);
    expect(ids(decide(recordOf(revised(1, ['comment-1']), directed('resume', NOW - 1)), asked, terms(ended(state))))).toEqual(['comment-1']);
  });

  it('that somebody pushed ahead of does not count as a try, so what it was given is given again from their commit', () => {
    const overtaken = terms(ended('failed', new Overtaken('tree/limiter').message));
    const failing = recordOf(revised(1, [TEST, 'comment-1']));
    expect(ids(decide(failing, snapshot({ feedback: [comment(1)], checks: [redTest], headSha: OLD_HEAD }), overtaken))).toEqual(['comment-1', TEST]);
    expect(ids(decide(failing, snapshot({ checks: [redTest] }), overtaken))).toEqual([TEST]);
    const often = recordOf(...Array.from({ length: MAX_REVISIONS }, (_, i) => revised(i + 1, ['comment-1'])));
    expect(decide(often, asked, overtaken).standing).toBe('stuck');
  });

  it('is not repeated for the same check or conflict on the same commit, and is on a new one', () => {
    const declined = [revised(1, [TEST, 'conflict']), answered(1, TEST, { outcome: 'declined' }), answered(1, 'conflict', { outcome: 'declined' })];
    const broken = snapshot({ checks: [redTest], mergeable: false });
    expect(decide(recordOf(...declined), broken, terms(ended('done')))).toMatchObject({
      standing: 'stuck',
      reason: 'A revision has already worked on the failing check “test” and a conflict with main at this commit, and the same again would change nothing.',
    });
    expect(ids(decide(recordOf(...declined), { ...broken, headSha: OLD_HEAD }, terms(ended('done'))))).toEqual(['conflict', TEST]);
    const another = { ...broken, checks: [redTest, check('lint', 'failed')] };
    expect(ids(decide(recordOf(...declined), another, terms(ended('done'))))).toEqual([checkItemId('lint'), 'conflict', TEST]);
  });
});

describe('the limits of one commission', () => {
  /** A revision for each list of items, each on a commit of its own, all answered. */
  const rounds = (...items: string[][]) =>
    items.flatMap((given, i) => [revised(i + 1, given, { headSha: `${i}`.repeat(40) }), ...given.map((item) => answered(i + 1, item))]);
  const red = snapshot({ checks: [redTest] });
  const done = terms(ended('done'));

  it('stop the third revision in a row that nobody prompted from having a fourth', () => {
    expect(decide(recordOf(...rounds([TEST], [TEST])), red, done).standing).toBe('revising');
    const three = recordOf(...rounds([TEST], [TEST], [TEST]));
    expect(decide(three, red, done)).toMatchObject({
      standing: 'stuck',
      reason: 'The last 3 revisions still left the failing check “test”, and no reviewer has said anything new since.',
    });
    expect(ids(decide(three, { ...red, feedback: [comment(9)] }, done))).toEqual(['comment-9', TEST]);
  });

  it('count from the last time somebody said something new', () => {
    expect(decide(recordOf(...rounds([TEST], [TEST], ['comment-1', TEST], [TEST], [TEST])), red, done).standing).toBe('revising');
    expect(decide(recordOf(...rounds([TEST], ['comment-1'], [TEST], [TEST], [TEST])), red, done).standing).toBe('stuck');
  });

  it('allow ten in all, whatever is said, until somebody says to go on', () => {
    const prompted = Array.from({ length: MAX_REVISIONS }, (_, i) => [`comment-${i}`]);
    const more = snapshot({ feedback: [comment(99)] });
    expect(decide(recordOf(...rounds(...prompted.slice(1))), more, done).standing).toBe('revising');
    const spent = rounds(...prompted);
    expect(decide(recordOf(...spent), more, done)).toMatchObject({
      standing: 'stuck',
      reason: 'The factory has made 10 revisions here without being told to go on, which is as many as it may.',
    });
    expect(ids(decide(recordOf(...spent, directed('resume', NOW - 1)), more, done))).toEqual(['comment-99']);
  });

  it('start again with a resume, and only the revisions after it count', () => {
    const three = [...rounds([TEST], [TEST], [TEST]), directed('resume', NOW - 30 * MINUTE)];
    expect(decide(recordOf(...three), red, done).standing).toBe('revising');
    const after = [4, 5, 6].map((round) => revised(round, [TEST], { at: NOW - 30 * MINUTE + round, headSha: `${round}`.repeat(40) }));
    expect(decide(recordOf(...three, ...after.slice(1)), red, done).standing).toBe('revising');
    expect(decide(recordOf(...three, ...after), red, done).standing).toBe('stuck');
  });

  it('need enough money for a revision to be worth starting', () => {
    expect(decide(recordOf(), red, terms({ leftUsd: MIN_REVISION_USD })).standing).toBe('revising');
    expect(decide(recordOf(), red, terms({ leftUsd: 0.12 }))).toMatchObject({
      standing: 'stuck',
      reason: 'Only $0.12 is left of what may be spent on this pull request, too little to deal with the failing check “test”.',
    });
    expect(decide(recordOf(), red, terms({ leftUsd: -3 })).reason).toContain('$0.00');
    expect(decide(recordOf(), snapshot(), terms({ leftUsd: 0 })).standing).toBe('ready');
  });
});

describe('the off switch', () => {
  const asked = snapshot({ feedback: [comment(1)] });
  const said = (action: 'stop' | 'resume', at: number) => ({ action, by: 'grace', at, githubId: 1 });

  it('is whatever a person said last, on the pull request or in the console', () => {
    const stopped = decide(recordOf(), { ...asked, directions: [said('resume', NOW - 9), said('stop', NOW - 8)] }, terms());
    expect(stopped).toEqual({ standing: 'stopped', reason: 'grace told the factory to leave this pull request alone.', revise: [], lookAgainAt: null });
    expect(decide(recordOf(directed('stop', NOW - 5)), { ...asked, directions: [said('resume', NOW - 6)] }, terms()).standing).toBe('stopped');
    expect(decide(recordOf(directed('stop', NOW - 5)), { ...asked, directions: [said('resume', NOW - 4)] }, terms()).standing).toBe('revising');
    expect(decide(recordOf(directed('resume', NOW - 5)), { ...asked, directions: [said('stop', NOW - 6)] }, terms()).standing).toBe('revising');
    expect(decide(recordOf(directed('resume', NOW - 5)), { ...asked, directions: [said('stop', NOW - 5)] }, terms()).standing).toBe('stopped');
  });

  it('comes before a revision under way, and a repo that is not followed before a resume', () => {
    expect(decide(recordOf(directed('stop', NOW)), asked, terms(ended('running'))).standing).toBe('stopped');
    expect(decide(recordOf(directed('resume', NOW)), asked, terms({ followed: false }))).toMatchObject({ standing: 'stopped', revise: [] });
  });

  it('is off for one that is over', () => {
    expect(decide(recordOf(), { ...asked, state: 'merged' }, terms())).toMatchObject({ standing: 'stopped', revise: [] });
  });
});

describe('what the reason says', () => {
  it('is one line, however a check is named', () => {
    const names = ['a\nb\u200b', 'x'.repeat(500), 'c', 'd', 'e'];
    const { reason } = decide(recordOf(), snapshot({ checks: names.map((n) => check(n, 'failed')) }), terms());
    expect(reason).toBe(`A revision is to deal with the failing checks “a b”, “${'x'.repeat(79)}…”, “c”, and 2 more.`);
  });
});
