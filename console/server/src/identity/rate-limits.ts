/**
 * Keeping to the rate GitHub allows. It counts by installation of the App, so once
 * it turns one call down for its rate, nothing more is asked about any repo of that
 * installation until the time it gave.
 */

import { GitHubApiError, isRateLimited } from '../factory.js';

/** How long to wait where GitHub does not say. */
const UNSAID_MS = 60_000;

/** Not asked, or turned down: GitHub takes calls again at `until`. */
export class RateLimited extends Error {
  readonly until: number;
  constructor(until: number) {
    super(`GitHub takes no more calls for this installation until ${new Date(until).toISOString()}`);
    this.name = 'RateLimited';
    this.until = until;
  }
}

export class RateLimits {
  readonly #now: () => number;
  /** By installation, when it may be asked about again. */
  readonly #until = new Map<number, number>();

  constructor(now: () => number) {
    this.#now = now;
  }

  /** `ask`'s answer, unless the installation has to wait. */
  async keep<T>(installationId: number, ask: () => Promise<T>): Promise<T> {
    const until = this.#until.get(installationId) ?? 0;
    if (this.#now() < until) throw new RateLimited(until);
    try {
      return await ask();
    } catch (err) {
      if (!(err instanceof GitHubApiError) || !isRateLimited(err)) throw err;
      const again = err.wait.forMs !== undefined ? this.#now() + err.wait.forMs : (err.wait.untilMs ?? this.#now() + UNSAID_MS);
      this.#until.set(installationId, Math.max(again, this.#until.get(installationId) ?? 0));
      throw new RateLimited(again);
    }
  }
}
