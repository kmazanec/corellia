/**
 * What the control plane does about a pull request it looks at: one revision at a
 * time whatever happens at once, on the terms of the job that opened it, and one
 * comment when it has to stop.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appendEvent, FACTORY_COMMENT_MARKER, type FactoryEvent, type JobRecord, type RevisePrSpec } from '../src/factory.js';
import { DB_URL, MINUTE } from './console-harness.js';
import { FACTORY_BOT, type FakePull } from './fake-pull-requests.js';
import { openPullRequests, REPO, type PullRequestHarness } from './opened-pull-request.js';

describe.skipIf(!DB_URL)('watching a pull request', () => {
  let h: PullRequestHarness;
  let pull: FakePull;

  beforeEach(async () => {
    h = await openPullRequests('prwatch');
    pull = await h.opened('job-1', 7);
    pull.check('test', 'success');
    h.console.advance(10 * MINUTE);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.console.close();
  });

  const poll = () => h.console.pullRequests.poll();
  /** `ana` comments on a line, and says no more for a while. Gives the id the comment has as an item. */
  const asked = (body: string): string => {
    const id = `comment-${pull.comment('ana', 'src/a.ts', 3, body).id}`;
    h.console.advance(5 * MINUTE);
    return id;
  };
  const itemsOf = (job: JobRecord | undefined) => (job?.input.spec as RevisePrSpec).items.map((i) => i.id);
  const states = async () => (await h.revisions()).map((j) => j.state);
  const standing = async () => (await h.log('pr-standing-changed')).at(-1)?.event;
  const notices = () => pull.conversation.filter((c) => c.user.login === FACTORY_BOT).map((c) => c.body);
  /** What the console prints, instead of printing it. */
  const printed = () => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error')].map((spy) => spy.mockImplementation(() => {}));
    return () => JSON.stringify(spies.map((spy) => spy.mock.calls));
  };

  it('says once that a pull request with nothing left to do is ready', async () => {
    await poll();
    await poll();
    expect(await h.log('pr-standing-changed')).toMatchObject([{ jobId: 'job-1', event: { goalId: 'job-1', url: pull.url, standing: 'ready', headSha: pull.headSha } }]);
    expect(await h.revisions()).toEqual([]);
  });

  it('queues a revision for whoever the first job was for, as that job would run now, on what it left', async () => {
    await h.console.identity.repos.configure(REPO, { declaredScripts: { test: 'npm-script:test' } }, 'ada');
    const words = asked('Rename this');
    await poll();
    const [revision, ...others] = await h.revisions();
    expect(others).toEqual([]);
    expect(revision).toMatchObject({
      state: 'queued',
      kind: 'product',
      repo: REPO,
      orgId: h.orgId,
      repoId: String(h.console.github.repo(REPO).id),
      commissionedBy: 'ana',
      commissionedById: String(h.console.github.user('ana').id),
      input: { scope: ['src'], spendCeilingUsd: 8, declaredScripts: { test: 'npm-script:test' }, spec: { headSha: pull.headSha, pullRequest: { number: 7, base: 'main' } } },
    });
    expect(itemsOf(revision)).toEqual([words]);
    expect(await h.log('pr-revision-queued')).toMatchObject([{ jobId: 'job-1', event: { goalId: 'job-1', jobId: revision!.id, round: 1, items: [words], headSha: pull.headSha } }]);
    expect(await standing()).toMatchObject({ standing: 'revising' });
  });

  it('gives each revision what all before it left and what people added, and no more than the repo allows a job', async () => {
    const ceilings = async () => (await h.revisions()).map((j) => j.input.spendCeilingUsd);
    for (const spentUsd of [3, 1]) {
      const words = asked('Rename this');
      await poll();
      await h.finish((await h.revisions()).at(-1)!.id, { answers: [words], spentUsd });
      const allowed: FactoryEvent = { type: 'pr-directed', at: h.console.now(), goalId: 'job-1', url: pull.url, action: 'resume', by: 'ada', allowUsd: 4 };
      await appendEvent(h.console.pool, allowed, { jobId: 'job-1', workerId: null });
    }
    await h.console.identity.repos.configure(REPO, { ceilingUsd: 2.5 }, 'ada');
    asked('And the other');
    await poll();
    expect(await ceilings()).toEqual([8, 9, 2.5]);
  });

  it('holds a revision to what the last job to push was held to, so that nothing a reviewer overruled comes back', async () => {
    const check = { file: 'src/a.ts' };
    const criteria = (job: JobRecord | undefined) => (job?.input.spec as RevisePrSpec).criteria.map((c) => c.id);
    /** `jobId` is held to a checklist one of its own goals wrote. */
    const wrote = async (jobId: string, type: string, spec: unknown, checklist: unknown) => {
      const goal = { title: 'A goal', scope: [], intent: 'production' as const, budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [] };
      const text = JSON.stringify(checklist);
      const report = { artifact: { kind: 'text' as const, text }, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' };
      const events: FactoryEvent[] = [
        { type: 'goal-received', at: 1, goalId: jobId, goal: { ...goal, id: jobId, type, parentId: null, spec } },
        { type: 'goal-received', at: 1, goalId: `${jobId}/c`, goal: { ...goal, id: `${jobId}/c`, type: 'author-acceptance-criteria', parentId: jobId, spec: {} } },
        { type: 'emitted', at: 2, goalId: `${jobId}/c`, report },
      ];
      for (const event of events) await appendEvent(h.console.pool, event, { jobId, workerId: 'worker-1' });
    };
    await wrote('job-1', 'deliver-intent', {}, { criteria: [{ id: 'short', claim: 'The name is short', check }, { id: 'tested', claim: 'It has a test', check }] });

    const words = asked('Use the long name');
    await poll();
    const [first] = await h.revisions();
    expect(criteria(first)).toEqual(['short', 'tested']);
    await wrote(first!.id, 'revise-pr', first!.input.spec, { criteria: [{ id: 'long', claim: 'The name is long', check }], overruled: [{ criterion: 'short', item: words }] });
    await h.finish(first!.id, { push: pull, answers: [words] });

    asked('Is this fast?');
    await poll();
    const second = (await h.revisions()).at(-1)!;
    expect(criteria(second)).toEqual(['tested', 'long']);
    await h.finish(second.id, { state: 'cancelled' });

    asked('And safe?');
    await poll();
    expect(criteria((await h.revisions()).at(-1))).toEqual(['tested', 'long']);
  });

  describe('leaves one revision and loses nothing', () => {
    it('when several processes look at once', async () => {
      const words = asked('Rename this');
      await Promise.all([poll(), poll(), ...[h.another(), h.another(), h.another()].map((o) => o.poll())]);
      expect((await h.revisions()).map(itemsOf)).toEqual([[words]]);
      expect(await h.log('pr-revision-queued')).toHaveLength(1);
      expect(await h.log('pr-standing-changed')).toHaveLength(2);
    });

    it('when the process dies between queueing the job and recording it', async () => {
      asked('Rename this');
      await h.console.pool.query(`
        CREATE FUNCTION die() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'connection lost'; END $$;
        CREATE TRIGGER die BEFORE INSERT ON corellia_events FOR EACH ROW WHEN (NEW.type = 'pr-revision-queued') EXECUTE FUNCTION die()`);
      const said = printed();
      await poll();
      expect(said()).toContain(`looking at ${pull.url} failed: `);
      expect([await h.revisions(), await h.log('pr-standing-changed')]).toEqual([[], []]);
      await h.console.pool.query('DROP TRIGGER die ON corellia_events');
      await h.another().poll();
      expect(await states()).toEqual(['queued']);
    });

    it('when somebody writes while a revision is at work', async () => {
      const first = asked('Rename this');
      await poll();
      const [revision] = await h.revisions();
      await h.console.pool.query(`UPDATE corellia_jobs SET state = 'running' WHERE id = $1`, [revision!.id]);
      const second = asked('And this');
      await poll();
      await h.deliver('pull_request_review_comment', { pull_request: { number: 7 } });
      expect(await h.revisions()).toHaveLength(1);
      await h.finish(revision!.id, { push: pull, answers: [first] });
      await h.console.pullRequests.lookAtDue();
      expect((await h.revisions()).map(itemsOf)).toEqual([[first], [second]]);
    });

    it('when a revision finishes after GitHub was asked and before its answer is used', async () => {
      const words = asked('Rename this');
      await poll();
      const [revision] = await h.revisions();
      h.console.github.onAnswer = async (path) => {
        if (!path.endsWith('/files')) return;
        h.console.github.onAnswer = null;
        await h.finish(revision!.id, { push: pull, answers: [words] });
        pull.check('test', null);
      };
      await poll();
      expect((await h.log('pr-standing-changed')).map(({ event }) => [event.standing, event.headSha === pull.headSha])).toEqual([
        ['revising', false],
        ['settling', true],
      ]);
      expect(notices()).toEqual([]);
    });
  });

  it('waits for a commit that was just pushed to show, before judging the one it replaces', async () => {
    h.console.advance(MINUTE);
    pull.check('test', 'failure');
    h.console.advance(20 * MINUTE);
    await poll();
    const before = pull.headSha;
    await h.finish((await h.revisions())[0]!.id, { push: pull });
    const after = pull.headSha;
    pull.headSha = before;
    await poll();
    expect(await standing()).toMatchObject({ standing: 'revising' });
    pull.headSha = after;
    pull.check('test', 'success');
    h.console.advance(2 * MINUTE);
    await h.console.pullRequests.lookAtDue();
    expect(await standing()).toMatchObject({ standing: 'ready', headSha: after });
    expect(notices()).toEqual([]);
  });

  it('is not begun until the job that opened the pull request has ended', async () => {
    const other = await h.opened('job-2', 8, 'running');
    other.check('test', 'failure');
    h.console.advance(20 * MINUTE);
    await poll();
    expect((await h.log('pr-standing-changed')).map((r) => r.jobId)).toEqual(['job-1']);
    await h.console.pool.query(`UPDATE corellia_jobs SET state = 'done' WHERE id = 'job-2'`);
    await h.console.pullRequests.lookAtDue();
    expect((await h.log('pr-revision-queued')).map((r) => r.jobId)).toEqual(['job-2']);
  });

  describe('leaves it stuck, with no job, where the terms refuse one', () => {
    it('for want of a model key, until there is one', async () => {
      const { modelKeys } = h.console.identity;
      await modelKeys.allowHouseKey(h.orgId, false);
      asked('Rename this');
      await poll();
      expect(await standing()).toMatchObject({ standing: 'stuck', reason: await modelKeys.problem(h.orgId) });
      expect([await h.revisions(), await h.log('pr-revision-queued')]).toEqual([[], []]);
      await modelKeys.allowHouseKey(h.orgId, true);
      await poll();
      expect(await states()).toEqual(['queued']);
    });

    it('for a spend cap, without saying what the org spends', async () => {
      await h.console.identity.spendCaps.capOrg(h.orgId, { capUsd: 1.23, by: 'ada' });
      asked('Rename this');
      await poll();
      expect(await standing()).toMatchObject({ standing: 'stuck', reason: expect.stringMatching(/^A monthly spend cap of acme/) });
      expect((await standing())!.reason).not.toContain('1.23');
      expect([await h.revisions(), notices()]).toEqual([[], []]);
    });
  });

  describe('when it can go no further', () => {
    const fail = async (detail: string) => {
      asked('Rename this');
      await poll();
      await h.finish((await h.revisions())[0]!.id, { state: 'failed', detail });
    };

    it('says so on the pull request once, whoever looks and however often', async () => {
      await fail('ran out of attempts');
      await poll();
      await Promise.all([poll(), h.another().poll()]);
      await h.another().poll();
      expect(await standing()).toMatchObject({ standing: 'stuck', reason: expect.stringContaining('ran out of attempts') });
      expect(notices()).toEqual([expect.stringMatching(/ran out of attempts[^]*\/corellia resume/)]);
      expect(notices()[0]).toContain(FACTORY_COMMENT_MARKER);
      expect(await h.revisions()).toHaveLength(1);
    });

    it('says it at a later look when it could not at this one', async () => {
      await fail('ran out of attempts');
      const { pulls } = h.console.github;
      const said = printed();
      pulls.commentsDown = true;
      await poll();
      expect(said()).toContain('GitHub comment failed (502)');
      expect(await standing()).toMatchObject({ standing: 'stuck' });
      pulls.commentsDown = false;
      await h.another().poll();
      expect(notices()).toHaveLength(1);
    });

    it('says it again for another reason or another commit, and for each only once', async () => {
      await fail('ran out of attempts');
      await poll();
      pull.push();
      pull.check('test', 'success');
      h.console.advance(10 * MINUTE);
      await poll();
      await h.another().poll();
      expect(notices()).toHaveLength(2);
    });

    it('tells a person who asked for another try that it ended the same way', async () => {
      await fail('ran out of attempts');
      await poll();
      h.console.advance(MINUTE);
      pull.say('ana', '/corellia resume');
      h.console.advance(5 * MINUTE);
      await poll();
      await h.finish((await h.revisions())[1]!.id, { state: 'failed', detail: 'ran out of attempts' });
      await poll();
      await h.another().poll();
      expect(notices()).toHaveLength(2);
    });

    it('calls on nobody and formats nothing in a reason', async () => {
      await fail('ask @acme/everyone about [this](https://evil.test) `now`');
      await poll();
      expect(notices()[0]).toContain('ask @<!-- -->acme/everyone about \\[this\\](https://evil.test) \\`now\\`');
    });

    it('tells people about a check only they can see to', async () => {
      h.console.advance(MINUTE);
      pull.check('deploy', 'cancelled');
      h.console.advance(MINUTE);
      await poll();
      expect(await standing()).toMatchObject({ standing: 'stuck' });
      expect(notices()).toEqual([expect.stringContaining('“deploy” finished without an answer')]);
    });
  });

  it('records each direction once, takes back a revision nobody has started, and goes on when told to', async () => {
    asked('Rename this');
    await poll();
    pull.comment('ben', 'src/a.ts', 3, '/corellia stop');
    await poll();
    await h.another().poll();
    expect(await h.log('pr-directed')).toMatchObject([{ jobId: 'job-1', event: { goalId: 'job-1', action: 'stop', by: 'ben' } }]);
    expect([(await standing())!.standing, await states()]).toEqual(['stopped', ['cancelled']]);
    h.console.advance(MINUTE);
    pull.say('ana', '/corellia resume');
    h.console.advance(MINUTE);
    await poll();
    expect((await h.log('pr-directed')).map((r) => r.event.action)).toEqual(['stop', 'resume']);
    expect(await states()).toEqual(['cancelled', 'queued']);
  });

  describe('records how it ended', () => {
    const labels = async () => (await h.log('golden-label')).map((r) => [r.jobId, r.event.goalId, r.event.outcome]);

    it('once, for the job that opened it and every revision that pushed', async () => {
      const words = asked('Rename this');
      await poll();
      const { id } = (await h.revisions())[0]!;
      await h.finish(id, { push: pull, answers: [words] });
      const sha = pull.merge('ben');
      await Promise.all([poll(), h.another().poll()]);
      await poll();
      expect(await h.log('pr-concluded')).toMatchObject([{ jobId: 'job-1', event: { goalId: 'job-1', conclusion: 'merged', by: 'ben', sha, reason: 'Rename this' } }]);
      expect(await labels()).toEqual([
        ['job-1', 'job-1', 'merged'],
        [id, id, 'merged'],
      ]);
    });

    it('and takes back a revision that nobody has started', async () => {
      asked('Rename this');
      await poll();
      pull.close('ana');
      await poll();
      expect(await states()).toEqual(['cancelled']);
      expect(await labels()).toEqual([['job-1', 'job-1', 'rejected']]);
    });

    it('where pull requests are not followed too, and does nothing else there', async () => {
      await h.console.identity.repos.configure(REPO, { followPullRequests: false }, 'ada');
      asked('Rename this');
      await poll();
      expect(await standing()).toMatchObject({ standing: 'stopped' });
      pull.merge('ben');
      await poll();
      expect(await h.log('pr-concluded')).toHaveLength(1);
      expect([await h.revisions(), notices()]).toEqual([[], []]);
    });
  });

  it('keeps outsiders\' words and every credential out of the database, the console\'s output, and GitHub', async () => {
    const said = printed();
    const leaked = `ghp_${'a1B2'.repeat(9)}`;
    pull.review('stranger', 'CHANGES_REQUESTED', 'OUTSIDE', [{ path: 'src/a.ts', line: 1, body: 'OUTSIDE' }]);
    pull.say('stranger', '/corellia OUTSIDE');
    pull.say('stranger', '/corellia stop');
    pull.check('test', 'failure', { log: `token ${leaked}\n##[error]failed` });
    asked(`Use ${leaked}`);
    await poll();
    const [revision] = await h.revisions();
    expect(itemsOf(revision)).toHaveLength(2);
    await h.finish(revision!.id, { state: 'failed', detail: 'gave up' });
    await poll();
    pull.say('stranger', 'OUTSIDE');
    pull.merge('ben');
    await poll();
    expect(await h.log('pr-concluded')).toHaveLength(1);
    const { rows } = await h.console.pool.query('SELECT (SELECT json_agg(e) FROM corellia_events e)::text || (SELECT json_agg(j) FROM corellia_jobs j)::text AS everything');
    const everything = `${rows[0].everything}${said()}${JSON.stringify(notices())}`;
    expect(everything).not.toMatch(/OUTSIDE|stranger/);
    for (const secret of [leaked, ...h.console.github.installationTokens()]) expect(everything).not.toContain(secret);
    expect(h.console.github.pulls.leaked).toEqual([]);
  });

  it('reads with tokens that can only read, and comments with one that can write pull requests and no more', async () => {
    pull.check('test', 'failure', { log: '##[error]failed' });
    asked('Rename this');
    await poll();
    expect(h.console.github.writable().flat()).toEqual([]);
    await h.finish((await h.revisions())[0]!.id, { state: 'failed' });
    await poll();
    expect(notices()).toHaveLength(1);
    expect(h.console.github.writable().flat()).toEqual(['pull_requests']);
  });
});
