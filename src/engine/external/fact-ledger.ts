/**
 * The facts on record, verified when read. A fact inside its freshness window is
 * handed over as it is. An older one has its source fetched again first: the
 * same page, or a page that still has the cited passage, renews it; a page that
 * no longer has the passage marks it changed, and it is not usable until it is
 * looked up again. Each fact is re-checked at most once per tree.
 */

import type { FactStanding, KnownFact, RetrievedPage } from '../../contract/external-evidence.js';
import type { EventStore, FactoryEvent } from '../../contract/events.js';
import type { ExternalFact } from '../../contract/external-fact.js';
import { knownFacts } from '../../eventlog/external-world.js';
import { passageAppears } from '../../library/cited-values.js';

type CheckOutcome = Extract<FactoryEvent, { type: 'fact-checked' }>['outcome'];
type PageReader = (
  url: string,
) => Promise<{ ok: true; page: RetrievedPage } | { ok: false; reason: string }>;

const STANDING_AFTER: Record<CheckOutcome, FactStanding> = {
  unchanged: 'current',
  'still-cited': 'current',
  changed: 'changed',
  unreachable: 'unreachable',
};

export class FactLedger {
  readonly #store: EventStore;
  readonly #now: () => number;
  readonly #read: PageReader;
  readonly #goalId: string;
  readonly #freshMs: number | undefined;
  #loaded: Promise<Map<string, KnownFact>> | undefined;
  readonly #verified = new Map<string, Promise<KnownFact>>();

  /** `goalId` is the tree's root: re-checks are recorded against it. */
  constructor(deps: { store: EventStore; now: () => number; read: PageReader; goalId: string; freshMs?: number }) {
    this.#store = deps.store;
    this.#now = deps.now;
    this.#read = deps.read;
    this.#goalId = deps.goalId;
    this.#freshMs = deps.freshMs;
  }

  /** Everything on record, as recorded: nothing is re-checked. */
  async all(): Promise<KnownFact[]> {
    return [...(await this.#facts()).values()];
  }

  /** One fact, its source re-read first when it is past its window. */
  async verified(id: string): Promise<KnownFact | null> {
    const known = (await this.#facts()).get(id);
    if (known === undefined) return null;
    if (known.standing === 'current' || known.standing === 'changed') return known;
    let check = this.#verified.get(id);
    if (check === undefined) {
      check = this.#recheck(known);
      this.#verified.set(id, check);
    }
    return check;
  }

  /** Put a newly grounded fact on record. */
  async record(goalId: string, fact: ExternalFact): Promise<void> {
    await this.#store.append({ type: 'fact-grounded', at: this.#now(), goalId, fact });
    (await this.#facts()).set(fact.id, { fact, standing: 'current', confirmedAt: fact.source.retrievedAt });
    this.#verified.delete(fact.id);
  }

  async #recheck(known: KnownFact): Promise<KnownFact> {
    const { source } = known.fact;
    const read = await this.#read(source.url);
    const { outcome, detail } = !read.ok
      ? { outcome: 'unreachable' as const, detail: read.reason }
      : read.page.sha256 === source.sha256
        ? { outcome: 'unchanged' as const, detail: 'the source has the same digest' }
        : passageAppears(read.page.text, source.excerpt)
          ? { outcome: 'still-cited' as const, detail: 'the source changed but still has the cited passage' }
          : { outcome: 'changed' as const, detail: `${source.url} no longer has the cited passage` };
    const at = this.#now();
    await this.#store.append({
      type: 'fact-checked',
      at,
      goalId: this.#goalId,
      factId: known.fact.id,
      outcome,
      detail,
    });
    const standing = STANDING_AFTER[outcome];
    const checked = { ...known, standing, confirmedAt: standing === 'current' ? at : known.confirmedAt };
    (await this.#facts()).set(known.fact.id, checked);
    return checked;
  }

  #facts(): Promise<Map<string, KnownFact>> {
    this.#loaded ??= knownFacts(this.#store, this.#now(), this.#freshMs);
    return this.#loaded;
  }
}
