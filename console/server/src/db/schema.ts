/**
 * Drizzle definitions for the tables the control plane uses.
 *
 * The factory creates all of them (`src/substrate/pg-event-store.ts`,
 * `src/substrate/pg-worker-link.ts`); these definitions mirror them so the
 * control plane queries with types instead of SQL strings. DDL stays with the
 * factory (ADR-050), and a round-trip test keeps the mirror honest.
 *
 * - `corellia_events`: the workers' log (ADR-003). The control plane reads it and
 *   appends only what it decides itself: proposals, their outcomes, and merges it
 *   observed (ADR-055).
 * - `corellia_jobs`: the control plane inserts jobs and records answers and
 *   cancels; workers claim, park, and finish them (ADR-051). The money columns
 *   are the workers' own bookkeeping and are left out.
 * - `corellia_workers`: read only; workers register themselves.
 * - The control-plane tables (`src/substrate/control-plane-schema.ts`):
 *   the App, orgs, users, memberships, sessions, org keys, repos, envelopes, spend
 *   caps, and billing. Workers write `corellia_spend` and add to
 *   `corellia_usage_outbox`; the control plane reports what is there (ADR-063).
 */

import { bigint, bigserial, boolean, doublePrecision, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import type {
  CommissionInput,
  DeclaredCaptures,
  DeclaredScripts,
  JobBrief,
  JobKind,
  JobState,
  KeyFault,
  ModelKeySource,
} from '../factory.js';

export const corelliaEvents = pgTable('corellia_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  at: bigint('at', { mode: 'number' }).notNull(),
  goalId: text('goal_id').notNull(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  jobId: text('job_id'),
  workerId: text('worker_id'),
});

export const corelliaJobs = pgTable('corellia_jobs', {
  id: text('id').primaryKey(),
  repo: text('repo').notNull(),
  title: text('title').notNull(),
  input: jsonb('input').$type<CommissionInput>().notNull(),
  state: text('state').$type<JobState>().notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  workerId: text('worker_id'),
  affinityWorkerId: text('affinity_worker_id'),
  leaseUntil: bigint('lease_until', { mode: 'number' }),
  attempts: integer('attempts').notNull().default(0),
  brief: jsonb('brief').$type<JobBrief>(),
  answer: text('answer'),
  answeredBy: text('answered_by'),
  detail: text('detail'),
  kind: text('kind').$type<JobKind>().notNull().default('product'),
  orgId: text('org_id'),
  repoId: text('repo_id'),
  commissionedBy: text('commissioned_by'),
  commissionedById: text('commissioned_by_id'),
  keySource: text('key_source').$type<ModelKeySource>(),
  keyId: text('key_id'),
});

export const corelliaWorkers = pgTable('corellia_workers', {
  id: text('id').primaryKey(),
  repos: text('repos').array().notNull(),
  host: text('host').notNull(),
  startedAt: bigint('started_at', { mode: 'number' }).notNull(),
  lastSeenAt: bigint('last_seen_at', { mode: 'number' }).notNull(),
  currentJobId: text('current_job_id'),
});

/** An installation's standing on GitHub. */
export type OrgStatus = 'active' | 'suspended' | 'uninstalled';
export type AccountType = 'Organization' | 'User';
/** `collaborator`: outside the org, with access to some of its repos and to nothing of the org's own. */
export type OrgRole = 'collaborator' | 'member' | 'admin';
/** A user's GitHub permission on one repo; `write` and above may spend model budget. */
export type RepoPermission = 'read' | 'write' | 'admin';
/** Only a `ready` repo takes jobs. `revoked`: the installation no longer covers it. */
export type RepoStatus = 'pending' | 'ready' | 'error' | 'disabled' | 'revoked';
export type ModelProvider = 'openrouter' | 'anthropic';
/** What a key's provider last said of it. */
export type KeyStatus = 'valid' | KeyFault;
/** What GitHub says a repo is made of. */
export interface RepoStack {
  language: string | null;
}

export const corelliaGithubApp = pgTable('corellia_github_app', {
  id: integer('id').primaryKey().default(1),
  appId: text('app_id').notNull(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  ownerLogin: text('owner_login').notNull(),
  clientId: text('client_id').notNull(),
  clientSecretSealed: text('client_secret_sealed').notNull(),
  webhookSecretSealed: text('webhook_secret_sealed'),
  privateKeySealed: text('private_key_sealed').notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  ownerId: text('owner_id'),
});

export const corelliaOrgs = pgTable('corellia_orgs', {
  id: text('id').primaryKey(),
  login: text('login').notNull(),
  accountType: text('account_type').$type<AccountType>().notNull(),
  installationId: bigint('installation_id', { mode: 'number' }).notNull(),
  status: text('status').$type<OrgStatus>().notNull(),
  houseKeyAllowed: boolean('house_key_allowed').notNull().default(false),
  capUsd: doublePrecision('cap_usd'),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const corelliaUsers = pgTable('corellia_users', {
  id: text('id').primaryKey(),
  login: text('login').notNull(),
  factoryAdmin: boolean('factory_admin').notNull().default(false),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  lastSeenAt: bigint('last_seen_at', { mode: 'number' }).notNull(),
});

export const corelliaMemberships = pgTable(
  'corellia_memberships',
  {
    userId: text('user_id').notNull(),
    orgId: text('org_id').notNull(),
    role: text('role').$type<OrgRole>().notNull(),
    verifiedAt: bigint('verified_at', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.orgId] })],
);

export const corelliaRepoAccess = pgTable(
  'corellia_repo_access',
  {
    userId: text('user_id').notNull(),
    repo: text('repo').notNull(),
    repoId: text('repo_id').notNull(),
    orgId: text('org_id').notNull(),
    permission: text('permission').$type<RepoPermission>().notNull(),
    verifiedAt: bigint('verified_at', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.repo] })],
);

export const corelliaSessions = pgTable('corellia_sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  accessTokenSealed: text('access_token_sealed').notNull(),
  refreshTokenSealed: text('refresh_token_sealed'),
  accessExpiresAt: bigint('access_expires_at', { mode: 'number' }),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const corelliaOrgKeys = pgTable(
  'corellia_org_keys',
  {
    orgId: text('org_id').notNull(),
    provider: text('provider').$type<ModelProvider>().notNull(),
    keyId: text('key_id').notNull(),
    keySealed: text('key_sealed').notNull(),
    last4: text('last4').notNull(),
    label: text('label'),
    setBy: text('set_by').notNull(),
    setAt: bigint('set_at', { mode: 'number' }).notNull(),
    status: text('status').$type<KeyStatus>().notNull().default('valid'),
    checkedAt: bigint('checked_at', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.provider] })],
);

export const corelliaRepos = pgTable('corellia_repos', {
  slug: text('slug').primaryKey(),
  orgId: text('org_id').notNull(),
  enabledBy: text('enabled_by').notNull(),
  defaultBranch: text('default_branch').notNull(),
  status: text('status').$type<RepoStatus>().notNull(),
  ceilingUsd: doublePrecision('ceiling_usd'),
  stack: jsonb('stack').$type<RepoStack>(),
  lastSyncedAt: bigint('last_synced_at', { mode: 'number' }),
  lastError: text('last_error'),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  githubId: text('github_id'),
  defaultBranchPinned: boolean('default_branch_pinned').notNull().default(false),
  declaredScripts: jsonb('declared_scripts').$type<DeclaredScripts>().notNull().default({}),
  declaredCaptures: jsonb('declared_captures').$type<DeclaredCaptures>().notNull().default({}),
  configuredBy: text('configured_by'),
  configuredAt: bigint('configured_at', { mode: 'number' }),
  followPullRequests: boolean('follow_pull_requests').notNull().default(true),
});

/** Repos an admin removed, by GitHub's id. Written by the factory's `removeRepo`; workers delete clones by it. */
export const corelliaRepoRemovals = pgTable('corellia_repo_removals', {
  githubId: text('github_id').primaryKey(),
  removals: integer('removals').notNull(),
  orgId: text('org_id').notNull(),
  slug: text('slug').notNull(),
  removedBy: text('removed_by').notNull(),
  removedAt: bigint('removed_at', { mode: 'number' }).notNull(),
});

export const corelliaEnvelope = pgTable('corellia_envelope', {
  repo: text('repo').primaryKey(),
  limitUsd: doublePrecision('limit_usd').notNull(),
  spentUsd: doublePrecision('spent_usd').notNull().default(0),
  periodMs: bigint('period_ms', { mode: 'number' }),
  periodStart: bigint('period_start', { mode: 'number' }).notNull(),
});

/** What a spend cap is on: a whole org, one of its users, or what the org spends on the operator's key. */
export type CapScope = 'org' | 'user' | 'house';

/** Amounts here and below are micro-dollars. */
export const corelliaSpendCaps = pgTable(
  'corellia_spend_caps',
  {
    orgId: text('org_id').notNull(),
    scope: text('scope').$type<CapScope>().notNull(),
    userId: text('user_id').notNull().default(''),
    capMicros: bigint('cap_micros', { mode: 'number' }).notNull(),
    setBy: text('set_by').notNull(),
    setAt: bigint('set_at', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.scope, t.userId] })],
);

export const corelliaSpend = pgTable(
  'corellia_spend',
  {
    jobId: text('job_id').notNull(),
    run: integer('run').notNull(),
    orgId: text('org_id').notNull(),
    userId: text('user_id'),
    keySource: text('key_source').$type<ModelKeySource>(),
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
    countedMicros: bigint('counted_micros', { mode: 'number' }).notNull(),
    chargedMicros: bigint('charged_micros', { mode: 'number' }).notNull().default(0),
    markupBps: integer('markup_bps').notNull().default(0),
    at: bigint('at', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.run] })],
);

export const corelliaBilling = pgTable('corellia_billing', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
  markupBps: integer('markup_bps'),
  setBy: text('set_by'),
  setAt: bigint('set_at', { mode: 'number' }),
});

/** Whether an org can pay: it has no payment method, it can, or something has to be put right first. */
export type BillingStatus = 'unset' | 'ready' | 'stopped';

export const corelliaOrgBilling = pgTable('corellia_org_billing', {
  orgId: text('org_id').primaryKey(),
  reference: text('reference').notNull(),
  customerId: text('customer_id'),
  setupId: text('setup_id'),
  setupOpen: boolean('setup_open').notNull().default(false),
  subscriptionId: text('subscription_id'),
  status: text('status').$type<BillingStatus>().notNull().default('unset'),
  statusReason: text('status_reason'),
  markupBps: integer('markup_bps').notNull(),
  agreedBy: text('agreed_by').notNull(),
  agreedAt: bigint('agreed_at', { mode: 'number' }).notNull(),
  readAt: bigint('read_at', { mode: 'number' }).notNull().default(0),
});

export const corelliaUsageOutbox = pgTable('corellia_usage_outbox', {
  id: text('id').primaryKey(),
  jobId: text('job_id').notNull(),
  run: integer('run').notNull(),
  orgId: text('org_id').notNull(),
  customerId: text('customer_id').notNull(),
  amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextTryAt: bigint('next_try_at', { mode: 'number' }).notNull().default(0),
  sentAt: bigint('sent_at', { mode: 'number' }),
  reportedAt: bigint('reported_at', { mode: 'number' }),
  unconfirmedAt: bigint('unconfirmed_at', { mode: 'number' }),
  lastError: text('last_error'),
});
