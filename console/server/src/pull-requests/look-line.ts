/**
 * The line in which pull requests wait to be looked at (ADR-066). A few are looked
 * at together, one that has been waits behind the others for its next turn, and
 * there is always some time between two looks at the same one. So however much
 * happens on one, or however long a look at it takes, the others have theirs.
 */

const AT_ONCE = 4;
const APART_MS = 15_000;

interface Turn {
  /** Resolves once the look has been made, or never will be. */
  over: Promise<void>;
  end: () => void;
  /** Whether it is being waited for that it may be looked at again. */
  isTimed: boolean;
}

export class LookLine {
  readonly #look: (url: string) => Promise<void>;
  readonly #now: () => number;
  readonly #wait: (ms: number) => Promise<void>;
  /** In the order they came. */
  readonly #waiting = new Map<string, Turn>();
  readonly #looking = new Map<string, Turn>();
  /** When the last look at each ended, oldest first, for as long as that keeps it from another. */
  readonly #endedAt = new Map<string, number>();
  #isStopped = false;

  /** `look` never rejects. */
  constructor(deps: { look: (url: string) => Promise<void>; now: () => number; wait?: ((ms: number) => Promise<void>) | undefined }) {
    this.#look = deps.look;
    this.#now = deps.now;
    this.#wait = deps.wait ?? ((ms) => new Promise((resolve) => void setTimeout(resolve, ms).unref()));
  }

  has(url: string): boolean {
    return this.#waiting.has(url) || this.#looking.has(url);
  }

  /** Have `url` looked at in its turn, once however often this is asked before that begins. Resolves when it has been. */
  join(url: string): Promise<void> {
    if (this.#isStopped) return Promise.resolve();
    const turn = this.#waiting.get(url) ?? newTurn();
    this.#waiting.set(url, turn);
    this.#advance();
    return turn.over;
  }

  /** Resolves when nobody is in line or being looked at. */
  async idle(): Promise<void> {
    while (this.#waiting.size + this.#looking.size > 0) await Promise.all([...this.#waiting.values(), ...this.#looking.values()].map((t) => t.over));
  }

  /** Begin no more looks. Resolves when those being made have ended. */
  async stop(): Promise<void> {
    this.#isStopped = true;
    for (const turn of this.#waiting.values()) turn.end();
    this.#waiting.clear();
    await this.idle();
  }

  /** Begin the looks that there is room and reason for. */
  #advance(): void {
    for (const [url, turn] of this.#waiting) {
      if (this.#looking.size >= AT_ONCE) return;
      if (this.#looking.has(url)) continue;
      const early = (this.#endedAt.get(url) ?? -Infinity) + APART_MS - this.#now();
      if (early > 0) this.#advanceIn(early, turn);
      else void this.#begin(url, turn);
    }
  }

  #advanceIn(ms: number, turn: Turn): void {
    if (turn.isTimed) return;
    turn.isTimed = true;
    void this.#wait(ms).then(() => {
      turn.isTimed = false;
      this.#advance();
    });
  }

  async #begin(url: string, turn: Turn): Promise<void> {
    this.#waiting.delete(url);
    this.#looking.set(url, turn);
    await this.#look(url);
    this.#looking.delete(url);
    this.#ended(url);
    turn.end();
    this.#advance();
  }

  #ended(url: string): void {
    for (const [other, at] of this.#endedAt) {
      if (at + APART_MS > this.#now()) break;
      this.#endedAt.delete(other);
    }
    this.#endedAt.delete(url);
    this.#endedAt.set(url, this.#now());
  }
}

function newTurn(): Turn {
  let end = () => {};
  const over = new Promise<void>((resolve) => (end = resolve));
  return { over, end, isTimed: false };
}
