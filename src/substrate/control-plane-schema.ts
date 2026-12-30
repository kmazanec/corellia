/**
 * The control plane's tables: who may use the factory, on which repos, paid for
 * by whose key.
 *
 * The factory owns all DDL (ADR-050); the console mirrors these definitions in
 * Drizzle and writes most of the rows, and workers read the ones a claim
 * depends on. No column here holds a secret in the clear: `*_sealed` columns are
 * {@link SecretBox} ciphertexts bound to the context given beside each.
 */

import type pg from 'pg';

import { applySchema, columnExists } from './apply-schema.js';

/** SQL for the id of the user last seen with the login in `column`, or null. A login given up on GitHub can be on record for two. */
export const userWithLogin = (column: string): string =>
  `(SELECT u.id FROM corellia_users u WHERE lower(u.login) = lower(${column}) ORDER BY u.last_seen_at DESC LIMIT 1)`;

const CONTROL_PLANE_DDL = [
  // The one GitHub App this deployment acts as. Seal contexts:
  // `github-app:client-secret`, `github-app:webhook-secret`, `github-app:private-key`.
  `CREATE TABLE IF NOT EXISTS corellia_github_app (
     id                    integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
     app_id                text    NOT NULL,
     slug                  text    NOT NULL,
     name                  text    NOT NULL,
     owner_login           text    NOT NULL,
     client_id             text    NOT NULL,
     client_secret_sealed  text    NOT NULL,
     webhook_secret_sealed text,
     private_key_sealed    text    NOT NULL,
     created_at            bigint  NOT NULL
   )`,
  // The GitHub account id of whoever owns the App: the operator's own org.
  `ALTER TABLE corellia_github_app ADD COLUMN IF NOT EXISTS owner_id text`,
  // One org per App installation; `id` is the GitHub account id as text.
  `CREATE TABLE IF NOT EXISTS corellia_orgs (
     id                text    PRIMARY KEY,
     login             text    NOT NULL,
     account_type      text    NOT NULL,
     installation_id   bigint  NOT NULL,
     status            text    NOT NULL,
     house_key_allowed boolean NOT NULL DEFAULT false,
     cap_usd           double precision,
     created_at        bigint  NOT NULL,
     updated_at        bigint  NOT NULL
   )`,
  // `id` is the GitHub user id as text.
  `CREATE TABLE IF NOT EXISTS corellia_users (
     id            text    PRIMARY KEY,
     login         text    NOT NULL,
     factory_admin boolean NOT NULL DEFAULT false,
     created_at    bigint  NOT NULL,
     last_seen_at  bigint  NOT NULL
   )`,
  // Caches of GitHub facts, never grants: `verified_at` bounds their use.
  `CREATE TABLE IF NOT EXISTS corellia_memberships (
     user_id     text   NOT NULL,
     org_id      text   NOT NULL,
     role        text   NOT NULL,
     verified_at bigint NOT NULL,
     PRIMARY KEY (user_id, org_id)
   )`,
  `CREATE TABLE IF NOT EXISTS corellia_repo_access (
     user_id     text   NOT NULL,
     repo        text   NOT NULL,
     org_id      text   NOT NULL,
     permission  text   NOT NULL,
     verified_at bigint NOT NULL,
     PRIMARY KEY (user_id, repo)
   )`,
  // GitHub's id for the repo: the repo itself, where `repo` is the name it had. A
  // copy made without ids is dropped, and its users' access is read from GitHub again.
  `DO $$ BEGIN
     IF NOT ${columnExists('corellia_repo_access', 'repo_id')} THEN
       DELETE FROM corellia_repo_access;
       ALTER TABLE corellia_repo_access ADD COLUMN repo_id text NOT NULL;
       UPDATE corellia_memberships SET verified_at = 0;
     END IF;
   END $$`,
  // `id` is the sha256 of the cookie value. Seal contexts:
  // `session:<id>:access`, `session:<id>:refresh`.
  `CREATE TABLE IF NOT EXISTS corellia_sessions (
     id                    text   PRIMARY KEY,
     user_id               text   NOT NULL,
     access_token_sealed   text   NOT NULL,
     refresh_token_sealed  text,
     access_expires_at     bigint,
     created_at            bigint NOT NULL,
     expires_at            bigint NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS corellia_sessions_user ON corellia_sessions (user_id)`,
  // Seal context: `org-key:<org_id>:<provider>`.
  `CREATE TABLE IF NOT EXISTS corellia_org_keys (
     org_id     text   NOT NULL,
     provider   text   NOT NULL,
     key_id     text   NOT NULL,
     key_sealed text   NOT NULL,
     last4      text   NOT NULL,
     label      text,
     set_by     text   NOT NULL,
     set_at     bigint NOT NULL,
     PRIMARY KEY (org_id, provider)
   )`,
  // What the provider last said of the key: `valid`, or the fault it found
  // (`invalid`, `out-of-credit`, `forbidden`), and when it was asked.
  `ALTER TABLE corellia_org_keys
     ADD COLUMN IF NOT EXISTS status     text   NOT NULL DEFAULT 'valid',
     ADD COLUMN IF NOT EXISTS checked_at bigint NOT NULL DEFAULT 0`,
  // The repos the factory works on. `slug` is `owner/name`, the key jobs use.
  `CREATE TABLE IF NOT EXISTS corellia_repos (
     slug           text   PRIMARY KEY,
     org_id         text   NOT NULL,
     enabled_by     text   NOT NULL,
     default_branch text   NOT NULL,
     status         text   NOT NULL,
     ceiling_usd    double precision,
     stack          jsonb,
     last_synced_at bigint,
     last_error     text,
     created_at     bigint NOT NULL,
     updated_at     bigint NOT NULL
   )`,
  // `github_id` is what a repo keeps when it is renamed. Declared scripts and
  // captures are what the repo's jobs may run (ADR-016, ADR-042), and
  // `configured_by` is who last chose any of a repo's settings.
  `ALTER TABLE corellia_repos
     ADD COLUMN IF NOT EXISTS github_id             text,
     ADD COLUMN IF NOT EXISTS default_branch_pinned boolean NOT NULL DEFAULT false,
     ADD COLUMN IF NOT EXISTS declared_scripts      jsonb   NOT NULL DEFAULT '{}',
     ADD COLUMN IF NOT EXISTS declared_captures     jsonb   NOT NULL DEFAULT '{}',
     ADD COLUMN IF NOT EXISTS configured_by         text,
     ADD COLUMN IF NOT EXISTS configured_at         bigint`,
  `CREATE INDEX IF NOT EXISTS corellia_repos_org ON corellia_repos (org_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS corellia_repos_github_id ON corellia_repos (github_id)`,
  // Repos an admin has removed, by GitHub's id: how many times, and the last
  // removal. The row outlives a new registration. Workers delete the clones made
  // before the last removal by it (ADR-064), and by nothing weaker than it.
  `CREATE TABLE IF NOT EXISTS corellia_repo_removals (
     github_id  text    PRIMARY KEY,
     removals   integer NOT NULL,
     org_id     text    NOT NULL,
     slug       text    NOT NULL,
     removed_by text    NOT NULL,
     removed_at bigint  NOT NULL
   )`,
  // The standing improvement envelope per repo (ADR-027): a dollar limit per period.
  `CREATE TABLE IF NOT EXISTS corellia_envelope (
     repo         text   PRIMARY KEY,
     limit_usd    double precision NOT NULL,
     spent_usd    double precision NOT NULL DEFAULT 0,
     period_ms    bigint,
     period_start bigint NOT NULL
   )`,
  // Spend caps per calendar month (ADR-063), in micro-dollars, as is every other
  // `*_micros` column. `scope` is `org`, `user` (then `user_id` is whose, else
  // empty), or `house`: what the org may spend on the operator's key, which only a
  // factory admin sets.
  `CREATE TABLE IF NOT EXISTS corellia_spend_caps (
     org_id     text   NOT NULL,
     scope      text   NOT NULL,
     user_id    text   NOT NULL DEFAULT '',
     cap_micros bigint NOT NULL CHECK (cap_micros >= 0),
     set_by     text   NOT NULL,
     set_at     bigint NOT NULL,
     PRIMARY KEY (org_id, scope, user_id)
   )`,
  // What each run of an org's job spent, written when the run stops. `run` counts
  // the job's settled runs, and `user_id` is who commissioned it. `cost_micros` is
  // the provider's price, `counted_micros` what counts against the org's caps,
  // `charged_micros` what the org is billed.
  `CREATE TABLE IF NOT EXISTS corellia_spend (
     job_id         text    NOT NULL,
     run            integer NOT NULL,
     org_id         text    NOT NULL,
     user_id        text,
     key_source     text,
     cost_micros    bigint  NOT NULL,
     counted_micros bigint  NOT NULL,
     charged_micros bigint  NOT NULL DEFAULT 0,
     markup_bps     integer NOT NULL DEFAULT 0,
     at             bigint  NOT NULL,
     PRIMARY KEY (job_id, run)
   )`,
  `CREATE INDEX IF NOT EXISTS corellia_spend_org ON corellia_spend (org_id, at)`,
  // Caps and spend recorded by login go to the user who has that login. A cap on a
  // login no user on record has is dropped, since it could bind nobody.
  `DO $$ BEGIN
     IF ${columnExists('corellia_spend_caps', 'login')} THEN
       ALTER TABLE corellia_spend ADD COLUMN user_id text;
       UPDATE corellia_spend s SET user_id = ${userWithLogin('s.login')};
       ALTER TABLE corellia_spend DROP COLUMN login;
       ALTER TABLE corellia_spend_caps ADD COLUMN user_id text;
       UPDATE corellia_spend_caps c SET user_id = CASE WHEN scope = 'user' THEN ${userWithLogin('c.login')} ELSE '' END;
       DELETE FROM corellia_spend_caps WHERE user_id IS NULL;
       ALTER TABLE corellia_spend_caps DROP COLUMN login, ALTER COLUMN user_id SET DEFAULT '', ADD PRIMARY KEY (org_id, scope, user_id);
     END IF;
   END $$`,
  // Whether this deployment bills orgs, which only the control plane's host can
  // say, and the markup a factory admin offers them.
  `CREATE TABLE IF NOT EXISTS corellia_billing (
     id         integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
     enabled    boolean NOT NULL DEFAULT false,
     markup_bps integer CHECK (markup_bps >= 0),
     set_by     text,
     set_at     bigint
   )`,
  // An org's account with the billing provider, as last read from it at
  // `read_at`, and the markup the org agreed to. `reference` names the account in
  // requests that must not create it twice; `setup_id` is the last payment-method
  // form the org was sent to.
  `CREATE TABLE IF NOT EXISTS corellia_org_billing (
     org_id          text    PRIMARY KEY,
     reference       text    NOT NULL,
     customer_id     text,
     setup_id        text,
     setup_open      boolean NOT NULL DEFAULT false,
     subscription_id text,
     status          text    NOT NULL DEFAULT 'unset',
     status_reason   text,
     markup_bps      integer NOT NULL,
     agreed_by       text    NOT NULL,
     agreed_at       bigint  NOT NULL,
     read_at         bigint  NOT NULL DEFAULT 0
   )`,
  `CREATE INDEX IF NOT EXISTS corellia_org_billing_customer ON corellia_org_billing (customer_id)`,
  // Usage owed to the billing provider: one row per charged run, written with its
  // `corellia_spend` row. `id` is the identifier the provider tells repeats by.
  // `sent_at` is the first send whose outcome is not known; `unconfirmed_at` is
  // set when that is too long ago to send again without risking a second charge.
  `CREATE TABLE IF NOT EXISTS corellia_usage_outbox (
     id             text    PRIMARY KEY,
     job_id         text    NOT NULL,
     run            integer NOT NULL,
     org_id         text    NOT NULL,
     customer_id    text    NOT NULL,
     amount_micros  bigint  NOT NULL CHECK (amount_micros > 0),
     created_at     bigint  NOT NULL,
     attempts       integer NOT NULL DEFAULT 0,
     next_try_at    bigint  NOT NULL DEFAULT 0,
     sent_at        bigint,
     reported_at    bigint,
     unconfirmed_at bigint,
     last_error     text,
     UNIQUE (job_id, run)
   )`,
  `CREATE INDEX IF NOT EXISTS corellia_usage_outbox_pending ON corellia_usage_outbox (next_try_at)
     WHERE reported_at IS NULL AND unconfirmed_at IS NULL`,
];

/** Create the tables. Idempotent; every process may run it at start, at the same time. */
export function ensureControlPlaneSchema(pool: pg.Pool): Promise<void> {
  return applySchema(pool, CONTROL_PLANE_DDL);
}
