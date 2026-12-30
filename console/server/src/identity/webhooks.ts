/**
 * GitHub's webhooks: the prompt version of what re-verification finds anyway.
 *
 * A delivery is trusted to say that something changed, never what is now true.
 * Handling one expires cached access and reads the installation and its enabled
 * repos again from GitHub, so a delivery that arrives twice, late, or as a
 * replay of an old one leaves the same result as one that arrives once. The
 * single fact taken from a payload is a loss of access, and only while GitHub
 * cannot be asked.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { RepoRegistry } from '../settings/repo-registry.js';
import type { AccessDirectory } from './access-directory.js';
import type { Installations } from './installations.js';
import type { Sessions } from './sessions.js';

/** Whether `header` (`X-Hub-Signature-256`) signs exactly these bytes with `secret`. */
export function isSignedBy(secret: string, body: Uint8Array, header: string | undefined): boolean {
  const presented = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '')?.[1];
  if (presented === undefined) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(presented, 'hex'));
}

/** What can happen to a repo that the registry has recorded something about. */
const REPO_CHANGES: ReadonlySet<string> = new Set(['renamed', 'transferred', 'deleted', 'edited']);

export interface Delivery {
  action?: string;
  installation?: { id?: number; account?: { id?: number } | null };
  /** The renamed account, on `installation_target`. */
  account?: { id?: number };
  organization?: { id?: number };
  /** The changed repo, on `repository`, with whoever owns it now. */
  repository?: { owner?: { id?: number } | null };
  membership?: { user?: { id?: number } | null };
  sender?: { id?: number };
}

export class WebhookHandler {
  readonly #access: AccessDirectory;
  readonly #installations: Installations;
  readonly #sessions: Sessions;
  readonly #repos: RepoRegistry;

  constructor(deps: { access: AccessDirectory; installations: Installations; sessions: Sessions; repos: RepoRegistry }) {
    this.#access = deps.access;
    this.#installations = deps.installations;
    this.#sessions = deps.sessions;
    this.#repos = deps.repos;
  }

  /** Act on one authenticated delivery. Events the console has no use for are ignored. */
  async handle(event: string, delivery: Delivery): Promise<void> {
    switch (event) {
      case 'installation':
      case 'installation_repositories':
      case 'installation_target':
        return this.#installationChanged(delivery);
      case 'repository':
        return this.#repositoryChanged(delivery);
      case 'organization':
        return this.#organizationChanged(delivery);
      case 'github_app_authorization':
        return this.#authorizationRevoked(delivery);
    }
  }

  async #installationChanged(delivery: Delivery): Promise<void> {
    const installationId = delivery.installation?.id;
    const account = delivery.installation?.account?.id ?? delivery.account?.id;
    if (account !== undefined) await this.#access.expireOrg(String(account));
    if (installationId === undefined) return;
    try {
      await this.#installations.refresh(installationId);
    } catch (err) {
      if (delivery.action === 'deleted') await this.#installations.restrict(installationId, 'uninstalled');
      else if (delivery.action === 'suspend') await this.#installations.restrict(installationId, 'suspended');
      else throw err;
    }
    if (account !== undefined) await this.#repos.sync(String(account));
  }

  /** A repo was renamed, moved, deleted, or given another default branch. */
  async #repositoryChanged(delivery: Delivery): Promise<void> {
    const owner = delivery.organization?.id ?? delivery.repository?.owner?.id;
    if (owner === undefined || !REPO_CHANGES.has(delivery.action ?? '')) return;
    await this.#access.expireOrg(String(owner));
    await this.#repos.sync(String(owner));
  }

  /** Someone left, or the org itself was renamed or deleted. */
  async #organizationChanged(delivery: Delivery): Promise<void> {
    const orgId = delivery.organization?.id;
    if (orgId === undefined) return;
    const userId = delivery.membership?.user?.id;
    await this.#access.expireOrg(String(orgId), userId === undefined ? undefined : String(userId));
    if (delivery.installation?.id === undefined || userId !== undefined) return;
    await this.#installations.refresh(delivery.installation.id);
    await this.#repos.sync(String(orgId));
  }

  /** A user withdrew the App's authorization: every session of theirs ends. */
  async #authorizationRevoked(delivery: Delivery): Promise<void> {
    if (delivery.action !== 'revoked' || delivery.sender?.id === undefined) return;
    const userId = String(delivery.sender.id);
    await this.#sessions.closeAllFor(userId);
    await this.#access.expireUser(userId);
  }
}
