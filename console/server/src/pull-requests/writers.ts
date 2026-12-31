/**
 * Whose words on a pull request count (ADR-066): people GitHub says can write to
 * the repo, asked now, whatever the comment itself claims about its author. Bots
 * and everyone else are not heard, and what they wrote goes no further than here.
 */

import { aFewAtOnce } from './a-few-at-once.js';
import type { RepoReads } from './repo-reads.js';

export interface Author {
  id: number;
  login: string;
  type: string;
}

const CAN_WRITE: ReadonlySet<string> = new Set(['admin', 'write']);
/** Longer than from one poll to the next, so that a poll does not ask about every stranger again. */
const REMEMBERED_MS = 11 * 60_000;

/**
 * Who was lately found unable to write to a repo. On a public one anybody can
 * comment, so many people may have to be asked about, and one of them who is given
 * access is heard a few minutes later. That somebody can write is never remembered:
 * access that is taken away counts at once.
 */
export class Strangers {
  readonly #now: () => number;
  /** By repo and user, both by GitHub's id, with the login that was asked about: until when that holds. Oldest first. */
  readonly #until = new Map<string, number>();

  constructor(now: () => number) {
    this.#now = now;
  }

  has(repoId: string, author: Author): boolean {
    return this.#now() < (this.#until.get(keyOf(repoId, author)) ?? 0);
  }

  add(repoId: string, author: Author): void {
    for (const [key, until] of this.#until) {
      if (this.#now() < until) break;
      this.#until.delete(key);
    }
    this.#until.delete(keyOf(repoId, author));
    this.#until.set(keyOf(repoId, author), this.#now() + REMEMBERED_MS);
  }
}

const keyOf = (repoId: string, { id, login }: Author): string => `${repoId}:${id}:${login}`;

type By<T> = T & { user: Author };

/** Asks about the authors on one pull request, for one look at it. */
export class Writers {
  readonly #reads: RepoReads;
  readonly #repoId: string;
  readonly #strangers: Strangers;
  /** Those found able to write in this look. */
  readonly #writers = new Set<number>();

  constructor(reads: RepoReads, repoId: string, strangers: Strangers) {
    this.#reads = reads;
    this.#repoId = repoId;
    this.#strangers = strangers;
  }

  /** Those of `written` whose author is heard, in the same order. */
  async heard<T extends { user: Author | null }>(written: readonly T[]): Promise<By<T>[]> {
    const byPeople = written.filter((w): w is By<T> => w.user?.type === 'User');
    const authors = new Map(byPeople.map(({ user }) => [user.id, user]));
    await aFewAtOnce([...authors.values()], (user) => this.#ask(user));
    return byPeople.filter(({ user }) => this.#writers.has(user.id));
  }

  async #ask(user: Author): Promise<void> {
    if (this.#writers.has(user.id) || this.#strangers.has(this.#repoId, user)) return;
    const path = `/collaborators/${encodeURIComponent(user.login)}/permission`;
    const answer = await this.#reads.one<{ permission: string; user: { id: number } | null }>('pulls', path, 'read permission');
    // A login can pass to somebody else; the id cannot.
    if (answer !== null && answer.user?.id === user.id && CAN_WRITE.has(answer.permission)) this.#writers.add(user.id);
    else this.#strangers.add(this.#repoId, user);
  }
}
