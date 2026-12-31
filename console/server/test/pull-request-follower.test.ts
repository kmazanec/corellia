/**
 * When the control plane looks at which pull requests: over the webhook endpoint,
 * the poll, and what earlier looks asked for. And what the default branch says of
 * those that were merged.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appendEvent } from '../src/factory.js';
import { DB_URL, MINUTE } from './console-harness.js';
import type { FakePull } from './fake-pull-requests.js';
import { openPullRequests, REPO, type PullRequestHarness } from './opened-pull-request.js';

describe.skipIf(!DB_URL)('following pull requests', () => {
  let h: PullRequestHarness;
  let pull: FakePull;
  let other: FakePull;

  beforeEach(async () => {
    h = await openPullRequests('prfollow');
    pull = await h.opened('job-1', 7);
    other = await h.opened('job-2', 8);
    for (const p of [pull, other]) p.check('test', 'success');
    h.console.advance(10 * MINUTE);
    h.console.github.calls.length = 0;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.console.close();
  });

  const looks = (number: number) => h.console.github.calls.filter((path) => path.endsWith(`/pulls/${number}`)).length;
  const lookedAt = () => [...new Set(h.console.github.calls.flatMap((path) => /\/pulls\/(\d+)$/.exec(path)?.[1] ?? []))].map(Number).sort();
  const standings = async () => (await h.log('pr-standing-changed')).map((r) => [r.jobId, r.event.standing]);
  const conclusions = async () => (await h.log('pr-concluded')).map((r) => [r.jobId, r.event.conclusion]);
  const push = () => h.deliver('push', { ref: 'refs/heads/main' });

  const about = {
    pull_request: { action: 'synchronize', pull_request: { number: 7 } },
    pull_request_review: { action: 'submitted', pull_request: { number: 7 } },
    pull_request_review_comment: { action: 'created', pull_request: { number: 7 } },
    issue_comment: { action: 'created', issue: { number: 7, pull_request: { url: 'https://api.github.com/x' } } },
    check_suite: { action: 'completed', check_suite: { head_branch: 'corellia/job-1' } },
    status: { state: 'failure', branches: [{ name: 'main' }, { name: 'corellia/job-1' }] },
  };

  describe('a webhook', () => {
    it.each(Object.entries(about))('about %s leads to the pull request it is about, and to no other', async (event, payload) => {
      await h.deliver(event, payload);
      expect(lookedAt()).toEqual([7]);
      expect(await standings()).toEqual([['job-1', 'ready']]);
    });

    it('about anything else leads to none', async () => {
      await h.deliver('issue_comment', { action: 'created', issue: { number: 7 } });
      await h.deliver('issues', { action: 'opened', issue: { number: 7, pull_request: {} } });
      await h.deliver('pull_request', { pull_request: { number: 99 } });
      await h.deliver('pull_request', { pull_request: 'corellia/job-1' });
      await h.deliver('pull_request', about.pull_request && { ...about.pull_request, repository: { full_name: 'acme/other' } });
      await h.deliver('status', { branches: [null, 'corellia/job-1', { name: 'main' }] });
      await h.deliver('check_suite', { action: 'requested', check_suite: { head_branch: 'corellia/job-1' } });
      expect(lookedAt()).toEqual([]);
    });

    it('is believed about nothing but where to look', async () => {
      await h.deliver('pull_request', { action: 'closed', pull_request: { number: 7, state: 'closed', merged: true, merged_by: { login: 'stranger' } } });
      expect([await standings(), await conclusions()]).toEqual([[['job-1', 'ready']], []]);
    });

    it('that is repeated, or comes with others, does everything once', async () => {
      pull.review('ana', 'CHANGES_REQUESTED', 'Rename this');
      h.console.advance(5 * MINUTE);
      const deliveries = [...Object.entries(about), ...Object.entries(about)];
      await Promise.all(deliveries.map(([event, payload]) => h.deliver(event, payload)));
      expect(await h.revisions()).toHaveLength(1);
    });

    it('takes up a pull request that was closed and is open again where it was', async () => {
      pull.review('ana', 'CHANGES_REQUESTED', 'Rename this');
      h.console.advance(5 * MINUTE);
      await h.deliver('pull_request', about.pull_request);
      pull.close('ana');
      await h.deliver('pull_request', about.pull_request);
      pull.reopen();
      await h.deliver('pull_request', about.pull_request);
      expect((await h.revisions()).map((j) => j.state)).toEqual(['cancelled', 'queued']);
    });

    it('finds a pull request that was closed and is open again', async () => {
      await h.deliver('pull_request', about.pull_request);
      pull.close('ana');
      await h.deliver('pull_request', about.pull_request);
      pull.reopen();
      await h.deliver('pull_request', about.pull_request);
      expect(await conclusions()).toEqual([['job-1', 'closed']]);
      expect(await standings()).toEqual([
        ['job-1', 'ready'],
        ['job-1', 'ready'],
      ]);
    });

    it('is taken while a look is being made, and what happened meanwhile is seen', async () => {
      h.console.github.onAnswer = async (path) => {
        if (!path.endsWith('/check-runs')) return;
        h.console.github.onAnswer = null;
        pull.say('ana', '/corellia stop');
        await h.console.deliver('issue_comment', { ...about.issue_comment, repository: { full_name: REPO } });
      };
      await h.deliver('pull_request', about.pull_request);
      expect(await standings()).toEqual([
        ['job-1', 'ready'],
        ['job-1', 'stopped'],
      ]);
    });
  });

  it('looks again when an earlier look said to, and not before', async () => {
    pull.review('ana', 'CHANGES_REQUESTED', 'Rename this');
    await h.poll();
    h.console.github.calls.length = 0;
    await h.lookAtDue();
    expect([lookedAt(), await h.revisions()]).toEqual([[], []]);
    h.console.advance(3 * MINUTE);
    await h.lookAtDue();
    expect(lookedAt()).toEqual([7]);
    expect(await h.revisions()).toHaveLength(1);
  });

  it('looks soon at a pull request nothing has pointed at yet, also after a restart', async () => {
    await h.lookAtDue();
    expect(await standings()).toHaveLength(2);
    h.console.github.calls.length = 0;
    await h.lookAtDue(h.another());
    expect(lookedAt()).toEqual([7, 8]);
  });

  it('holds nobody up for one that much happens on, or that takes long to look at', async () => {
    const [MOST, HANGS] = [40, 9];
    let let9Go = () => {};
    const hangs = new Promise<void>((resolve) => (let9Go = resolve));
    await h.opened('job-3', HANGS);
    h.console.github.onAnswer = async (path) => {
      if (path.endsWith(`/pulls/${HANGS}`)) await hangs;
      // Somebody comments during every look, until they tire of it.
      if (!path.endsWith('/pulls/7') || looks(7) > MOST) return;
      await h.console.deliver('issue_comment', { ...about.issue_comment, repository: { full_name: REPO } });
    };
    await h.console.pullRequests.lookAtDue();
    await vi.waitFor(() => expect(looks(7)).toBeGreaterThan(MOST));
    const paths = h.console.github.calls;
    expect(paths.slice(0, paths.findIndex((path) => path.endsWith('/pulls/8'))).filter((path) => path.endsWith('/pulls/7')).length).toBeLessThan(5);
    expect(await standings()).toContainEqual(['job-2', 'ready']);
    let9Go();
    await h.console.pullRequests.idle();
  });

  it('leaves time between two looks at the same one, however often it is pointed at', async () => {
    const at: number[] = [];
    h.console.github.onAnswer = (path) => void (path.endsWith('/pulls/7') && at.push(h.console.now()));
    for (let i = 0; i < 4; i++) await h.deliver('pull_request', about.pull_request);
    expect(at).toHaveLength(4);
    expect(Math.min(...at.slice(1).map((t, i) => t - at[i]!))).toBeGreaterThanOrEqual(15_000);
  });

  describe('a look that fails', () => {
    /** Runs what is due every minute for `minutes`, and gives the minutes in which #7 was looked at. */
    const looksOver = async (minutes: number): Promise<number[]> => {
      const at: number[] = [];
      for (let minute = 1; minute <= minutes; minute++) {
        h.console.advance(MINUTE);
        const before = looks(7);
        await h.lookAtDue();
        if (looks(7) > before) at.push(minute);
      }
      return at;
    };

    it('costs the others nothing, and is made again after longer and longer, however often GitHub is polled', async () => {
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      h.console.github.onAnswer = (path) => {
        if (path.includes('/pulls/7')) throw new TypeError('fetch failed');
      };
      await h.poll();
      expect(await standings()).toEqual([['job-2', 'ready']]);
      expect(said.mock.calls).toEqual([[`[console] looking at ${pull.url} failed: fetch failed`]]);
      await h.poll();
      expect(looks(7)).toBe(1);
      expect(await looksOver(100)).toEqual([1, 3, 7, 15, 31, 61, 91]);
      h.console.github.onAnswer = null;
      h.console.advance(30 * MINUTE);
      await h.lookAtDue();
      expect(await standings()).toEqual([
        ['job-2', 'ready'],
        ['job-1', 'ready'],
      ]);
    });

    it('is made at once when something happens there', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      h.console.github.down = true;
      await h.poll();
      h.console.github.down = false;
      await h.deliver('pull_request', about.pull_request);
      expect(await standings()).toEqual([['job-1', 'ready']]);
    });

    it('is not made before GitHub takes calls again, when it said when that is', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      h.console.github.refusal = { status: 429, headers: { 'retry-after': '600' } };
      await h.poll();
      h.console.github.refusal = null;
      h.console.github.calls.length = 0;
      expect(await looksOver(9)).toEqual([]);
      expect(h.console.github.calls).toEqual([]);
      expect(await looksOver(2)).toHaveLength(1);
    });
  });

  it('finds without a webhook that one closed lately was opened again, or merged after all', async () => {
    pull.close('ana');
    other.close('ana');
    await h.poll();
    expect(await conclusions()).toEqual(expect.arrayContaining([['job-1', 'closed'], ['job-2', 'closed']]));
    pull.reopen();
    await h.poll();
    expect(await standings()).toEqual([['job-1', 'ready']]);
    other.reopen();
    other.merge('ben');
    h.console.github.calls.length = 0;
    await h.poll();
    expect((await conclusions()).at(-1)).toEqual(['job-2', 'merged']);
    pull.close('ana');
    await h.poll();
    h.console.github.calls.length = 0;
    await h.poll();
    expect(h.console.github.calls).toEqual(['/repos/acme/widgets/pulls/7']);
    h.console.advance(15 * 24 * 60 * MINUTE);
    h.console.github.calls.length = 0;
    await h.poll();
    expect(h.console.github.calls).toEqual([]);
  });

  it('begins no more looks once it is stopped', async () => {
    await h.console.pullRequests.poll();
    await h.console.pullRequests.stop();
    const made = h.console.github.calls.length;
    await h.poll();
    expect(h.console.github.calls).toHaveLength(made);
  });

  it('leaves alone what is on a repo that is no longer enabled', async () => {
    await h.console.pool.query(`UPDATE corellia_repos SET status = 'revoked'`);
    await h.poll();
    expect(lookedAt()).toEqual([]);
  });

  describe('a merge that is taken back', () => {
    const revert = (message: string) => h.console.github.repos.land(REPO, message, ['src/a.ts'], 'ben');

    beforeEach(async () => {
      await h.console.signals.poll();
    });

    it('is recorded once, by git\'s words or GitHub\'s, and outranks the merge', async () => {
      const merged = pull.merge('ana');
      other.merge('ana');
      await h.poll();
      await push();
      const sha = revert(`Revert "Add search"\n\nThis reverts commit ${merged}.\n\nIt broke the front page.`);
      revert(`Revert "Add search" (#12)\n\nReverts ${REPO}#8`);
      await Promise.all([push(), push(), h.console.signals.poll()]);
      const reverted = (await h.log('pr-concluded')).filter((r) => r.event.conclusion === 'reverted');
      expect(reverted.map((r) => r.jobId)).toEqual(['job-1', 'job-2']);
      expect(reverted[0]!.event).toMatchObject({ by: 'ben', sha, reason: 'It broke the front page.' });
      const last = new Map((await h.log('golden-label')).map((r) => [r.event.goalId, r.event.outcome]));
      expect(last).toEqual(new Map([['job-1', 'rejected'], ['job-2', 'rejected']]));
    });

    it('is noticed when nothing said that it had been merged', async () => {
      const merged = pull.merge('ana');
      revert(`Revert "Add search"\n\nThis reverts commit ${merged}.`);
      await push();
      expect(await conclusions()).toEqual([
        ['job-1', 'merged'],
        ['job-1', 'reverted'],
      ]);
    });

    it('is not one that touches nothing the pull request changed, whatever its message says, or whose files cannot be read', async () => {
      const merged = pull.merge('ana');
      await h.poll();
      h.console.github.repos.land(REPO, `Fix a typo\n\nThis reverts commit ${merged}.`, ['README.md'], 'stranger');
      await push();
      expect(await conclusions()).toEqual([['job-1', 'merged']]);
      h.console.github.withhold(h.installation, 'pull_requests');
      h.console.advance(61 * MINUTE);
      revert(`Revert "Add search"\n\nThis reverts commit ${merged}.`);
      await push();
      expect((await h.log('golden-label')).map((r) => r.event.outcome)).toEqual(['merged']);
    });

    it('is not lost when the process dies before it is recorded', async () => {
      const merged = pull.merge('ana');
      await h.poll();
      revert(`Revert "Add search"\n\nThis reverts commit ${merged}.`);
      await h.console.pool.query(`
        CREATE FUNCTION die() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'connection lost'; END $$;
        CREATE TRIGGER die BEFORE INSERT ON corellia_events FOR EACH ROW WHEN (NEW.payload ->> 'conclusion' = 'reverted') EXECUTE FUNCTION die()`);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(push()).rejects.toThrow('503');
      await h.console.pool.query('DROP TRIGGER die ON corellia_events');
      await push();
      expect((await conclusions()).at(-1)).toEqual(['job-1', 'reverted']);
    });
  });

  it('puts what a revision noticed and was not asked to fix before a person', async () => {
    pull.review('ana', 'CHANGES_REQUESTED', 'Rename this, and rewrite the parser too');
    h.console.advance(5 * MINUTE);
    await h.poll();
    const { id } = (await h.revisions())[0]!;
    const report = { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: ['The parser in src/parser.ts wants a rewrite.'], learned: '' };
    await appendEvent(h.console.pool, { type: 'emitted', at: h.console.now(), goalId: id, report }, { jobId: id, workerId: 'worker-1' });
    await h.finish(id);
    await h.console.findings.collect();
    expect(await h.console.proposals.list({ state: 'open' })).toMatchObject([{ proposal: { repo: REPO, orgId: h.orgId } }]);
  });
});
