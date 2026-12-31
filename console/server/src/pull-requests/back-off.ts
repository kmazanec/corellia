/** When to try again what keeps failing (ADR-066): after one minute, then two, four, and so on up to thirty. */

const FIRST_MS = 60_000;
const LONGEST_MS = 30 * 60_000;

export class BackOff {
  readonly #now: () => number;
  readonly #failed = new Map<string, { wait: number; until: number }>();

  constructor(now: () => number) {
    this.#now = now;
  }

  /** When `what` may be tried again; null when it may be now. */
  until(what: string): number | null {
    const until = this.#failed.get(what)?.until ?? 0;
    return this.#now() < until ? until : null;
  }

  /** `what` failed, and is not to be tried before `notBefore` in any case. Gives when it may be. */
  failed(what: string, notBefore = 0): number {
    const last = this.#failed.get(what);
    // One made early, because something happened, does not make the wait any longer.
    const isEarly = this.until(what) !== null;
    const wait = last === undefined ? FIRST_MS : isEarly ? last.wait : Math.min(last.wait * 2, LONGEST_MS);
    const until = Math.max(isEarly ? last!.until : this.#now() + wait, notBefore);
    this.#failed.set(what, { wait, until });
    return until;
  }

  succeeded(what: string): void {
    this.#failed.delete(what);
  }
}
