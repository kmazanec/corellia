/**
 * Deciding proposals over the API: who may see and decide them, and that one
 * approval makes one job whoever clicks, however often, at whatever moment.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sampleRun, type FactoryEvent } from '../src/factory.js';
import { policyFromEnv } from '../src/proposals/policy.js';
import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

const REPO = 'acme/widgets';

interface Shown {
  id: string;
  state: string;
  revision: number;
  kind: string;
  heldBecause: string | null;
  decision: { by: string; reason: string | null; jobId: string | null } | null;
  commission: { id: string; title: string; scope: string[]; spec: Record<string, unknown>; spendCeilingUsd: number; rootType?: string };
}

describe('the refresh policy', () => {
  it('allows only the repos the operator names, and refuses to guess at a malformed one', () => {
    expect(policyFromEnv({}).refreshesItself(REPO)).toBe(false);
    const policy = policyFromEnv({ CORELLIA_AUTO_REFRESH_REPOS: 'Acme/Widgets, acme/docs' });
    expect([REPO, 'acme/docs', 'acme/other'].map((r) => policy.refreshesItself(r))).toEqual([true, true, false]);
    for (const bad of ['*', 'acme', 'acme/*']) expect(() => policyFromEnv({ CORELLIA_AUTO_REFRESH_REPOS: bad }), bad).toThrow(/owner\/name/);
  });
});

describe.skipIf(!DB_URL)('the proposal API', () => {
  let console_: ConsoleHarness;
  let writer: Browser;
  let orgId: string;

  beforeEach(async () => {
    console_ = await openConsole('proposals');
    const { github } = console_;
    const acme = github.org('acme');
    orgId = String(acme.id);
    const installation = github.install(acme, ['widgets']);
    github.allow(github.user('wren'), REPO, 'push');
    github.allow(github.user('rae'), REPO, 'pull');
    // An outsider with an org of their own.
    const other = github.org('other');
    github.install(other, ['thing']);
    github.allow(github.user('olu'), 'other/thing', 'admin');
    await console_.ready(REPO);
    github.repos.merge(REPO, 'README.md');
    github.repos.check(REPO, { lint: 'failure' });
    await console_.signals.poll();
    writer = await console_.signIn('wren');
  });
  afterEach(async () => {
    await console_.close();
  });

  const list = async (browser: Browser, query = '') => (await browser.json<{ proposals: Shown[] }>(`/api/proposals${query}`)).proposals;
  const only = async (browser = writer) => (await list(browser))[0]!;
  const decide = (browser: Browser, id: string, verb: 'accept' | 'reject', body: unknown) => browser.request(`/api/proposals/${id}/${verb}`, { method: 'POST', body });

  it('shows what is waiting and why, with the commission it would run', async () => {
    const shown = await only();
    expect(shown).toMatchObject({ state: 'open', revision: 1, kind: 'product', heldBecause: 'waits for a person', decision: null });
    expect(shown.commission).toMatchObject({ title: 'Fix failing CI on the default branch', spendCeilingUsd: 5 });
    expect(await writer.json(`/api/proposals/${shown.id}`)).toEqual({ proposal: shown });
    expect(await list(writer, '?state=approved')).toEqual([]);
  });

  it('turns an accepted proposal into the org\'s job, with the changes made', async () => {
    const { id, commission } = await only();
    const res = await decide(writer, id, 'accept', { revision: 1, edits: { scope: ['.github'], spendCeilingUsd: 2, description: 'Only fix lint.' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      proposal: { state: 'approved', decision: { by: 'wren', jobId: commission.id } },
      job: { jobId: commission.id, status: 'queued', goalType: 'deliver-intent', queue: { repo: REPO, orgId, commissionedBy: 'wren' } },
    });
    expect(await console_.queue.get(commission.id)).toMatchObject({
      kind: 'product',
      orgId,
      input: { scope: ['.github'], spendCeilingUsd: 2, spec: { description: 'Only fix lint.', evidence: commission.spec['evidence'] } },
    });
  });

  it('makes one job when two people accept at the same moment', async () => {
    console_.github.allow(console_.github.user('bo'), REPO, 'push');
    const bo = await console_.signIn('bo');
    const { id, commission } = await only();
    const answers = await Promise.all([writer, bo, writer, bo].map((b) => decide(b, id, 'accept', { revision: 1 })));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await console_.queue.list()).map((j) => j.id)).toEqual([commission.id]);
    const decided = await console_.pool.query(`SELECT 1 FROM corellia_events WHERE type = 'proposal-decided'`);
    expect(decided.rows).toHaveLength(1);
  });

  it('lets one of an accept and a reject win, and leaves no job behind a rejection', async () => {
    const { id } = await only();
    const [accepted, rejected] = await Promise.all([decide(writer, id, 'accept', { revision: 1 }), decide(writer, id, 'reject', { revision: 1, reason: 'no' })]);
    expect([accepted.status, rejected.status].sort()).toEqual([200, 409]);
    const { state } = await only();
    expect(state).toBe(accepted.status === 200 ? 'approved' : 'rejected');
    expect(await console_.queue.list()).toHaveLength(accepted.status === 200 ? 1 : 0);
  });

  it('does not accept text that changed after it was read', async () => {
    const { id } = await only();
    console_.github.repos.check(REPO, { lint: 'failure', build: 'failure' });
    await console_.signals.poll();
    expect((await decide(writer, id, 'accept', { revision: 1 })).status).toBe(409);
    expect(await console_.queue.list()).toEqual([]);
    expect((await decide(writer, id, 'accept', { revision: 2 })).status).toBe(200);
  });

  it('refuses to change what only the factory decides', async () => {
    const { id } = await only();
    for (const edits of [{ rootType: 'improve-factory' }, { repo: 'evil/repo' }, { id: 'mine' }, { spec: {} }, { kind: 'maintenance' }]) {
      expect((await decide(writer, id, 'accept', { revision: 1, edits })).status, JSON.stringify(edits)).toBe(400);
    }
    expect((await decide(writer, id, 'accept', {})).status).toBe(400);
    expect((await decide(writer, id, 'reject', { revision: 1 })).status).toBe(400);
    expect((await only()).state).toBe('open');
  });

  it('records who rejected it and why, and does not raise it again', async () => {
    const { id } = await only();
    expect((await decide(writer, id, 'reject', { revision: 1, reason: 'Known flake.' })).status).toBe(200);
    await console_.signals.poll();
    expect(await list(writer)).toMatchObject([{ state: 'rejected', decision: { by: 'wren', reason: 'Known flake.', jobId: null } }]);
  });

  describe('runs the job as a commission on the repo would run', () => {
    const configure = (change: Parameters<typeof console_.identity.repos.configure>[1]) => console_.identity.repos.configure(REPO, change, 'ada');

    it('with the scripts its admins declared, and within its ceiling', async () => {
      await configure({ declaredScripts: { test: 'npm-script:test' }, ceilingUsd: 3 });
      const { id, commission } = await only();
      expect(commission.spendCeilingUsd).toBe(5);
      const over = await decide(writer, id, 'accept', { revision: 1, edits: { spendCeilingUsd: 4 } });
      expect([over.status, await over.json()]).toEqual([422, { error: `${REPO} allows at most $3 a job` }]);
      expect((await decide(writer, id, 'accept', { revision: 1 })).status).toBe(200);
      expect((await console_.queue.get(commission.id))!.input).toMatchObject({ declaredScripts: { test: 'npm-script:test' }, spendCeilingUsd: 3 });
    });

    it('and not at all while the org has no model key to run it on', async () => {
      await console_.identity.modelKeys.allowHouseKey(orgId, false);
      const { id } = await only();
      const refused = await decide(writer, id, 'accept', { revision: 1 });
      expect(refused.status).toBe(422);
      expect(((await refused.json()) as { error: string }).error).toMatch(/no model API key/);
      expect(await console_.queue.list()).toEqual([]);
      expect((await only()).state).toBe('open');
      expect((await decide(writer, id, 'reject', { revision: 1, reason: 'later' })).status).toBe(200);
    });

    it('and not at all when a spend cap could never fund it', async () => {
      const { id, commission } = await only();
      await console_.identity.spendCaps.capUser(orgId, String(console_.github.user('wren').id), { capUsd: 2, by: 'ada' });
      const refused = await decide(writer, id, 'accept', { revision: 1 });
      expect(refused.status).toBe(422);
      // Wren may write to the repo without belonging to the org, whose spend is then none of their business.
      expect(await refused.json()).toEqual({ error: 'A monthly spend cap of acme leaves too little for this job. An admin of acme can say more.' });
      expect(await console_.queue.list()).toEqual([]);
      expect((await decide(writer, id, 'accept', { revision: 1, edits: { spendCeilingUsd: 2 } })).status).toBe(200);
      expect(await console_.queue.get(commission.id)).toMatchObject({ input: { spendCeilingUsd: 2 } });
    });
  });

  it('starts nothing on a repo that has stopped being enabled', async () => {
    const { id } = await only();
    await console_.pool.query(`UPDATE corellia_repos SET status = 'disabled'`);
    expect((await decide(writer, id, 'accept', { revision: 1 })).status).toBe(409);
    expect(await console_.queue.list()).toEqual([]);
    expect((await only()).state).toBe('open');
  });

  it('does not exist for strangers, on any route', async () => {
    const { id } = await only();
    const olu = await console_.signIn('olu');
    expect(await list(olu)).toEqual([]);
    const answers = async (proposal: string) => [
      await olu.request(`/api/proposals/${proposal}`),
      await decide(olu, proposal, 'accept', { revision: 1 }),
      await decide(olu, proposal, 'reject', { revision: 1, reason: 'no' }),
    ];
    const hidden = await answers(id);
    expect(hidden.map((r) => r.status)).toEqual([404, 404, 404]);
    const missing = await answers('proposal-none');
    for (const [i, res] of missing.entries()) expect(await res.text()).toBe((await hidden[i]!.text()).replace(id, 'proposal-none'));
    expect((await console_.browser().request('/api/proposals')).status).toBe(401);
    expect((await only()).state).toBe('open');
  });

  it('may be read by people who can read the repo, and decided only by those who can write to it', async () => {
    const { id } = await only();
    const rae = await console_.signIn('rae');
    expect(await only(rae)).toMatchObject({ id });
    expect((await decide(rae, id, 'accept', { revision: 1 })).status).toBe(403);
    expect((await decide(rae, id, 'reject', { revision: 1, reason: 'no' })).status).toBe(403);
    expect((await only()).state).toBe('open');
  });

  it('is hidden from people who can read a repo of the same name under another org', async () => {
    await console_.pool.query(`UPDATE corellia_events SET payload = jsonb_set(payload, '{proposal,orgId}', '"999"') WHERE type = 'proposal-filed'`);
    expect(await list(writer)).toEqual([]);
  });

  describe('findings', () => {
    /** A finished job whose root reported `findings`. */
    const finishedJob = async (id: string, findings: string[], repo = REPO, org: string | null = orgId) => {
      await console_.job(id, repo, org);
      const events: FactoryEvent[] = sampleRun({ jobId: id, title: id, startAt: 1, outcome: 'done' });
      const report = { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings, learned: '' };
      const ended = events.filter((e) => !(e.type === 'emitted' && e.goalId === id)).concat({ type: 'emitted', at: 2, goalId: id, report });
      for (const e of ended) {
        await console_.pool.query('INSERT INTO corellia_events (at, goal_id, type, payload, job_id) VALUES ($1, $2, $3, $4, $5)', [e.at, e.goalId, e.type, e, id]);
      }
      await console_.pool.query(`UPDATE corellia_jobs SET state = 'done', updated_at = $2 WHERE id = $1`, [id, console_.now()]);
    };
    const findings = async () => (await console_.proposals.list()).filter((r) => r.proposal.source === 'finding');

    it('of a finished job wait for a person, who can turn one into a root', async () => {
      await finishedJob('ship-it', ['Login has no rate limit']);
      await console_.findings.collect();
      const [found, ...others] = await findings();
      expect(others).toEqual([]);
      expect(found!.proposal).toMatchObject({ repo: REPO, orgId, evidence: ['ship-it'] });
      const res = await decide(writer, found!.proposal.id, 'accept', { revision: 1 });
      expect(res.status).toBe(200);
      const job = await console_.queue.get(found!.proposal.commission.id);
      expect(job).toMatchObject({ kind: 'product', orgId, state: 'queued' });
      expect(JSON.stringify(job!.input.spec)).toContain('> Login has no rate limit');
    });

    it('are proposed once, however many jobs and control planes report them', async () => {
      await finishedJob('one', ['Login has no rate limit']);
      await finishedJob('two', ['login has  no rate limit']);
      await Promise.all([console_.findings.collect(), console_.findings.collect()]);
      await console_.findings.collect();
      expect(await findings()).toHaveLength(1);
    });

    it('of the operator\'s own job are the operator\'s to decide', async () => {
      await finishedJob('mine', ['Login has no rate limit'], 'local/checkout', null);
      await console_.findings.collect();
      const [found] = await findings();
      expect((await writer.request(`/api/proposals/${found!.proposal.id}`)).status).toBe(404);
      const res = await console_.operator(`/api/proposals/${found!.proposal.id}/accept`, { method: 'POST', body: { revision: 1 } });
      expect(await res.json()).toMatchObject({ proposal: { decision: { by: 'corellia:operator' } }, job: { queue: { repo: 'local/checkout', orgId: null, commissionedBy: null } } });
    });
  });

  it('keeps callers from choosing a root type when they commission', async () => {
    await console_.link.register({ id: 'w', repos: [REPO], host: 'h' });
    const body = { title: 'Map it', repo: REPO, description: 'x', rootType: 'map-repo', jobKind: 'maintenance' };
    const { job } = (await (await writer.request('/api/jobs', { method: 'POST', body })).json()) as { job: { jobId: string } };
    const queued = await console_.queue.get(job.jobId);
    expect(queued).toMatchObject({ kind: 'product' });
    expect(queued!.input).not.toHaveProperty('rootType');
  });
});
