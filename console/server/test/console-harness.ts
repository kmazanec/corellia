/**
 * A whole console with identity, on a throwaway Postgres schema and a fake
 * GitHub, driven the way browsers and scripts drive it.
 */

import type pg from 'pg';

import { createApp } from '../src/api/app.js';
import { StripeProvider } from '../src/billing/stripe-provider.js';
import { PgEventSource } from '../src/events/pg-event-source.js';
import { createSecretBox, ensureJobSchema, ensureControlPlaneSchema, PgEventStore, PgWorkerLink, sampleRun, type TriagePolicy } from '../src/factory.js';
import type { GitHubApp } from '../src/identity/app-registry.js';
import { Identity } from '../src/identity/identity.js';
import { originResolver } from '../src/identity/public-origin.js';
import { PgJobQueue } from '../src/jobs/pg-job-queue.js';
import type { PgProposalQueue } from '../src/proposals/pg-proposal-queue.js';
import { PullRequestDirections } from '../src/pull-requests/pull-request-directions.js';
import type { PullRequestFollower } from '../src/pull-requests/pull-request-follower.js';
import { ReadModel } from '../src/read-model/read-model.js';
import type { FindingChannel } from '../src/signals/finding-channel.js';
import type { GitHubSignals } from '../src/signals/github-signals.js';
import { openProposals } from '../src/signals/open-proposals.js';
import { APP, FakeGitHub } from './fake-github.js';
import { FakeModelProviders } from './fake-model-providers.js';
import { FakeStripe, STRIPE } from './fake-stripe.js';
import { isolatedPool } from './pg-schema.js';

export const DB_URL = process.env['DATABASE_URL'];
export const ORIGIN = 'https://corellia.test';
export const TOKEN = 'operator-token';
export const SECRET_KEY = 'a'.repeat(64);
export const MINUTE = 60_000;

type App = ReturnType<typeof createApp>;

/** A browser: keeps cookies, sends `Origin` on changes, follows nothing on its own. */
export class Browser {
  readonly jar = new Map<string, string>();
  readonly #app: App;

  constructor(app: App) {
    this.#app = app;
  }

  async request(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
    const method = init.method ?? 'GET';
    const res = await this.#app.request(path.replace(ORIGIN, ''), {
      method,
      headers: {
        ...(this.jar.size > 0 ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...(method === 'GET' ? {} : { origin: ORIGIN }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (value === '' || /max-age=0/i.test(line)) this.jar.delete(name!);
      else this.jar.set(name!, value!);
    }
    return res;
  }

  async json<T = Record<string, unknown>>(path: string): Promise<T> {
    return (await this.request(path)).json() as Promise<T>;
  }

  get sessionCookie(): string | undefined {
    return this.jar.get('__Host-corellia-session');
  }
}

export interface ConsoleHarness {
  pool: pg.Pool;
  github: FakeGitHub;
  providers: FakeModelProviders;
  stripe: FakeStripe;
  identity: Identity;
  model: ReadModel;
  link: PgWorkerLink;
  queue: PgJobQueue;
  proposals: PgProposalQueue;
  signals: GitHubSignals;
  pullRequests: PullRequestFollower;
  findings: FindingChannel;
  store: PgEventStore;
  app: App;
  browser(): Browser;
  /** A browser that has completed the whole sign-in as `login`. */
  signIn(login: string, browser?: Browser): Promise<Browser>;
  /** A request carrying the operator token. */
  operator(path: string, init?: { method?: string; body?: unknown }): Promise<Response>;
  /** Queue a job for an org, as an earlier commission would have. */
  job(id: string, repo: string, orgId: string | null, opts?: { withEvents?: boolean }): Promise<void>;
  /** Enable a repo and let its org use the operator's model key, so it takes commissions. */
  ready(repo: string): Promise<void>;
  /** Deliver a webhook signed with the App's secret, or with the headers given. */
  deliver(event: string, payload: unknown, headers?: Record<string, string>): Promise<Response>;
  advance(ms: number): void;
  now(): number;
  /** Waiting takes no time here: the clock is put forward instead. */
  wait(ms: number): Promise<void>;
  close(): Promise<void>;
}

export async function openConsole(
  label: string,
  opts: { envApp?: GitHubApp | null; recheckMs?: number; policy?: TriagePolicy; billing?: boolean } = {},
): Promise<ConsoleHarness> {
  const { pool, drop } = await isolatedPool(DB_URL!, label);
  const store = new PgEventStore(pool);
  await store.ensureSchema();
  await ensureJobSchema(pool);
  await ensureControlPlaneSchema(pool);

  let skew = 0;
  const now = () => Date.now() + skew;
  const github = new FakeGitHub(now);
  const providers = new FakeModelProviders();
  const stripe = new FakeStripe(now);
  const identity = new Identity({
    pool,
    box: createSecretBox(SECRET_KEY),
    originOf: originResolver(ORIGIN),
    envApp: opts.envApp === undefined ? APP : opts.envApp,
    fetchImpl: (input, init) => (providers.answersFor(String(input)) ? providers : github).fetch(input, init),
    billingProvider: opts.billing ? new StripeProvider(STRIPE, { fetchImpl: stripe.fetch, now }) : null,
    now,
  });
  await identity.announceBilling();
  const queue = new PgJobQueue(pool);
  const model = new ReadModel(new PgEventSource(pool), queue, identity.repos);
  await model.sync();
  const advance = (ms: number): void => {
    skew += ms;
  };
  const wait = async (ms: number): Promise<void> => advance(ms);
  const { proposals, findings, github: signals, pullRequests } = openProposals({ pool, identity, now, wait, ...(opts.policy ? { policy: opts.policy } : {}) });
  const directions = new PullRequestDirections({ pool, lookAgain: (url) => pullRequests?.lookAt(url), now });
  const app = createApp({ model, token: TOKEN, queue, identity, proposals, signals, pullRequests, directions, now, ...(opts.recheckMs === undefined ? {} : { recheckMs: opts.recheckMs }) });

  const signIn = async (login: string, browser = new Browser(app)) => {
    const leave = await browser.request('/api/auth/login');
    await browser.request(github.approve(leave.headers.get('location')!, github.user(login)));
    return browser;
  };

  return {
    pool,
    github,
    providers,
    stripe,
    identity,
    model,
    link: new PgWorkerLink(pool, { now }),
    queue,
    proposals,
    signals: signals!,
    pullRequests: pullRequests!,
    findings,
    store,
    app,
    browser: () => new Browser(app),
    signIn,
    operator: async (path, init = {}) =>
      app.request(path, {
        method: init.method ?? 'GET',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    job: async (id, repo, orgId, { withEvents = false } = {}) => {
      const input = { id, title: `Job ${id}`, spec: { description: 'x' }, scope: [`src/${id}`], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, intent: 'production' as const };
      await queue.enqueue(input, repo, orgId === null ? {} : { orgId, repoId: String(github.repo(repo).id) });
      if (withEvents) for (const e of sampleRun({ jobId: id, title: `Job ${id}`, startAt: 1, outcome: 'running' })) await store.append(e);
      await model.sync();
    },
    ready: async (repo) => {
      const org = (await identity.installations.covering(repo))!;
      await identity.modelKeys.allowHouseKey(org.id, true);
      await identity.repos.enable(org, repo, 'setup');
      await model.sync();
    },
    deliver: async (event, payload, headers) => {
      const body = JSON.stringify(payload);
      return app.request('/api/github/webhook', { method: 'POST', body, headers: headers ?? github.sign(event, body) });
    },
    advance,
    now,
    wait,
    close: async () => {
      await pullRequests?.stop();
      await drop();
    },
  };
}
