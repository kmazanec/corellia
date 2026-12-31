import { describe, expect, it } from 'vitest';

import { withArtifacts } from '../src/dev/sample-artifacts.js';
import { sampleRun, type FactoryEvent, type SampleOutcome } from '../src/factory.js';
import { capList, capText } from '../src/read-model/artifacts/capped.js';
import { fileDiff } from '../src/read-model/artifacts/diffs.js';
import { emittedBody, MAX_BODY_BYTES } from '../src/read-model/artifacts/emissions.js';
import { jobArtifacts } from '../src/read-model/artifacts/job-artifacts.js';

const NOW = 100_000;
const DAY = 24 * 60 * 60_000;

const run = (outcome: SampleOutcome = 'done') => withArtifacts(sampleRun({ jobId: 'j', title: 'J', startAt: 0, outcome }));

const received = (goalId: string, parentId: string | null, type = 'implement'): FactoryEvent => ({
  type: 'goal-received',
  at: 1,
  goalId,
  goal: { id: goalId, type, parentId, title: `goal ${goalId}`, spec: {}, intent: 'production', scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [] },
});
const emitted = (goalId: string, report: Record<string, unknown>, at = 2): FactoryEvent =>
  ({ type: 'emitted', at, goalId, report: { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '', ...report } }) as FactoryEvent;
const assessed = (goalId: string, over: Record<string, unknown> = {}): FactoryEvent =>
  ({ type: 'round-assessed', at: 3, goalId, round: 0, passingCount: 1, criteriaTotal: 1, judgeVerdict: { pass: true, findings: [] }, outcome: 'done', diffDigest: [], ...over }) as FactoryEvent;

describe('jobArtifacts', () => {
  it('gathers a delivered job from its events alone', () => {
    const got = jobArtifacts(run(), NOW);
    expect(got.branches.items).toMatchObject([{ name: 'tree/j', state: 'collected', pushed: true, pullRequests: ['https://github.com/acme/widgets/pull/42'], commits: { total: 2 } }]);
    expect(got.changes!.files.items.map((f) => [f.path, f.change?.status, f.goalId])).toEqual([
      ['src/ingress/rate-limit.ts', 'added', 'j.1'],
      ['src/ingress/server.ts', 'modified', 'j.2'],
      ['tests/ingress/rate-limit.test.ts', 'added', 'j.3'],
      ['README.md', 'modified', 'j.3'],
    ]);
    expect(got.emissions.items.map((e) => [e.goalId, e.artifact.kind])).toEqual([['j', 'none'], ['j/criteria', 'text'], ['j.1', 'files'], ['j.2', 'files'], ['j.3', 'files']]);
    expect(got.knowledge.artifacts.items.map((k) => [k.category, k.origin, k.freshness])).toEqual([['architecture', 'written', 'fresh'], ['stack', 'read', 'fresh']]);
    expect(got.lookups.facts.items).toMatchObject([{ id: 'http-429-retry-after', standing: 'current', url: 'https://www.rfc-editor.org/rfc/rfc6585.html' }]);
    expect(JSON.stringify(got)).not.toContain('/srv/'); // A worker's disk layout is nobody's business.
  });

  it('shows a running job what it has so far', () => {
    const got = jobArtifacts(run('running'), NOW);
    expect(got.changes).toBeNull();
    expect(got.branches.items).toMatchObject([{ state: 'open', pushed: false }]);
    expect(got.acceptance.items[0]).toMatchObject({ round: null });
    expect(got.acceptance.items[0]!.criteria.items.every((c) => c.result === 'not-run')).toBe(true);
  });

  it('says of a job that produced nothing only that', () => {
    const got = jobArtifacts([received('j', null)], NOW);
    expect(got).toMatchObject({ changes: null, branches: { total: 0 }, acceptance: { total: 0 }, emissions: { total: 0 } });
  });

  it('marks a fact stale once its freshness window has passed', () => {
    expect(jobArtifacts(run(), NOW + 31 * DAY).lookups.facts.items[0]!.standing).toBe('stale');
  });

  it('falls back to the touched files when there is no manifest', () => {
    const touched: FactoryEvent = { type: 'files-touched', at: 5, goalId: 'j', scope: ['a'], files: [{ path: 'a/x.ts', inScope: true }, { path: 'b/y.ts', inScope: false }] };
    expect(jobArtifacts([received('j', null), touched], NOW).changes).toEqual({
      files: { items: [{ path: 'a/x.ts', from: null, change: null, inScope: true, goalId: null, diff: null }, { path: 'b/y.ts', from: null, change: null, inScope: false, goalId: null, diff: null }], total: 2 },
      contracts: [],
      tests: null,
    });
  });
});

describe('the diff of a changed file', () => {
  const change = { status: 'modified', additions: 1, deletions: 1, inScope: true };
  const recorded = (files: Record<string, unknown>[], total = files.length) =>
    ({ type: 'diff-recorded', at: 6, goalId: 'j', treeId: 'j', diff: { files: files.map((f) => ({ ...change, ...f })), total } }) as unknown as FactoryEvent;
  const manifest = (...paths: string[]) =>
    ({
      type: 'review-manifest',
      at: 5,
      goalId: 'j',
      treeId: 'j',
      manifest: { scope: [], scopeConforms: true, files: paths.map((path) => ({ ...change, path })), symbols: [], contracts: [], tests: { files: [], casesAdded: 0, casesRemoved: 0 } },
    }) as FactoryEvent;
  const states = (...events: FactoryEvent[]) => jobArtifacts([received('j', null), ...events], NOW).changes!.files.items.map((f) => [f.path, f.diff]);
  const PATCH = '@@ -1 +1 @@\n-a\n+b';

  it('is named beside each file of the manifest: there to read, cut, or why not', () => {
    const files = [{ path: 'a', patch: PATCH }, { path: 'b', patch: PATCH, cut: true }, { path: 'c', omitted: 'binary' }, { path: 'd', omitted: 'a reason from later' }, { path: 'e', patch: 7 }];
    expect(states(manifest('a', 'b', 'c', 'd', 'e'), recorded(files))).toEqual([['a', 'whole'], ['b', 'cut'], ['c', 'binary'], ['d', 'unreadable'], ['e', 'unreadable']]);
    expect(states(manifest('a', 'z'), recorded([{ path: 'a', patch: PATCH }], 2))).toEqual([['a', 'whole'], ['z', 'record-full']]);
    expect(states(manifest('a'))).toEqual([['a', null]]);
  });

  it('is the list of changed files when the work was kept, not gathered', () => {
    const { changes } = jobArtifacts([received('j', null), recorded([{ path: 'new.ts', from: 'old.ts', status: 'renamed', patch: PATCH }], 300)], NOW);
    expect(changes).toMatchObject({ files: { total: 300, items: [{ path: 'new.ts', from: 'old.ts', change: { status: 'renamed', additions: 1, deletions: 1 }, diff: 'whole' }] }, contracts: [], tests: null });
  });

  it('is read by path from the newest record, and never without end', () => {
    const events = [recorded([{ path: 'a', patch: 'old' }]), recorded([{ path: 'a', patch: PATCH }, { path: 'b', omitted: 'credential-file' }, { path: 'long', patch: '+'.repeat(1_000_000) }])];
    expect(fileDiff(events, 'a')).toEqual({ patch: PATCH, cut: false });
    expect(fileDiff(events, 'b')).toBeNull();
    expect(fileDiff(events, 'nope')).toBeNull();
    expect(fileDiff(events, 'long')).toEqual({ patch: '+'.repeat(256 * 1024), cut: true });
  });
});

describe('acceptance results', () => {
  const checklist = (criteria: unknown[]) => emitted('j/c', { artifact: { kind: 'text', text: JSON.stringify({ criteria }) } });
  const open = [received('j', null, 'deliver-intent'), received('j/c', 'j', 'author-acceptance-criteria')];
  const sheet = (...events: FactoryEvent[]) => jobArtifacts([...open, ...events], NOW).acceptance.items[0]!;

  it('reads each criterion against the latest round', () => {
    const got = sheet(
      checklist([{ id: 'a', claim: 'A', check: { script: 'test' } }, { id: 'b', claim: 'B', check: { file: 'x.ts', anchor: 'old' } }]),
      assessed('j', { passingCount: 0, criteriaTotal: 2, outcome: 'continue', diffDigest: ['unmet:a', 'unmet:b'] }),
      { type: 'criterion-amended', at: 3, goalId: 'j', criterionId: 'b', from: 'old', to: 'new', evidence: 'x.ts exports new' },
      assessed('j', { round: 1, passingCount: 1, criteriaTotal: 2, outcome: 'halt-no-progress', diffDigest: ['unmet:a'] }),
    );
    expect(got.criteria.items).toMatchObject([
      { id: 'a', check: 'the “test” script passes', result: 'unmet', amended: null },
      { id: 'b', check: 'x.ts contains “new”', result: 'met', amended: { from: 'old' } },
    ]);
    expect(got.round).toMatchObject({ number: 2, passing: 1, total: 2, passingUnlisted: 0 });
  });

  it('accounts for checks the commission declared, which no criterion lists', () => {
    const got = sheet(
      checklist([{ id: 'a', claim: 'A', check: { script: 'test' } }]),
      assessed('j', { passingCount: 3, criteriaTotal: 4, outcome: 'continue', diffDigest: ['unmet:external-fact:tax-rate'] }),
    );
    expect(got.criteria.items.map((c) => [c.id, c.result, c.check])).toEqual([['a', 'met', 'the “test” script passes'], ['external-fact:tax-rate', 'unmet', null]]);
    expect(got.round!.passingUnlisted).toBe(2);
  });

  it('holds a revision to what its pull request was delivered against, less what a reviewer overruled', () => {
    const criterion = (id: string) => ({ id, claim: `${id} holds`, check: { file: 'a.ts', anchor: id } });
    const spec = {
      pullRequest: { openedBy: 'j', url: 'https://github.com/acme/widgets/pull/42', number: 42, branch: 'tree/j', base: 'main' },
      headSha: 'a'.repeat(40),
      commissioned: { title: 'J', spec: {} },
      criteria: [criterion('short'), criterion('tested')],
      items: [{ id: 'comment-1', kind: 'comment', githubId: 1, on: 'conversation', by: 'ada', text: 'Use the long name.' }],
    };
    const { goal, ...rest } = received('r', null, 'revise-pr') as Extract<FactoryEvent, { type: 'goal-received' }>;
    const revision: FactoryEvent = { ...rest, goal: { ...goal, spec } };
    const read = (...events: FactoryEvent[]) => jobArtifacts([revision, ...events], NOW).acceptance.items[0]!;
    expect(read().criteria.items.map((c) => [c.id, c.result])).toEqual([['short', 'not-run'], ['tested', 'not-run']]);

    const written = JSON.stringify({ criteria: [criterion('long')], overruled: [{ criterion: 'short', item: 'comment-1' }] });
    const sheet = read(received('r/c', 'r', 'author-acceptance-criteria'), emitted('r/c', { artifact: { kind: 'text', text: written } }), assessed('r', { passingCount: 4, criteriaTotal: 4 }));
    expect(sheet.criteria.items.map((c) => [c.id, c.result])).toEqual([['tested', 'met'], ['long', 'met'], ['short', 'overruled']]);
    expect(sheet.round).toMatchObject({ passing: 4, passingUnlisted: 2 });
  });

  it('keeps the round when the checklist cannot be read', () => {
    const got = sheet(emitted('j/c', { artifact: { kind: 'text', text: 'sorry, no JSON' } }), assessed('j'));
    expect(got).toMatchObject({ criteria: { total: 0 }, round: { passing: 1, passingUnlisted: 1 } });
  });
});

describe('untrusted payloads', () => {
  it('passes markup through as the text it is', () => {
    const html = '<script>alert(1)</script>';
    const events = [received('j', null), emitted('j', { artifact: { kind: 'files', files: [{ path: html, content: html }] }, blockers: [html] })];
    expect(jobArtifacts(events, NOW).emissions.items[0]).toMatchObject({ blockers: [html], artifact: { files: { items: [{ path: html }] } } });
    expect(emittedBody(events, 'j', html)!.text).toBe(html);
  });

  it('reads a malformed part as absent and keeps the rest', () => {
    const odd = [
      received('j', null),
      emitted('j', { artifact: { kind: 'files', files: 'not a list' }, proof: [1, 2], learned: 7 }),
      { type: 'knowledge-written', at: 2, goalId: 'j', artifact: { repoRoot: '/r', category: 'stack' } },
      { type: 'knowledge-facts-written', at: 2, goalId: 'j', facts: { region: 'src' } },
      { type: 'review-manifest', at: 2, goalId: 'j', treeId: 'j', manifest: { scope: [], scopeConforms: true, files: [{ path: 3 }], symbols: [], contracts: ['c.ts'], tests: {} } },
      { type: 'fact-grounded', at: 2, goalId: 'j', fact: { id: 'f', claim: 'c', value: 'v', source: { url: 'javascript:alert(1)', sha256: '', retrievedAt: 1 } } },
    ] as unknown as FactoryEvent[];
    const got = jobArtifacts(odd, NOW);
    expect(got.emissions.items[0]).toMatchObject({ artifact: { kind: 'none', reason: null }, proof: [], learned: '' });
    expect(got.knowledge).toMatchObject({ artifacts: { total: 0 }, regions: { total: 0 } });
    expect(got.changes).toMatchObject({ files: { total: 0 }, contracts: ['c.ts'], tests: null });
    expect(got.lookups.facts.items).toMatchObject([{ excerpt: '', confidence: 'low' }]);
  });

  it('bounds the whole answer however large the log is', () => {
    const long = 'x'.repeat(20_000);
    const many = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));
    const events = [
      received('j', null),
      ...many(400, (i) => received(`g${i}`, 'j')),
      ...many(400, (i) => emitted(`g${i}`, { artifact: { kind: 'files', files: many(300, (k) => ({ path: `${long}/${k}`, content: '' })) }, blockers: many(100, () => long), learned: long })),
      { type: 'worktree-collected', at: 5, goalId: 'j', treeId: 't', branch: long, commits: many(5_000, () => long) } as FactoryEvent,
    ];
    const got = jobArtifacts(events, NOW);
    expect(JSON.stringify(got).length).toBeLessThan(4 * 1024 * 1024);
    expect(got.emissions.total).toBe(400);
    expect(got.emissions.items.length).toBeGreaterThan(0);
  });
});

describe('emittedBody', () => {
  const events = [received('j', null), emitted('j', { artifact: { kind: 'text', text: 'first' } }), emitted('j', { artifact: { kind: 'files', files: [{ path: 'a', content: 'A' }, { path: 'empty', content: '' }] } }, 3)];

  it('serves the latest emission, by path when it is files', () => {
    expect(emittedBody(events, 'j', 'a')).toEqual({ text: 'A', bytes: 1, truncated: false });
    expect(emittedBody(events, 'j', 'empty')).toEqual({ text: '', bytes: 0, truncated: false });
    for (const path of [undefined, 'b', '../a']) expect(emittedBody(events, 'j', path)).toBeNull();
    expect(emittedBody(events, 'nobody', 'a')).toBeNull();
  });

  it('cuts a large body and says how large it was', () => {
    const got = emittedBody([received('j', null), emitted('j', { artifact: { kind: 'text', text: 'é'.repeat(MAX_BODY_BYTES) } })], 'j', undefined)!;
    expect(got).toMatchObject({ bytes: 2 * MAX_BODY_BYTES, truncated: true });
    expect(Buffer.byteLength(got.text)).toBe(MAX_BODY_BYTES);
  });
});

describe('capped values', () => {
  it('never cuts a character in half', () => {
    expect(capText('a€€', 5)).toEqual({ text: 'a€', bytes: 7, truncated: true });
    expect(capText('a€', 4)).toEqual({ text: 'a€', bytes: 4, truncated: false });
  });

  it('counts what it leaves out, and stops at whichever limit comes first', () => {
    expect(capList([1, 2, 3], 2, (n) => n)).toEqual({ items: [1, 2], total: 3 });
    const heavy = capList(Array.from({ length: 10 }, () => 'x'.repeat(200_000)), 10, (s) => s);
    expect(heavy.total).toBe(10);
    expect(heavy.items.length).toBeLessThan(4);
  });
});
