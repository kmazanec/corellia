/**
 * Projections of what the factory brought in from outside: files it downloaded
 * and facts it looked up. The log is one project's record, so what one goal
 * grounded is there for every later goal of the same project.
 */

import type { KnownFact } from '../contract/external-evidence.js';
import type { AcquiredAsset } from '../contract/external-fact.js';
import type { EventStore, FactoryEvent } from '../contract/events.js';

/** How long a fact is relied on before its source is read again. */
export const DEFAULT_FACT_FRESH_MS = 30 * 24 * 60 * 60 * 1000;

/** Latest download per repo-relative path. */
export function projectAssets(events: readonly FactoryEvent[]): Map<string, AcquiredAsset> {
  const byPath = new Map<string, AcquiredAsset>();
  for (const event of events) {
    if (event.type === 'asset-acquired') byPath.set(event.asset.path, event.asset);
  }
  return byPath;
}

/**
 * Latest fact per id, with its standing at `now`. Grounding a fact again starts
 * it afresh. A re-check that still finds the passage renews the window; one that
 * does not marks the fact changed until it is grounded again.
 */
export function projectFacts(
  events: readonly FactoryEvent[],
  now: number,
  freshMs: number = DEFAULT_FACT_FRESH_MS,
): Map<string, KnownFact> {
  const byId = new Map<string, KnownFact>();
  for (const event of events) {
    if (event.type === 'fact-grounded') {
      byId.set(event.fact.id, {
        fact: event.fact,
        standing: 'current',
        confirmedAt: event.fact.source.retrievedAt,
      });
    } else if (event.type === 'fact-checked') {
      const known = byId.get(event.factId);
      if (known === undefined) continue;
      if (event.outcome === 'changed' || event.outcome === 'unreachable') {
        byId.set(event.factId, { ...known, standing: event.outcome });
      } else {
        byId.set(event.factId, { ...known, standing: 'current', confirmedAt: event.at });
      }
    }
  }
  for (const [id, known] of byId) {
    if (known.standing === 'current' && now - known.confirmedAt > freshMs) {
      byId.set(id, { ...known, standing: 'stale' });
    }
  }
  return byId;
}

/** The facts on record in `store`. */
export async function knownFacts(
  store: EventStore,
  now: number,
  freshMs?: number,
): Promise<Map<string, KnownFact>> {
  const grounded = await store.list({ type: 'fact-grounded' });
  if (grounded.length === 0) return new Map();
  const checked = await store.list({ type: 'fact-checked' });
  // Checks come first on a tie: a source found changed and grounded again within
  // the same millisecond is grounded, not changed.
  const inOrder = [...checked, ...grounded].sort((a, b) => a.at - b.at);
  return projectFacts(inOrder, now, freshMs);
}

/** The downloads on record in `store`. */
export async function knownAssets(store: EventStore): Promise<Map<string, AcquiredAsset>> {
  return projectAssets(await store.list({ type: 'asset-acquired' }));
}
