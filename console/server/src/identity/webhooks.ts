/**
 * GitHub's webhooks: the prompt version of what re-verification finds anyway.
 *
 * A delivery is trusted to say that something changed, never what is now true.
 * Handling one expires cached access and reads the installation again from
 * GitHub, so a delivery that arrives twice, late, or as a replay of an old one
 * leaves the same result as one that arrives once. The single fact taken from a
 * payload is a loss of access, and only while GitHub cannot be asked.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { AccessDirectory } from './access-directory.js';
import type { Installations } from './installations.js';
import type { Sessions } from './sessions.js';

/** Whether `header` (`X-Hub-Signature-256`) signs exactly these bytes with `secret`. */
export function isSignedBy(secret: string, body: Uint8Array, header: string | undefined): boolean {
  const presented = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '')?.[1];
  if (presented === undefined) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(presented, 'hex'));
}

export interface Delivery {
  action?: string;
  installation?: { id?: number; account?: { id?: number } | null };
  /** The renamed account, on `installation_target`. */
  account?: { id?: number };
  organization?: { id?: number };
  membership?: { user?: { id?: number } | null };
  sender?: { id?: number };
}

export class WebhookHandler {
  readonly #access: AccessDirectory;
  readonly #installations: Installations;
  readonly #sessions: Sessions;

  constructor(deps: { access: AccessDirectory; installations: Installations; sessions: Sessions }) {
    this.#access = deps.access;
    this.#installations = deps.installations;
    this.#sessions = deps.sessions;
  }

  /** Act on one authenticated delivery. Events the console has no use for are ignored. */
  async handle(event: string, delivery: Delivery): Promise<void> {
    switch (event) {
      case 'installation':
      case 'installation_repositories':
      case 'installation_target':
        return this.#installationChanged(delivery);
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
  }

  /** Someone left, or the org itself was renamed or deleted. */
  async #organizationChanged(delivery: Delivery): Promise<void> {
    const orgId = delivery.organization?.id;
    if (orgId === undefined) return;
    const userId = delivery.membership?.user?.id;
    await this.#access.expireOrg(String(orgId), userId === undefined ? undefined : String(userId));
    if (delivery.installation?.id !== undefined && userId === undefined) await this.#installations.refresh(delivery.installation.id);
  }

  /** A user withdrew the App's authorization: every session of theirs ends. */
  async #authorizationRevoked(delivery: Delivery): Promise<void> {
    if (delivery.action !== 'revoked' || delivery.sender?.id === undefined) return;
    const userId = String(delivery.sender.id);
    await this.#sessions.closeAllFor(userId);
    await this.#access.expireUser(userId);
  }
}
