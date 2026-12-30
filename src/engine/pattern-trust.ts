import type { EventStore } from '../contract/events.js';
import type { PatternStore } from '../contract/pattern.js';
import { whyNotSignable } from '../flywheel/standing.js';

/**
 * Carry out one person's decision to trust a split, or to withdraw that trust, and
 * put their name on it. The only path to `trusted`: `signer` is whoever decided,
 * and nothing in the engine calls this.
 */
export async function promotePatternTrust(params: {
  patterns: PatternStore;
  store: EventStore;
  now: () => number;
  goalId: string;
  /** The memo's key, as `corellia patterns` prints it. */
  shape: string;
  to: 'provisional' | 'trusted';
  signer: string;
  rationale: string;
}): Promise<{ ok: true; changed: boolean } | { ok: false; reason: string }> {
  const memo = await params.patterns.find(params.shape);
  if (memo === null) {
    return { ok: false, reason: `No split memo recorded for shape "${params.shape}"` };
  }

  if (memo.status === params.to) {
    return { ok: true, changed: false };
  }

  const refusal = params.to === 'trusted' ? whyNotSignable(memo) : null;
  if (refusal !== null) {
    return { ok: false, reason: refusal };
  }

  await params.store.append({
    type: 'pattern-trust-signed',
    at: params.now(),
    goalId: params.goalId,
    shape: params.shape,
    from: memo.status,
    to: params.to,
    signer: params.signer,
    rationale: params.rationale,
  });
  await params.patterns.promote(params.shape, params.to);

  return { ok: true, changed: true };
}
