/**
 * A repo on a stand-in for GitHub with one pull request the factory opened, and
 * workers that revise it. Git is real and goes over HTTP; the model and GitHub's
 * REST API are scripted.
 */

import { join } from 'node:path';

import type { JobCredentials } from '../../src/contract/credentials.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import type { ClaimedJob, JobRecord } from '../../src/contract/jobs.js';
import type { ReviewItem, RevisePrSpec } from '../../src/contract/pull-request.js';
import { CredentialedLink } from '../../src/credentials/credentialed-link.js';
import { withholdSecrets } from '../../src/daemon/host-secrets.js';
import { buildJobEngine } from '../../src/daemon/job-engine.js';
import { managedRuns, pinnedRuns } from '../../src/daemon/job-runs.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import type { AcceptanceCriterion } from '../../src/library/acceptance-criteria.js';
import { revisionCommission } from '../../src/pull-requests/revision-commission.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { quoteEvidence } from '../../src/triage/quoted-evidence.js';
import { ManagedWorkspaces } from '../../src/workspace/managed-workspaces.js';
import type { GitHost } from '../workspace/git-host.js';
import { heldJob } from './held-job.js';

export const REPO = 'acme/widgets';
export const PR = `https://github.com/${REPO}/pull/12`;
export const BRANCH = 'tree/limiter-0a1b2c3d';
export const TOKEN = 'ghs_JOBSECRET';
export const MODEL_KEY = 'sk-or-HOUSESECRET';
export const JOB = 'limiter-revision-1';

export const onLine = (n: number, text: string): ReviewItem => ({ id: `comment-${n}`, kind: 'comment', githubId: n, on: 'line', by: 'ada', path: 'src/limiter.ts', line: 1, text: quoteEvidence('a reviewer', text) });
export const inTalk = (n: number, text: string): ReviewItem => ({ id: `conversation-${n}`, kind: 'comment', githubId: n, on: 'conversation', by: 'ada', text: quoteEvidence('a reviewer', text) });

export const CARRIED: AcceptanceCriterion = { id: 'limits', claim: 'it limits', check: { file: 'src/limiter.ts', anchor: 'limit' } };

type Call = { name: string; args?: Record<string, unknown> };

/** What the scripted model does in one revision. */
export interface Script {
  /** The children of each round's plan, beside `update-pr`. */
  plan: 'change' | 'answer only';
  /** What the build child writes to `src/limiter.ts`. */
  writes?: string;
  /** The checklist, when the plan has an author. */
  checklist?: Record<string, unknown>;
  /** What `update-pr` calls, in turn. */
  ship: Call[];
  /** Runs as `update-pr` starts. */
  beforeShip?: () => void;
}

export interface Post {
  url: string;
  auth: string;
  body: string;
}

/** Puts the repo and its pull request in place. The first job's log says that it opened it. */
export async function openPullRequest(host: GitHost): Promise<{ store: InMemoryEventStore; head: string; main: string }> {
  const main = host.commit(REPO, { 'README.md': 'widgets\n', '.gitignore': '.corellia/\n' });
  const head = host.commit(REPO, { 'src/limiter.ts': 'export const limit = 5;\n' }, BRANCH);
  const store = new InMemoryEventStore();
  await store.append({ type: 'pr-opened', at: 1, goalId: 'limiter/ship', treeId: 'limiter-0a1b2c3d', branch: BRANCH, url: PR });
  return { store, head, main };
}

export function revision(headSha: string, items: ReviewItem[], over: Partial<RevisePrSpec> = {}, criteria = [CARRIED]) {
  const input = revisionCommission({
    record: {
      pullRequest: { openedBy: 'limiter', url: PR, number: 12, branch: BRANCH },
      openedAt: 1, standing: null, revisions: [], answers: new Map(), directed: null, allowedUsd: 0, conclusion: null,
    },
    snapshot: { base: 'main', headSha },
    items,
    origin: {
      id: 'limiter',
      title: 'Limit requests',
      spec: { description: 'Limit how many requests a client may make.' },
      scope: ['src/'],
      budget: { attempts: 3, tokens: 1_000_000, toolCalls: 200, wallClockMs: 120_000 },
    },
    held: { criteria, unmet: [] },
    leftUsd: 5,
  });
  return { ...input, spec: { ...(input.spec as RevisePrSpec), ...over } };
}

/** One worker, and all that it sent to the model and to GitHub. */
export function worker(store: InMemoryEventStore, dir: string, script: Script, options: { onPost?: (post: Post, n: number) => Promise<number | void>; name?: string; /** What GitHub says of the pull request. */ pull?: () => unknown } = {}) {
  process.env['OPENROUTER_API_KEY'] = MODEL_KEY;
  const { onPost, name = 'w1' } = options;
  const prompts: string[] = [];
  const posts: Post[] = [];
  const lines: string[] = [];
  const jobs = buildJobEngine({
    store,
    patterns: new InMemoryPatternStore(),
    host: withholdSecrets(),
    workspace: null,
    gitFor: async () => null,
    modelFetch: (async (_url: unknown, init: RequestInit) => {
      prompts.push(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: reply(String(init.body), script), finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }) as typeof fetch,
    githubFetch: async (url, init) => {
      if (init.method === undefined) return { ok: true, status: 200, json: async () => options.pull?.() ?? { state: 'open', head: { ref: BRANCH } } };
      const post = { url, auth: (init.headers as Record<string, string>)['Authorization']!, body: (JSON.parse(String(init.body)) as { body: string }).body };
      const status = (await onPost?.(post, posts.length + 1)) ?? 201;
      if (status === 201) posts.push(post);
      return { ok: status === 201, status, json: async () => (status === 201 ? { id: 900 + posts.length } : { message: 'Not Found' }) };
    },
  });
  const deps = { jobs, store, log: { scopeReads: () => {} } };
  const managed = {
    ...deps,
    workspaces: new ManagedWorkspaces({ root: join(dir, name), limits: { maxClones: 5, minFreeBytes: 1 }, log: (line: string) => lines.push(line) }),
    registered: async () => ({ githubId: null, defaultBranch: 'main', removals: 0 }),
  };
  return { prompts, posts, lines, managed: managedRuns(managed), pinned: (repoRoot: string) => pinnedRuns(repoRoot, deps) };
}

type Worker = ReturnType<typeof worker>;

const credentials = (): JobCredentials => ({ git: { token: TOKEN, expiresAt: Date.now() + 3_600_000 }, model: null });

/** Queue the job and have the worker take it, as in production. */
export async function runJob(store: InMemoryEventStore, w: Worker, input: ReturnType<typeof revision>, openJob = w.managed): Promise<JobRecord> {
  const queue = new MemoryJobQueue();
  queue.registerRepo(REPO, { orgId: 'org-1', status: 'ready' });
  await queue.register({ id: 'w1', repos: ['*'], host: 'test' });
  await queue.enqueue(input, REPO);
  const loop = new WorkerLoop({
    id: 'w1',
    repos: ['*'],
    host: 'test',
    link: new CredentialedLink({ link: queue, provider: { forJob: async () => credentials(), gitFor: async () => null }, recordKeySource: async () => {} }),
    openJob,
    store,
    log: (line) => w.lines.push(line),
  });
  await loop.tick();
  return (await queue.get(input.id))!;
}

/** Start the job on this worker with nobody to hear how it went, for a run that is to die. */
export async function startAlone(w: Worker, input: ReturnType<typeof revision>): Promise<void> {
  const queue = new MemoryJobQueue();
  queue.registerRepo(REPO, { orgId: 'org-1', status: 'ready' });
  await queue.enqueue(input, REPO);
  const claimed: ClaimedJob = (await queue.claim('w1', ['*']))!;
  const run = await w.managed({ ...claimed, credentials: credentials() }, heldJob());
  void run.listener.commission(claimed.job.input);
}

export const eventsOf = async <T extends FactoryEvent['type']>(store: InMemoryEventStore, type: T): Promise<Extract<FactoryEvent, { type: T }>[]> =>
  (await store.list({ type })) as Extract<FactoryEvent, { type: T }>[];

const DIVE = { region: 'src', facts: [{ claim: 'The limits are constants', anchors: [{ path: 'src/limiter.ts', line: 1 }], confidence: 'high' }] };

function reply(body: string, script: Script): Record<string, unknown> {
  const request = JSON.parse(body) as {
    messages: Array<{ role: string }>;
    tools?: Array<{ function: { name: string } }>;
    response_format?: { json_schema?: { name: string } };
  };
  const schema = request.response_format?.json_schema?.name;
  const tools = (request.tools ?? []).map((t) => t.function.name);
  const turn = request.messages.filter((m) => m.role === 'tool').length;
  // The engine has code that is on the default branch already looked at before anything is built on it.
  if (body.includes('goal of type \\"deep-dive-region\\"')) return { content: JSON.stringify({ kind: 'satisfy' }) };
  if (body.includes('Type: deep-dive-region')) return { content: JSON.stringify(DIVE) };
  if (tools.includes('push_branch')) {
    if (turn === 0) script.beforeShip?.();
    const next = script.ship[turn];
    return next === undefined ? { content: 'Answered the review.' } : call(next);
  }
  if (tools.includes('write_file')) {
    return turn === 0 ? call({ name: 'write_file', args: { path: 'src/limiter.ts', content: script.writes } }) : { content: `\`\`\`src/limiter.ts\n${script.writes}\`\`\`` };
  }
  if (schema === 'decision') return { content: JSON.stringify({ kind: 'split', children: childrenOf(script) }) };
  if (schema === 'verdict') return { content: JSON.stringify({ pass: true, findings: [] }) };
  return { content: JSON.stringify(script.checklist) };
}

function childrenOf({ plan, checklist }: Script): Record<string, unknown>[] {
  const child = (localId: string, type: string, dependsOn: string[]) => ({ localId, type, title: `${localId} it`, spec: { items: 'as given' }, dependsOn, scope: ['src/'], budgetShare: 0.3 });
  const author = checklist === undefined ? [] : [child('criteria', 'author-acceptance-criteria', [])];
  const build = plan === 'change' ? [child('build', 'implement', author.map((c) => c.localId))] : [];
  return [...author, ...build, child('update', 'update-pr', build.map((c) => c.localId))];
}

const call = ({ name, args = {} }: Call): Record<string, unknown> => ({
  content: null,
  tool_calls: [{ id: `c-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
