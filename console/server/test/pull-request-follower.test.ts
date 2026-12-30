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

  const lookedAt = () => [...new Set(h.console.github.calls.flatMap((path) => /\/pulls\/(\d+)$/.exec(path)?.[1] ?? []))].map(Number);
  const standings = async () => (await h.log('pr-standing-changed')).map((r) => [r.jobId, r.event.standing]);
  const conclusions = async () => (await h.log('pr-concluded')).map((r) => [r.jobId, r.event.conclusion]);
  const push = () => h.deliver('push', { ref: 'refs/heads/main' });

  describe('a webhook', () => {
    const about = {
      pull_request: { action: 'synchronize', pull_request: { number: 7 } },
      pull_request_review: { action: 'submitted', pull_request: { number: 7 } },
      pull_request_review_comment: { action: 'created', pull_request: { number: 7 } },
      issue_comment: { action: 'created', issue: { number: 7, pull_request: { url: 'https://api.github.com/x' } } },
      check_suite: { action: 'completed', check_suite: { head_branch: 'corellia/job-1' } },
      status: { state: 'failure', branches: [{ name: 'main' }, { name: 'corellia/job-1' }] },
    };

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
        if (!path.endsWith('/files')) return;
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
    await h.console.pullRequests.poll();
    h.console.github.calls.length = 0;
    await h.console.pullRequests.lookAtDue();
    expect([lookedAt(), await h.revisions()]).toEqual([[], []]);
    h.console.advance(3 * MINUTE);
    await h.console.pullRequests.lookAtDue();
    expect(lookedAt()).toEqual([7]);
    expect(await h.revisions()).toHaveLength(1);
  });

  it('looks soon at a pull request nothing has pointed at yet, also after a restart', async () => {
    await h.console.pullRequests.lookAtDue();
    expect(await standings()).toHaveLength(2);
    h.console.github.calls.length = 0;
    await h.another().lookAtDue();
    expect(lookedAt()).toEqual([7, 8]);
  });

  it('lets one that fails cost the others nothing, and makes that look again', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    h.console.github.onAnswer = (path) => {
      if (path.includes('/pulls/7')) throw new TypeError('fetch failed');
    };
    await h.console.pullRequests.poll();
    expect(await standings()).toEqual([['job-2', 'ready']]);
    expect(said.mock.calls).toEqual([[`[console] looking at ${pull.url} failed: fetch failed`]]);
    h.console.github.onAnswer = null;
    h.console.advance(2 * MINUTE);
    await h.console.pullRequests.lookAtDue();
    expect(await standings()).toEqual([
      ['job-2', 'ready'],
      ['job-1', 'ready'],
    ]);
  });

  it('leaves alone what is on a repo that is no longer enabled', async () => {
    await h.console.pool.query(`UPDATE corellia_repos SET status = 'revoked'`);
    await h.console.pullRequests.poll();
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
      await h.console.pullRequests.poll();
      await push();
      const sha = revert(`Revert "Add search"\n\nThis reverts commit ${merged}.\n\nIt broke the front page.`);
      revert(`Revert "Add search" (#12)\n\nReverts ${REPO}#8`);
      await Promise.all([push(), push(), h.console.signals.poll()]);
      const reverted = (await h.log('pr-concluded')).filter((r) => r.event.conclusion === 'reverted');
      expect(reverted.map((r) => r.jobId)).toEqual(['job-1', 'job-2']);
      expect(reverted[0]!.event).toMatchObject({ by: 'ben', sha, reason: 'It broke the front page.' });
      const last = new Map((await h.log('golden-label')).map((r) => [r.event.goalId, r.event.outcome]));
      expect([...last]).toEqual([
        ['job-1', 'rejected'],
        ['job-2', 'rejected'],
      ]);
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

    it('is not lost when the process dies before it is recorded', async () => {
      const merged = pull.merge('ana');
      await h.console.pullRequests.poll();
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
    await h.console.pullRequests.poll();
    const { id } = (await h.revisions())[0]!;
    const report = { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: ['The parser in src/parser.ts wants a rewrite.'], learned: '' };
    await appendEvent(h.console.pool, { type: 'emitted', at: h.console.now(), goalId: id, report }, { jobId: id, workerId: 'worker-1' });
    await h.finish(id);
    await h.console.findings.collect();
    expect(await h.console.proposals.list({ state: 'open' })).toMatchObject([{ proposal: { repo: REPO, orgId: h.orgId } }]);
  });
});
