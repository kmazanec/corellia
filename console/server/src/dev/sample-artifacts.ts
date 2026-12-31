/**
 * Dress a {@link sampleRun} with what a real tree leaves behind, so the artifact
 * browser has something to browse without a model: acceptance criteria with a
 * round's results, files, knowledge, lookups, a branch, and a pull request.
 *
 * It stays out of the simulated engine, whose events go to a shared log where
 * other parts of the factory act on a pull request or a branch they read about.
 */

import type { FactoryEvent, Goal } from '../factory.js';

type Received = Extract<FactoryEvent, { type: 'goal-received' }>;
type Report = Extract<FactoryEvent, { type: 'emitted' }>['report'];

const SHA = '4f1c9a7be02d53186c0f9d2e7a41b8c65d3e9f10';
const SCOPE = ['src/ingress/', 'tests/ingress/', 'README.md'];
const BRANCH_COMMITS = ['9b1d3c5e7f90214365870a1b2c3d4e5f60718293', 'c0ffee1234567890abcdef1234567890abcdef12'];
const SOURCE = 'https://www.rfc-editor.org/rfc/rfc6585.html';

const CRITERIA = [
  { id: 'limit-returns-429', claim: 'A caller over the limit is refused with 429 and a Retry-After header.', check: { script: 'test' } },
  { id: 'limit-is-per-key', claim: 'The limit is counted per API key, not per address.', check: { file: 'src/ingress/rate-limit.ts', anchor: 'bucketFor' } },
  { id: 'types-hold', claim: 'The project typechecks.', check: { script: 'typecheck' } },
  { id: 'readme-names-the-limit', claim: 'The README says what the limit is and how to raise it.', check: { file: 'README.md', anchor: 'RATE_LIMIT_PER_MINUTE' } },
];

/** The same run, with artifacts. A run that has not finished gets only what it would have by then. */
export function withArtifacts(run: readonly FactoryEvent[]): FactoryEvent[] {
  const root = run.find((e): e is Received => e.type === 'goal-received' && e.goal.parentId === null);
  if (!root) return [...run];
  const branch = `tree/${root.goalId}`;
  let modules = 0;
  return run.flatMap((e): FactoryEvent[] => {
    if (e === root) return [e, ...opening(root, branch)];
    if (e.type !== 'emitted') return [e];
    if (e.goalId !== root.goalId) return [{ ...e, report: { ...e.report, ...moduleReport(modules++) } }];
    const met = e.report.blockers.length === 0;
    return [...closing(root.goalId, e.at, branch, met), { ...e, report: { ...e.report, ...ROOT_REPORT } }];
  });
}

/** What happens before any module is built: a worktree, and the checklist the job is held to. */
function opening({ goal, goalId, at }: Received, branch: string): FactoryEvent[] {
  const author: Goal = { ...goal, id: `${goalId}/criteria`, type: 'author-acceptance-criteria', parentId: goalId, title: 'Acceptance criteria' };
  return [
    { type: 'worktree-created', at, goalId, treeId: goalId, branch, path: `/srv/corellia/worktrees/${goalId}` },
    { type: 'round-started', at, goalId, round: 0, spentUsd: 0, roundWallClockMs: goal.budget.wallClockMs },
    { type: 'goal-received', at, goalId: author.id, goal: author },
    { type: 'emitted', at, goalId: author.id, report: report({ artifact: { kind: 'text', text: JSON.stringify({ criteria: CRITERIA }, null, 2) } }) },
    { type: 'knowledge-checked', at, goalId, repoRoot: '/srv/repo', category: 'stack', sha: SHA, outcome: 'fresh', checkpoint: 'split' },
    {
      type: 'knowledge-written',
      at,
      goalId,
      artifact: {
        repoRoot: '/srv/repo',
        category: 'architecture',
        generatedAtSha: SHA,
        confidence: 'high',
        status: 'trusted',
        summary: 'Webhooks enter through src/ingress/server.ts, which hands each verified body to a queue. Nothing downstream reads the request.',
        pointers: [
          { path: 'src/ingress/server.ts', line: 41, note: 'the one place a request is accepted' },
          { path: 'src/ingress/verify.ts', note: 'signature check, before any parsing' },
        ],
      },
    },
  ];
}

/** What happens once every module is in: the round is assessed and the tree collected. */
function closing(goalId: string, at: number, branch: string, met: boolean): FactoryEvent[] {
  const unmet = met ? [] : ['unmet:readme-names-the-limit'];
  const collected: FactoryEvent[] = [
    { type: 'files-touched', at, goalId, scope: SCOPE, files: MODULE_FILES.flat().map(({ path }) => ({ path, inScope: true })) },
    { type: 'worktree-collected', at, goalId, treeId: goalId, branch, commits: BRANCH_COMMITS },
    { type: 'review-manifest', at, goalId, treeId: goalId, manifest: MANIFEST },
    { type: 'diff-recorded', at, goalId, treeId: goalId, diff: DIFF },
    { type: 'branch-pushed', at, goalId, treeId: goalId, branch, remote: 'origin' },
    { type: 'pr-opened', at, goalId, treeId: goalId, branch, url: 'https://github.com/acme/widgets/pull/42' },
  ];
  return [
    {
      type: 'fact-grounded',
      at,
      goalId,
      fact: {
        id: 'http-429-retry-after',
        claim: 'A 429 response may carry a Retry-After header saying how long to wait.',
        value: 'Retry-After',
        source: { url: SOURCE, sha256: 'ab'.repeat(32), retrievedAt: at, excerpt: 'MAY include a Retry-After header indicating how long to wait before making a new request.' },
        confidence: 'high',
      },
    },
    { type: 'criterion-amended', at, goalId, criterionId: 'limit-is-per-key', from: 'keyFor', to: 'bucketFor', evidence: 'src/ingress/rate-limit.ts exports bucketFor' },
    {
      type: 'round-assessed',
      at,
      goalId,
      round: 0,
      passingCount: CRITERIA.length - unmet.length,
      criteriaTotal: CRITERIA.length,
      judgeVerdict: { pass: met, findings: met ? [] : [{ title: 'The README does not mention the limit', dimension: 'spec', severity: 'medium', gating: true }] },
      outcome: met ? 'done' : 'halt-no-progress',
      diffDigest: unmet,
    },
    ...(met
      ? collected
      : [
          { type: 'diff-recorded', at, goalId, treeId: goalId, diff: DIFF } as const,
          { type: 'worktree-preserved', at, goalId, treeId: goalId, branch, path: `/srv/corellia/worktrees/${goalId}`, reason: 'tree blocked: an acceptance criterion is not met' } as const,
        ]),
  ];
}

interface ModuleFile {
  path: string;
  content: string;
}

const MODULE_FILES: ModuleFile[][] = [
  [
    {
      path: 'src/ingress/rate-limit.ts',
      content:
        "/** A token bucket for each API key. */\nexport function bucketFor(key: string): Bucket {\n  const bucket = buckets.get(key) ?? { tokens: LIMIT, refilledAt: now() };\n  buckets.set(key, bucket);\n  return refill(bucket);\n}\n",
    },
  ],
  [{ path: 'src/ingress/server.ts', content: "if (!take(bucketFor(key))) {\n  return new Response('<h1>Too many requests</h1>', { status: 429, headers: { 'Retry-After': '60' } });\n}\n" }],
  [
    { path: 'tests/ingress/rate-limit.test.ts', content: "it('refuses the 61st call in a minute', async () => {\n  for (let i = 0; i < 60; i++) expect((await call()).status).toBe(200);\n  expect((await call()).status).toBe(429);\n});\n" },
    { path: 'README.md', content: '`RATE_LIMIT_PER_MINUTE` sets how many webhooks one key may send a minute (default 60).\n' },
  ],
];

const LEARNED = [
  'Each key gets its own bucket, refilled as it is read, so an idle key costs nothing.',
  'The check sits after the signature check: an unsigned caller never reaches a bucket.',
  'The clock is injected, so the tests run a minute of traffic in a few milliseconds.',
];

const [LIMITER, SERVER, LIMITER_TEST, README] = MODULE_FILES.flat() as [ModuleFile, ModuleFile, ModuleFile, ModuleFile];

const CHANGED = [
  { path: LIMITER.path, status: 'added' as const, additions: 6, deletions: 0, inScope: true, patch: addedWhole(LIMITER.content) },
  {
    path: SERVER.path,
    status: 'modified' as const,
    additions: 5,
    deletions: 2,
    inScope: true,
    patch: `@@ -39,7 +39,10 @@
 export async function accept(request: Request): Promise<Response> {
   const body = await request.text();
-  if (!verify(body, request.headers)) return refuse();
-  await queue.put(body);
+  const key = verify(body, request.headers);
+  if (key === null) return refuse();
+  if (!take(bucketFor(key))) {
+    return new Response('<h1>Too many requests</h1>', { status: 429, headers: { 'Retry-After': '60' } });
+  }
   return new Response(null, { status: 202 });
 }
 `,
  },
  { path: LIMITER_TEST.path, status: 'added' as const, additions: 4, deletions: 0, inScope: true, patch: addedWhole(LIMITER_TEST.content) },
  {
    path: README.path,
    status: 'modified' as const,
    additions: 1,
    deletions: 1,
    inScope: true,
    patch: `@@ -18,3 +18,3 @@\n ## Settings\n \n-Every webhook with a good signature is accepted.\n+${README.content.trimEnd()}`,
  },
];

const DIFF = { files: CHANGED, total: CHANGED.length };

const MANIFEST = {
  scope: SCOPE,
  scopeConforms: true,
  files: CHANGED.map(({ patch: _patch, ...file }) => file),
  symbols: [{ path: 'src/ingress/rate-limit.ts', added: ['bucketFor'], removed: [], changed: [] }],
  contracts: ['src/ingress/server.ts'],
  tests: { files: ['tests/ingress/rate-limit.test.ts'], casesAdded: 4, casesRemoved: 0 },
};

const ROOT_REPORT: Partial<Report> = {
  learned: 'The ingress now refuses a key that sends too many webhooks. Its queue and everything after it are untouched.',
  findings: ['The signature check reads the whole body into memory before it looks at its size.'],
};

function moduleReport(index: number): Partial<Report> {
  const files = MODULE_FILES[index % MODULE_FILES.length]!;
  return { artifact: { kind: 'files', files }, proof: ['npm run test: passed'], learned: LEARNED[index % LEARNED.length]! };
}

/** The diff of a file that was not there before. */
function addedWhole(content: string): string {
  const lines = content.trimEnd().split('\n');
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n');
}

function report(parts: Partial<Report>): Report {
  return { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '', ...parts };
}
