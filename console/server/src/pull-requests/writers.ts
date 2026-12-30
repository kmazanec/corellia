/**
 * Whose words on a pull request count (ADR-066): people GitHub says can write to
 * the repo, asked now, whatever the comment itself claims about its author. Bots
 * and everyone else are not heard, and what they wrote goes no further than here.
 */

import type { RepoReads } from './repo-reads.js';

export interface Author {
  id: number;
  login: string;
  type: string;
}

const CAN_WRITE: ReadonlySet<string> = new Set(['admin', 'write']);

export class Writers {
  readonly #reads: RepoReads;
  /** Answers already had. One of these serves one look, so access that is taken away counts at the next. */
  readonly #asked = new Map<number, Promise<boolean>>();

  constructor(reads: RepoReads) {
    this.#reads = reads;
  }

  /** Those of `written` whose author is heard, in the same order. */
  async heard<T extends { user: Author | null }>(written: readonly T[]): Promise<(T & { user: Author })[]> {
    const heard = await Promise.all(written.map(({ user }) => user !== null && user.type === 'User' && this.#canWrite(user)));
    return written.filter((w, i): w is T & { user: Author } => heard[i]!);
  }

  #canWrite(user: Author): Promise<boolean> {
    const asked = this.#asked.get(user.id) ?? this.#ask(user);
    this.#asked.set(user.id, asked);
    return asked;
  }

  async #ask({ id, login }: Author): Promise<boolean> {
    const path = `/collaborators/${encodeURIComponent(login)}/permission`;
    const answer = await this.#reads.one<{ permission: string; user: { id: number } | null }>('pulls', path, 'read permission');
    // A login can pass to somebody else; the id cannot.
    return answer !== null && answer.user?.id === id && CAN_WRITE.has(answer.permission);
  }
}
