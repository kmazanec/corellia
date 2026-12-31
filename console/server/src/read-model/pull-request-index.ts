/**
 * The factory's pull requests as the log has them (ADR-066), beside the job index:
 * the few events that say anything of one, folded by the factory's own projection.
 * Like the job index it is a rebuildable cache and holds nothing the log does not.
 */

import type { StoredEvent } from '../events/event-source.js';
import { projectPullRequests, type FactoryEvent, type LoggedEvent, type PullRequestRecord } from '../factory.js';

type Answered = Extract<FactoryEvent, { type: 'review-item-answered' }>;

const TELLING: ReadonlySet<FactoryEvent['type']> = new Set<FactoryEvent['type']>([
  'pr-opened',
  'pr-standing-changed',
  'pr-revision-queued',
  'pr-directed',
  'pr-concluded',
  'review-item-answered',
  'branch-pushed',
]);

/** What the events come to: the pull requests, and each revision's answers by its job. */
interface Folded {
  records: PullRequestRecord[];
  answers: Map<string, Answered[]>;
}

export class PullRequestIndex {
  /** In the log's order, by `seq`. */
  readonly #events: (LoggedEvent & { seq: number })[] = [];
  /** Null when an event has arrived since it was worked out. */
  #folded: Folded | null = null;

  /** Add an event of the job `jobId`. One that says nothing of a pull request is let go. */
  ingest(jobId: string, { seq, event }: StoredEvent): void {
    if (!TELLING.has(event.type)) return;
    let at = this.#events.length;
    while (at > 0 && this.#events[at - 1]!.seq > seq) at--;
    this.#events.splice(at, 0, { seq, jobId, event });
    this.#folded = null;
  }

  /** Every pull request, oldest first. */
  all(): readonly PullRequestRecord[] {
    return this.#fold().records;
  }

  /** What the revision `jobId` answered on the pull request at `url`, by item: the last answer to each. */
  answers(jobId: string, url: string): ReadonlyMap<string, Answered> {
    const given = this.#fold().answers.get(jobId) ?? [];
    return new Map(given.filter((answer) => answer.url === url).map((answer) => [answer.item, answer]));
  }

  #fold(): Folded {
    if (this.#folded === null) {
      const answers = new Map<string, Answered[]>();
      for (const { jobId, event } of this.#events) {
        if (jobId !== null && event.type === 'review-item-answered') answers.set(jobId, [...(answers.get(jobId) ?? []), event]);
      }
      this.#folded = { records: projectPullRequests(this.#events), answers };
    }
    return this.#folded;
  }
}
