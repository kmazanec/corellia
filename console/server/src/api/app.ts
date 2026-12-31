/**
 * The control plane's HTTP app.
 *
 * Routes come in two groups. The open ones run before authentication: health, the
 * OpenAPI document, `/me`, and the steps a browser or GitHub takes without a
 * session, each of which proves itself another way. Everything registered after
 * `authenticate` has a caller and a body no larger than any request needs, so a
 * route added there is closed to strangers without having to ask.
 */

import { OpenAPIHono } from '@hono/zod-openapi';
import { Hono } from 'hono';

import type { JobQueue } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { ReadModel } from '../read-model/read-model.js';
import type { PullRequestDirections } from '../pull-requests/pull-request-directions.js';
import type { PullRequestFollower } from '../pull-requests/pull-request-follower.js';
import type { GitHubSignals } from '../signals/github-signals.js';
import { artifactsRoutes } from './artifacts-routes.js';
import { authenticate, identifier, type ApiEnv } from './auth.js';
import { billingRoutes } from './billing-routes.js';
import { billingWebhookRoutes } from './billing-webhook-routes.js';
import { commandRoutes } from './commands-routes.js';
import { fleetRoutes } from './fleet-routes.js';
import { githubRoutes } from './github-routes.js';
import { jobKeyRoutes } from './job-key-routes.js';
import { jobsRoutes } from './jobs-routes.js';
import { limitBody } from './limits.js';
import { meRoutes } from './me-routes.js';
import { modelKeyRoutes } from './model-key-routes.js';
import { orgsRoutes } from './orgs-routes.js';
import { proposalsRoutes } from './proposals-routes.js';
import { pullRequestRoutes } from './pull-request-routes.js';
import { repoRoutes } from './repo-routes.js';
import { signInRoutes, signOutRoutes } from './session-routes.js';
import { setupCallbackRoutes, setupRoutes } from './setup-routes.js';
import { spendRoutes } from './spend-routes.js';
import { statsRoutes } from './stats-routes.js';
import { streamRoutes, type StreamOptions } from './streams.js';
import { onUnexpected } from './unexpected.js';

export interface AppDeps extends StreamOptions {
  model: ReadModel;
  token: string;
  /** The job queue; absent when the control plane only reads a local log. */
  queue?: JobQueue;
  /** GitHub sign-in and access; absent when the host has no database or sealing key. */
  identity?: Identity | undefined;
  /** Work waiting for a person; absent when there is no database. */
  proposals?: PgProposalQueue | undefined;
  /** What webhooks about merges, CI, and issues lead to; absent without identity. */
  signals?: GitHubSignals | undefined;
  /** What webhooks about the factory's pull requests lead to; absent without identity. */
  pullRequests?: PullRequestFollower | undefined;
  /** What people tell the factory about its pull requests; absent when there is no database. */
  directions?: PullRequestDirections | undefined;
}

export function createApp({ model, token, queue, identity, proposals, signals, pullRequests, directions, now = Date.now, ...stream }: AppDeps) {
  const identify = identifier({ token, identity });
  const api = new OpenAPIHono<ApiEnv>();
  api.onError(onUnexpected);
  api.openAPIRegistry.registerComponent('securitySchemes', 'operatorToken', { type: 'http', scheme: 'bearer' });
  api.openAPIRegistry.registerComponent('securitySchemes', 'session', { type: 'apiKey', in: 'cookie', name: '__Host-corellia-session' });
  api.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Corellia control plane', version: '0.3.0' },
    security: [{ operatorToken: [] }, { session: [] }],
  });

  const routes = api
    .get('/health', async (c) => {
      // The cursor counts every org's events, so it is public only while there are no orgs.
      const shared = await hasApp(identity);
      return c.json({ ok: true, ...(shared ? {} : { cursor: model.cursor }), queue: queue !== undefined });
    })
    .route('/', meRoutes(identify, identity))
    .route('/', signInRoutes(identity))
    .route('/', setupCallbackRoutes(identity))
    .route('/', githubRoutes(identify, identity, signals, pullRequests))
    .route('/', billingWebhookRoutes(identity))
    .use('*', authenticate(identify, identity))
    .use('*', limitBody)
    .route('/', signOutRoutes(identity))
    .route('/', setupRoutes(identity))
    .route('/', orgsRoutes(identity))
    .route('/', modelKeyRoutes(identity))
    .route('/', spendRoutes(identity, now))
    .route('/', billingRoutes(identity))
    .route('/', repoRoutes(model, identity))
    .route('/', jobsRoutes(model))
    .route('/', jobKeyRoutes(model, identity))
    .route('/', artifactsRoutes(model, now))
    .route('/', statsRoutes(model, now))
    .route('/', commandRoutes(model, queue, identity))
    .route('/', proposalsRoutes(model, proposals))
    .route('/', pullRequestRoutes(model, directions))
    .route('/', fleetRoutes(model, now))
    .route('/', streamRoutes(model, { now, ...stream }));

  return new Hono().route('/api', routes);
}

/** Whether orgs may exist. An unreadable database counts as yes, and does not fail the health check. */
async function hasApp(identity: Identity | undefined): Promise<boolean> {
  if (identity === undefined) return false;
  return identity.apps.current().then((app) => app !== null, () => true);
}

export type AppType = ReturnType<typeof createApp>;
